import { afterEach, describe, expect, test } from "bun:test";
import net from "node:net";
import { PriorityRateLimiter } from "../src/engine/limiter.ts";
import {
  parseConnectTarget,
  parseTunnelPort,
  startTunnel,
  startTunnelFromEnv,
  type TunnelServer,
} from "../src/engine/tunnel.ts";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    try {
      fn();
    } catch {
      // ignore
    }
  }
});

function waitFor(check: () => boolean, timeoutMs = 4000, label = "condition"): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`waitFor timed out: ${label}`));
      }
    }, 10);
  });
}

async function startEchoServer(): Promise<{ port: number; close: () => void }> {
  const server = net.createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.pipe(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const close = (): void => {
    server.close();
  };
  cleanups.push(close);
  return { port, close };
}

function connect(port: number): net.Socket {
  const socket = net.createConnection({ host: "127.0.0.1", port });
  socket.on("error", () => socket.destroy());
  cleanups.push(() => socket.destroy());
  return socket;
}

function readUntil(socket: net.Socket, check: (data: Buffer) => boolean): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => {
      socket.off("data", onData);
      reject(new Error(`readUntil timed out after ${buffer.length} bytes`));
    }, 4000);
    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk]);
      if (check(buffer)) {
        clearTimeout(timer);
        socket.off("data", onData);
        resolve(buffer);
      }
    };
    socket.on("data", onData);
  });
}

function parseFreePort(server: TunnelServer): number {
  return server.port;
}

describe("CONNECT parsing helpers", () => {
  test("parseConnectTarget handles host:port, IPv6 and junk", () => {
    expect(parseConnectTarget("CONNECT example.com:443 HTTP/1.1")).toEqual({ host: "example.com", port: 443 });
    expect(parseConnectTarget("CONNECT [::1]:8080 HTTP/1.0")).toEqual({ host: "::1", port: 8080 });
    expect(parseConnectTarget("GET / HTTP/1.1")).toBeNull();
    expect(parseConnectTarget("CONNECT example.com HTTP/1.1")).toBeNull();
    expect(parseConnectTarget("CONNECT example.com:0 HTTP/1.1")).toBeNull();
    expect(parseConnectTarget("CONNECT example.com:70000 HTTP/1.1")).toBeNull();
    expect(parseConnectTarget("CONNECT bad/host:443 HTTP/1.1")).toBeNull();
    expect(parseConnectTarget("CONNECT [::1 HTTP/1.1")).toBeNull();
    expect(parseConnectTarget("")).toBeNull();
  });

  test("parseTunnelPort accepts 1..65535 only", () => {
    expect(parseTunnelPort("8888")).toBe(8888);
    expect(parseTunnelPort(" 1 ")).toBe(1);
    expect(parseTunnelPort("65535")).toBe(65535);
    expect(parseTunnelPort("0")).toBeNull();
    expect(parseTunnelPort("65536")).toBeNull();
    expect(parseTunnelPort("abc")).toBeNull();
    expect(parseTunnelPort("")).toBeNull();
    expect(parseTunnelPort(undefined)).toBeNull();
    expect(parseTunnelPort(null)).toBeNull();
  });

  test("startTunnelFromEnv stays off without a valid HYDRA_TUNNEL_PORT", async () => {
    const original = process.env.HYDRA_TUNNEL_PORT;
    try {
      delete process.env.HYDRA_TUNNEL_PORT;
      expect(await startTunnelFromEnv()).toBeNull();
      process.env.HYDRA_TUNNEL_PORT = "not-a-port";
      const originalWarn = console.warn;
      console.warn = () => {};
      try {
        expect(await startTunnelFromEnv()).toBeNull();
      } finally {
        console.warn = originalWarn;
      }
    } finally {
      if (original === undefined) delete process.env.HYDRA_TUNNEL_PORT;
      else process.env.HYDRA_TUNNEL_PORT = original;
    }
  });
});

