import { createApp } from "./app.ts";
import { APP_NAME, VERSION } from "./core/version.ts";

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
});

console.log(`${APP_NAME} v${VERSION} listening on http://${hostname}:${server.port}`);

function shutdown(): void {
  try {
    server.stop(true);
  } catch {
    // ignore
  }
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
