import { createApp } from "./app.ts";
import { APP_TITLE, VERSION } from "./core/version.ts";
import { shutdownManagedLlamaServer } from "./engine/llama-server.ts";
import { getDownloadManager } from "./engine/queue.ts";
import { startTunnelFromEnv } from "./engine/tunnel.ts";

function parsePort(raw: string | undefined): number {
  const parsed = Number(raw ?? "18765");
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) return 18765;
  return parsed;
}

const port = parsePort(process.env.PORT);
const hostname = process.env.HOST?.trim() || "127.0.0.1";

const server = Bun.serve({
  port,
  hostname,
  fetch: createApp(),
  maxRequestBodySize: 1024 * 1024,
  // Chat replies can pause while a local model loads or thinks. Bun's default
  // 10 second idle timeout would cut those streams off. 255 seconds is the max.
  idleTimeout: 255,
});

console.log(`${APP_TITLE} v${VERSION} listening on http://${hostname}:${server.port}`);

const isLoopbackBind = hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
if (!isLoopbackBind) {
  console.warn(
    `[security] HOST=${hostname} is not loopback. The request guard still accepts loopback Host names only ` +
      "unless HYDRA_ALLOWED_HOSTS lists other host names. Do not expose this app to the internet.",
  );
}

// Optional local tunnel for Ollama pulls (compose sets HYDRA_TUNNEL_PORT=8888).
// It is not started unless that variable is set and its port is never published.
const tunnel = await startTunnelFromEnv();
if (tunnel) {
  console.log(`[tunnel] Ollama throttling tunnel listening on ${tunnel.host}:${tunnel.port}`);
}

function shutdown(): void {
  try {
    shutdownManagedLlamaServer();
  } catch {
    // ignore
  }
  try {
    getDownloadManager().shutdown();
  } catch {
    // ignore
  }
  try {
    tunnel?.close();
  } catch {
    // ignore
  }
  try {
    server.stop(true);
  } catch {
    // ignore
  }
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
