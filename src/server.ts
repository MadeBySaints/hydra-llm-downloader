import { createApp } from "./app.ts";
import { APP_NAME, VERSION } from "./core/version.ts";
import { startTunnelFromEnv } from "./engine/tunnel.ts";

function parsePort(raw: string | undefined): number {
  const parsed = Number(raw ?? "8080");
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) return 8080;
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

console.log(`${APP_NAME} v${VERSION} listening on http://${hostname}:${server.port}`);

// Optional local tunnel for Ollama pulls (compose sets HYDRA_TUNNEL_PORT=8888).
// It is not started unless that variable is set and its port is never published.
const tunnel = await startTunnelFromEnv();
if (tunnel) {
  console.log(`[tunnel] Ollama throttling tunnel listening on ${tunnel.host}:${tunnel.port}`);
}

function shutdown(): void {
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
