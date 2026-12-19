import { BackupError, createBackup, deleteBackup, listBackups, readBackupText, restoreBackup } from "../core/backup.ts";
import { HttpError, json, type Route } from "./base.ts";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function toHttpError(error: unknown): never {
  if (error instanceof BackupError) throw new HttpError(error.message, error.status);
  throw error;
}

export const backupRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/backups",
    handler: () => json({ backups: listBackups() }),
  },
  {
    method: "POST",
    path: "/api/backups",
    handler: async ({ req }) => {
      let reason = "manual";
      const text = await req.text().catch(() => "");
      if (text.trim()) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new HttpError("Request body must be valid JSON.", 400);
        }
        const record = asRecord(parsed);
        if (!record) throw new HttpError("Request body must be a JSON object.", 400);
        for (const key of Object.keys(record)) {
          if (key !== "reason") throw new HttpError(`Unknown field: ${key}`, 400);
        }
        if ("reason" in record) {
          if (typeof record.reason !== "string") throw new HttpError("reason must be a string.", 400);
          reason = record.reason;
        }
      }
      try {
        const backup = createBackup(reason);
        return json({ backup }, 201);
      } catch (error) {
        toHttpError(error);
      }
    },
  },
  {
    method: "POST",
    path: "/api/backups/:name/restore",
    handler: ({ params }) => {
      try {
        return json(restoreBackup(params.name ?? ""));
      } catch (error) {
        toHttpError(error);
      }
    },
  },
  {
    method: "GET",
    path: "/api/backups/:name/download",
    handler: ({ params }) => {
      try {
        const file = readBackupText(params.name ?? "");
        return new Response(file.content, {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Disposition": `attachment; filename="${file.name}"`,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      } catch (error) {
        toHttpError(error);
      }
    },
  },
  {
    method: "DELETE",
    path: "/api/backups/:name",
    handler: ({ params }) => {
      try {
        return json(deleteBackup(params.name ?? ""));
      } catch (error) {
        toHttpError(error);
      }
    },
  },
];

