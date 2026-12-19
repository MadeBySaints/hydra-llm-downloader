import { getConfig, removeProviderOption, setProviderOption } from "../core/config.ts";
import { describeFolder } from "../core/mounts.ts";
import { getDownloadManager } from "../engine/queue.ts";
import {
  ModelScopeError,
  buildModelScopeResolveUrl,
  getModelScopeModelInfo,
  getModelScopeToken,
  maskModelScopeToken,
  modelScopeDirectory,
  modelScopeTargetPathForFile,
  sanitizeModelScopeFilePath,
  searchModelScopeModelsPage,
  validateModelScopeRepo,
  validateModelScopeRevision,
} from "../providers/modelscope.ts";
import { LookupBusyError } from "../providers/lookup.ts";
import { HttpError, json, readJsonBody, type Route } from "./base.ts";

const MAX_FILES_PER_REQUEST = 100;

function toHttpError(error: unknown): never {
  if (error instanceof ModelScopeError) throw new HttpError(error.message, error.status);
  if (error instanceof LookupBusyError) {
    throw new HttpError(error.message, 429, { "Retry-After": String(error.retryAfterSeconds) }, { retryAfterSeconds: error.retryAfterSeconds });
  }
  throw error;
}

function parsePage(raw: string | null): number | undefined {
  if (raw === null || raw === "") return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 1 || value > 1000) {
    throw new HttpError("page must be a whole number from 1 to 1000.", 400);
  }
  return value;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function tokenState(): { configured: boolean; masked: string | null } {
  const token = getModelScopeToken();
  return { configured: Boolean(token), masked: maskModelScopeToken(token) };
}

function parseLimit(raw: string | null): number | undefined {
  if (raw === null || raw === "") return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 1 || value > 50) {
    throw new HttpError("limit must be a whole number from 1 to 50.", 400);
  }
  return value;
}

function validateTokenInput(body: unknown): string {
  const record = asRecord(body);
  if (!record || typeof record.token !== "string") {
    throw new HttpError('Request body must be { "token": "..." }.', 400);
  }
  const token = record.token.trim();
  if (!token) throw new HttpError("Token must not be empty.", 400);
  if (token.length > 512) throw new HttpError("Token is too long (512 characters max).", 400);
  if (/\s/.test(token)) throw new HttpError("Token must not contain spaces or line breaks.", 400);
  return token;
}

interface ParsedDownloadRequest {
  repo: string;
  revision: string;
  files: string[];
  priority: boolean;
}

function parseDownloadRequest(body: unknown): ParsedDownloadRequest {
  const record = asRecord(body);
  if (!record) throw new HttpError("Request body must be a JSON object.", 400);
  const allowed = new Set(["repo", "revision", "files", "priority"]);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) throw new HttpError(`Unknown field: ${key}`, 400);
  }

  let repo: string;
  let revision: string;
  try {
    repo = validateModelScopeRepo(record.repo);
    revision = validateModelScopeRevision(record.revision);
  } catch (error) {
    toHttpError(error);
  }

  if (!Array.isArray(record.files) || record.files.length === 0) {
    throw new HttpError("Select at least one file to download.", 400);
  }
  if (record.files.length > MAX_FILES_PER_REQUEST) {
    throw new HttpError(`Too many files in one request (max ${MAX_FILES_PER_REQUEST}).`, 400);
  }
  const files: string[] = [];
  const seen = new Set<string>();
  for (const raw of record.files) {
    let clean: string;
    try {
      clean = sanitizeModelScopeFilePath(raw);
    } catch (error) {
      toHttpError(error);
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      files.push(clean);
    }
  }

  if (record.priority !== undefined && typeof record.priority !== "boolean") {
    throw new HttpError("priority must be true or false.", 400);
  }

  return { repo: repo!, revision: revision!, files, priority: record.priority === true };
}

