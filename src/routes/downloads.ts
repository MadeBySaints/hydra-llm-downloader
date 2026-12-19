import { JobActionError, getDownloadManager } from "../engine/queue.ts";
import { HttpError, json, readJsonBody, type Route } from "./base.ts";

function toHttpError(error: unknown): never {
  if (error instanceof JobActionError) throw new HttpError(error.message, error.status);
  throw error;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

const ACTIONS = new Set(["pause", "resume", "retry"]);

export const downloadRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/downloads",
    handler: () => json(getDownloadManager().snapshot()),
  },
  {
    method: "POST",
    path: "/api/downloads/clear",
    handler: () => json({ removed: getDownloadManager().clearFinished() }),
  },
  {
    method: "PATCH",
    path: "/api/downloads/:id",
    handler: async ({ req, params }) => {
      const id = params.id ?? "";
      const record = asRecord(await readJsonBody(req));
      if (!record) throw new HttpError("Request body must be a JSON object.", 400);
      const allowed = new Set(["priority", "action"]);
      for (const key of Object.keys(record)) {
        if (!allowed.has(key)) throw new HttpError(`Unknown field: ${key}`, 400);
      }
      if (!("priority" in record) && !("action" in record)) {
        throw new HttpError("Provide priority and/or action.", 400);
      }
      if ("priority" in record && typeof record.priority !== "boolean") {
        throw new HttpError("priority must be true or false.", 400);
      }
      if ("action" in record && (typeof record.action !== "string" || !ACTIONS.has(record.action))) {
        throw new HttpError('action must be "pause", "resume" or "retry".', 400);
      }

      const manager = getDownloadManager();
      try {
        let job;
        if ("priority" in record) job = manager.setPriority(id, record.priority as boolean);
        if ("action" in record) job = manager.action(id, record.action as string);
        return json({ job });
      } catch (error) {
        toHttpError(error);
      }
    },
  },
  {
    method: "DELETE",
    path: "/api/downloads/:id",
    handler: ({ params }) => {
      try {
        return json(getDownloadManager().removeOrCancel(params.id ?? ""));
      } catch (error) {
        toHttpError(error);
      }
    },
  },
];
