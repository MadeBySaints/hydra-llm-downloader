import net from "node:net";
import { isInDocker } from "../core/mounts.ts";
import { DownloadAbortedError, getSharedRateLimiter, type PriorityRateLimiter } from "./limiter.ts";

const HANDSHAKE_LIMIT_BYTES = 16 * 1024;
const UPSTREAM_CONNECT_TIMEOUT_MS = 15_000;
const RELAY_PIECE_BYTES = 64 * 1024;

export interface TunnelOptions {
  port: number;
  host?: string;
  /** Limiter to draw from. Defaults to the limiters shared by jobs and pulls. */
  limiter?: PriorityRateLimiter;
}

export interface TunnelServer {
  host: string;
  port: number;
  close(): void;
}

function writeHttpError(socket: net.Socket, status: number, reason: string): void {
  try {
    socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch {
    socket.destroy();
  }
}

/**
 * Parse the request line of an HTTP CONNECT request. Returns the target
 * host and port, or null when the line is not a valid CONNECT request.
 */
export function parseConnectTarget(requestLine: string): { host: string; port: number } | null {
  const parts = requestLine.trim().split(/\s+/);
  if (parts.length !== 3) return null;
  const [method, target, version] = parts as [string, string, string];
  if (method !== "CONNECT" || !version.startsWith("HTTP/")) return null;

  let host: string;
  let portText: string;
  if (target.startsWith("[")) {
    const end = target.indexOf("]");
    if (end < 0 || target[end + 1] !== ":") return null;
    host = target.slice(1, end);
    portText = target.slice(end + 2);
  } else {
    const colon = target.lastIndexOf(":");
    if (colon <= 0) return null;
    host = target.slice(0, colon);
    portText = target.slice(colon + 1);
  }

  if (!host || host.length > 253 || /[\s/\\@]/.test(host)) return null;
  if (!/^\d{1,5}$/.test(portText)) return null;
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

/** Parse HYDRA_TUNNEL_PORT. Empty or invalid values return null (tunnel off). */
export function parseTunnelPort(raw: string | undefined | null): number | null {
  const text = String(raw ?? "").trim();
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return port;
}

function waitForDrain(socket: net.Socket, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (socket.destroyed || !socket.writable || signal.aborted) {
      resolve();
      return;
    }
    const done = () => {
      socket.off("drain", done);
      socket.off("close", done);
      socket.off("error", done);
      signal.removeEventListener("abort", done);
      resolve();
    };
    socket.once("drain", done);
    socket.once("close", done);
    socket.once("error", done);
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Local HTTP CONNECT proxy that relays server-to-client bytes through the
 * shared total bandwidth limiter as normal-class traffic. Used by the bundled
 * Ollama service (HTTPS_PROXY=http://hydra:8888) so Ollama pulls obey Hydra's
 * total limit. It only listens when started; compose never publishes its port.
 */
export async function startTunnel(options: TunnelOptions): Promise<TunnelServer> {
  const host = options.host ?? "127.0.0.1";
  const limiter = options.limiter ?? getSharedRateLimiter();
  const sockets = new Set<net.Socket>();
  let closed = false;

  const track = (socket: net.Socket): void => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };

  const server = net.createServer((client) => {
    if (closed) {
      client.destroy();
      return;
    }
    track(client);
    client.on("error", () => client.destroy());

    let buffer: Buffer = Buffer.alloc(0);
    let handled = false;

    const onData = (chunk: Buffer): void => {
      if (handled) return;
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      if (buffer.length > HANDSHAKE_LIMIT_BYTES) {
        handled = true;
        client.off("data", onData);
        writeHttpError(client, 431, "Request Header Fields Too Large");
        return;
      }
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;

      handled = true;
      client.off("data", onData);
      client.pause();

      const headerText = buffer.subarray(0, headerEnd).toString("latin1");
      const rest = buffer.subarray(headerEnd + 4);
      const requestLine = headerText.split("\r\n")[0] ?? "";

      if (!/^CONNECT\s/.test(requestLine)) {
        writeHttpError(client, 405, "Method Not Allowed");
        return;
      }
      const target = parseConnectTarget(requestLine);
      if (!target) {
        writeHttpError(client, 400, "Bad Request");
        return;
      }

      const upstream = net.connect({ host: target.host, port: target.port });
      track(upstream);
      const controller = new AbortController();
      let connected = false;
      let ended = false;

      const shutdown = (): void => {
        if (ended) return;
        ended = true;
        controller.abort();
        client.destroy();
        upstream.destroy();
      };

      const connectTimer = setTimeout(() => {
        if (connected || ended) return;
        ended = true;
        controller.abort();
        writeHttpError(client, 504, "Gateway Timeout");
        upstream.destroy();
        client.destroy();
      }, UPSTREAM_CONNECT_TIMEOUT_MS);
      (connectTimer as { unref?: () => void }).unref?.();

      const relay = async (): Promise<void> => {
        try {
          for await (const rawChunk of upstream) {
            if (ended) return;
            const chunk = rawChunk as Buffer;
            for (let offset = 0; offset < chunk.length && !ended; offset += RELAY_PIECE_BYTES) {
              const piece = chunk.subarray(offset, Math.min(offset + RELAY_PIECE_BYTES, chunk.length));
              await limiter.acquire(piece.length, false, controller.signal);
              if (ended) return;
              if (!client.write(piece)) await waitForDrain(client, controller.signal);
            }
          }
          if (ended) return;
          ended = true;
          controller.abort();
          try {
            client.end();
          } catch {
            // ignore
          }
          upstream.destroy();
        } catch (error) {
          if (!(error instanceof DownloadAbortedError)) {
            // relay error: close both sides
          }
          shutdown();
        }
      };

      upstream.once("connect", () => {
        if (ended) return;
        connected = true;
        clearTimeout(connectTimer);
        client.write("HTTP/1.1 200 Connection Established\r\nProxy-Agent: hydra-llm-downloader\r\n\r\n");
        if (rest.length > 0) upstream.write(rest);
        client.pipe(upstream);
        client.resume();
        void relay();
      });

      upstream.on("error", () => {
        clearTimeout(connectTimer);
        if (!connected) {
          if (!ended) {
            ended = true;
            controller.abort();
            writeHttpError(client, 502, "Bad Gateway");
          }
          return;
        }
        shutdown();
      });

      upstream.on("close", () => {
        clearTimeout(connectTimer);
        if (!ended) {
          ended = true;
          controller.abort();
          try {
            client.end();
          } catch {
            // ignore
          }
        }
      });

      client.on("close", () => {
        clearTimeout(connectTimer);
        if (!ended) {
          ended = true;
          controller.abort();
          upstream.destroy();
        }
      });
    };

    client.on("data", onData);
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once("error", onError);
    server.listen(options.port, host, () => {
      server.off("error", onError);
      resolve();
    });
  });

  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : options.port;
  server.on("error", () => {
    // Runtime server errors are not fatal for the app; new connections fail.
  });
  server.unref();

  return {
    host,
    port: actualPort,
    close(): void {
      if (closed) return;
      closed = true;
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      try {
        server.close();
      } catch {
        // ignore
      }
    },
  };
}

/**
 * Start the tunnel when HYDRA_TUNNEL_PORT is set. Compose sets it to 8888 in
 * the app container and never publishes that port to the host. Outside Docker
 * the tunnel binds to 127.0.0.1 unless HYDRA_TUNNEL_HOST overrides it.
 */
export async function startTunnelFromEnv(): Promise<TunnelServer | null> {
  const raw = process.env.HYDRA_TUNNEL_PORT;
  if (raw === undefined || raw.trim() === "") return null;
  const port = parseTunnelPort(raw);
  if (port === null) {
    console.warn(`[tunnel] Ignoring invalid HYDRA_TUNNEL_PORT "${raw}".`);
    return null;
  }
  const host = process.env.HYDRA_TUNNEL_HOST?.trim() || (isInDocker() ? "0.0.0.0" : "127.0.0.1");
  try {
    return await startTunnel({ port, host });
  } catch (error) {
    console.warn("[tunnel] Could not start the Ollama throttling tunnel:", error instanceof Error ? error.message : String(error));
    return null;
  }
}