export const modelScopeRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/modelscope/search",
    handler: async ({ url }) => {
      const query = url.searchParams.get("q") ?? "";
      const ggufParam = url.searchParams.get("gguf");
      const ggufOnly = ggufParam === "1" || ggufParam === "true";
      const limit = parseLimit(url.searchParams.get("limit"));
      const page = parsePage(url.searchParams.get("page"));
      try {
        // An empty query browses models instead of searching.
        const result = await searchModelScopeModelsPage(query, { ggufOnly, limit, page, browse: true });
        return json(result);
      } catch (error) {
        toHttpError(error);
      }
    },
  },
  {
    method: "GET",
    path: "/api/modelscope/model",
    handler: async ({ url }) => {
      const repo = url.searchParams.get("repo") ?? "";
      const revision = url.searchParams.get("revision") ?? undefined;
      const refresh = url.searchParams.get("refresh");
      try {
        const info = await getModelScopeModelInfo(repo, revision, { bypassCache: refresh === "1" || refresh === "true" });
        const folder = getConfig().folders.modelscope;
        const targetFolder = modelScopeDirectory(folder, info.repo);
        const location = describeFolder(targetFolder);
        return json({
          ...info,
          targetFolder,
          targetFolderPersistent: location.persistent,
        });
      } catch (error) {
        toHttpError(error);
      }
    },
  },
  {
    method: "POST",
    path: "/api/modelscope/downloads",
    handler: async ({ req }) => {
      const request = parseDownloadRequest(await readJsonBody(req));
      let info;
      try {
        info = await getModelScopeModelInfo(request.repo, request.revision);
      } catch (error) {
        toHttpError(error);
      }

      const folder = getConfig().folders.modelscope;
      const byPath = new Map(info.files.map((file) => [file.path, file]));
      const modelDir = modelScopeDirectory(folder, info.repo);
      const location = describeFolder(modelDir);
      const warnings: string[] = [];
      if (!location.persistent) {
        warnings.push("The ModelScope folder is outside a host mount. Files saved there are lost when the container is rebuilt.");
      }

      const manager = getDownloadManager();
      const activeByTarget = new Map<string, ReturnType<typeof manager.snapshot>["jobs"][number]>();
      for (const job of manager.snapshot().jobs) {
        if (job.status === "queued" || job.status === "running" || job.status === "paused") {
          activeByTarget.set(job.targetPath, job);
        }
      }

      const jobs = [];
      for (const path of request.files) {
        const file = byPath.get(path);
        if (!file) {
          throw new HttpError(`File not found in ${info.repo}: ${path}`, 400);
        }
        const targetPath = modelScopeTargetPathForFile(folder, info.repo, path);
        const active = activeByTarget.get(targetPath);
        if (active) {
          warnings.push(`Already in the queue: ${path}`);
          jobs.push(active);
          continue;
        }
        const url = buildModelScopeResolveUrl(info.repo, info.revision, path);
        const job = manager.enqueue({
          provider: "modelscope",
          model: info.repo,
          file: path,
          url,
          targetPath,
          priority: request.priority,
          sha256: file.sha256,
          size: file.size > 0 ? file.size : null,
          meta: {
            repo: info.repo,
            revision: info.revision,
            license: info.license,
            gated: info.gated,
          },
        });
        jobs.push(job);
      }

      return json({ jobs, warnings });
    },
  },
  {
    method: "GET",
    path: "/api/providers/modelscope/token",
    handler: () => json(tokenState()),
  },
  {
    method: "PUT",
    path: "/api/providers/modelscope/token",
    handler: async ({ req }) => {
      const token = validateTokenInput(await readJsonBody(req));
      setProviderOption("modelscope", "token", token);
      return json(tokenState());
    },
  },
  {
    method: "DELETE",
    path: "/api/providers/modelscope/token",
    handler: () => {
      removeProviderOption("modelscope", "token");
      return json(tokenState());
    },
  },
];