describe("throttling tunnel", () => {
  test("relays CONNECT traffic through the limiter as normal traffic", async () => {
    const upstream = await startEchoServer();
    const calls: Array<{ bytes: number; priority: boolean }> = [];
    const fakeLimiter = {
      acquire: async (bytes: number, priority: boolean) => {
        calls.push({ bytes, priority });
      },
    } as unknown as PriorityRateLimiter;

    const tunnel = await startTunnel({ port: 0, host: "127.0.0.1", limiter: fakeLimiter });
    cleanups.push(() => tunnel.close());

    const socket = connect(tunnel.port);
    const payload = "ping through the hydra tunnel\n";
    const replyPromise = readUntil(socket, (data) => data.includes(payload));
    socket.write(`CONNECT 127.0.0.1:${upstream.port} HTTP/1.1\r\nHost: 127.0.0.1:${upstream.port}\r\n\r\n`);
    const header = await readUntil(socket, (data) => data.includes("\r\n\r\n"));
    expect(header.toString("latin1")).toContain("HTTP/1.1 200 Connection Established");
    socket.write(payload);
    await replyPromise;

    await waitFor(() => calls.length > 0, 2000, "limiter called");
    expect(calls.every((call) => call.priority === false)).toBe(true);
    expect(calls.reduce((sum, call) => sum + call.bytes, 0)).toBe(Buffer.byteLength(payload));
  });

  test("rejects non-CONNECT requests, bad targets and oversized handshakes", async () => {
    const tunnel = await startTunnel({
      port: 0,
      host: "127.0.0.1",
      limiter: { acquire: async () => {} } as unknown as PriorityRateLimiter,
    });
    cleanups.push(() => tunnel.close());

    const plain = connect(tunnel.port);
    plain.write("GET / HTTP/1.1\r\nHost: example.com\r\n\r\n");
    const plainReply = await readUntil(plain, (data) => data.includes("\r\n\r\n"));
    expect(plainReply.toString("latin1")).toStartWith("HTTP/1.1 405");

    const bad = connect(tunnel.port);
    bad.write("CONNECT badtarget HTTP/1.1\r\n\r\n");
    const badReply = await readUntil(bad, (data) => data.includes("\r\n\r\n"));
    expect(badReply.toString("latin1")).toStartWith("HTTP/1.1 400");

    const huge = connect(tunnel.port);
    huge.write("CONNECT example.com:443 HTTP/1.1\r\nX-Pad: " + "a".repeat(20 * 1024));
    const hugeReply = await readUntil(huge, (data) => data.includes("\r\n\r\n"));
    expect(hugeReply.toString("latin1")).toStartWith("HTTP/1.1 431");
  });

  test("throttles relayed bytes to the shared total rate", async () => {
    const upstream = await startEchoServer();
    const ratePerSec = 500_000;
    const limiter = new PriorityRateLimiter(() => ratePerSec);
    cleanups.push(() => limiter.reset());
    const tunnel = await startTunnel({ port: 0, host: "127.0.0.1", limiter });
    cleanups.push(() => tunnel.close());

    const payload = Buffer.alloc(220 * 1024);
    for (let index = 0; index < payload.length; index++) payload[index] = index % 251;

    const socket = connect(tunnel.port);
    const dataPromise = readUntil(socket, (data) => data.length >= payload.length + 64 || data.subarray(-payload.length).equals(payload));
    socket.write(`CONNECT 127.0.0.1:${upstream.port} HTTP/1.1\r\nHost: 127.0.0.1:${upstream.port}\r\n\r\n`);
    const header = await readUntil(socket, (data) => data.includes("\r\n\r\n"));
    expect(header.toString("latin1")).toContain("200 Connection Established");

    const started = performance.now();
    socket.write(payload);
    const received = await dataPromise;
    const elapsed = performance.now() - started;

    expect(received.subarray(-payload.length).equals(payload)).toBe(true);
    // Burst is ~64 KB; the remaining ~156 KB at 500 KB/s needs ~312 ms.
    expect(elapsed).toBeGreaterThanOrEqual(200);
  });

  test("close() stops the tunnel", async () => {
    const tunnel = await startTunnel({
      port: 0,
      host: "127.0.0.1",
      limiter: { acquire: async () => {} } as unknown as PriorityRateLimiter,
    });
    const port = parseFreePort(tunnel);
    expect(port).toBeGreaterThan(0);
    tunnel.close();
    await new Promise<void>((resolve) => {
      const socket = net.createConnection({ host: "127.0.0.1", port });
      socket.on("error", () => resolve());
      socket.on("connect", () => {
        socket.destroy();
        resolve();
      });
    });
    expect(tunnel.port).toBe(port);
  });
});
