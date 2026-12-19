import { isInDocker } from "../core/mounts.ts";
import { LlamaServerError, getLlamaServerManager } from "../engine/llama-server.ts";
import { HttpError, json, readJsonBody, type Route } from "./base.ts";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export const llamaServerRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/llama-server",
    handler: () => {
      const manager = getLlamaServerManager();
      return json({
        server: manager.getState(),
        binary: manager.binary(),
        inDocker: isInDocker(),
      });
    },
  },
  {
    method: "POST",
    path: "/api/llama-server/start",
    handler: async ({ req }) => {
      const record = asRecord(await readJsonBody(req));
      if (!record) throw new HttpError("Request body must be a JSON object.", 400);
      for (const key of Object.keys(record)) {
        if (!["key", "port", "contextSize"].includes(key)) throw new HttpError(`Unknown field: ${key}`, 400);
      }
      if (typeof record.key !== "string" || !record.key.trim()) {
        throw new HttpError("key is required. Pick a local GGUF model.", 400);
      }
      try {
        const server = getLlamaServerManager().start({
          key: record.key,
          port: record.port as number | undefined,
          contextSize: record.contextSize as number | undefined,
        });
        return json({ server }, 202);
      } catch (error) {
        if (error instanceof LlamaServerError) throw new HttpError(error.message, error.status);
        throw error;
      }
    },
  },
  {
    method: "POST",
    path: "/api/llama-server/stop",
    handler: async () => {
      const server = await getLlamaServerManager().stop();
      return json({ server });
    },
  },
];
