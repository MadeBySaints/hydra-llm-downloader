import { getOllamaPullTracker } from "../engine/ollama-pulls.ts";
import {
  OllamaError,
  deleteOllamaModel,
  getOllamaStatus,
  listOllamaModels,
} from "../providers/ollama.ts";
import { HttpError, json, readJsonBody, type Route } from "./base.ts";

function toHttpError(error: unknown): never {
  if (error instanceof OllamaError) throw new HttpError(error.message, error.status);
  throw error;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

async function readObjectBody(req: Request, allowedKeys: string[]): Promise<Record<string, unknown>> {
  const record = asRecord(await readJsonBody(req));
  if (!record) throw new HttpError("Request body must be a JSON object.", 400);
  for (const key of Object.keys(record)) {
    if (!allowedKeys.includes(key)) throw new HttpError(`Unknown field: ${key}`, 400);
  }
  return record;
}

export const ollamaRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/ollama/status",
    handler: async () => json(await getOllamaStatus()),
  },
  {
    method: "GET",
    path: "/api/ollama/models",
    handler: async () => {
      try {
        return json({ models: await listOllamaModels() });
      } catch (error) {
        toHttpError(error);
      }
    },
  },
  {
    method: "DELETE",
    path: "/api/ollama/models",
    handler: async ({ req }) => {
      const record = await readObjectBody(req, ["name"]);
      if (typeof record.name !== "string" || !record.name.trim()) {
        throw new HttpError('Model name is required: { "name": "qwen3:8b" }.', 400);
      }
      try {
        return json(await deleteOllamaModel(record.name));
      } catch (error) {
        toHttpError(error);
      }
    },
  },
  {
    method: "GET",
    path: "/api/ollama/pulls",
    handler: () => json(getOllamaPullTracker().snapshot()),
  },
  {
    method: "POST",
    path: "/api/ollama/pulls",
    handler: async ({ req }) => {
      const record = await readObjectBody(req, ["model"]);
      if (typeof record.model !== "string" || !record.model.trim()) {
        throw new HttpError('Model name is required, for example { "model": "qwen3:8b" }.', 400);
      }
      try {
        const { pull, reused } = getOllamaPullTracker().start(record.model);
        return json({ pull, reused });
      } catch (error) {
        toHttpError(error);
      }
    },
  },
  {
    method: "POST",
    path: "/api/ollama/pulls/:id/abort",
    handler: ({ params }) => {
      try {
        return json({ pull: getOllamaPullTracker().abort(params.id ?? "") });
      } catch (error) {
        toHttpError(error);
      }
    },
  },
];
