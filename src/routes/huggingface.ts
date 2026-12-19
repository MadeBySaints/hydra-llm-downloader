import { getConfig, removeProviderOption, setProviderOption } from "../core/config.ts";
import { describeFolder } from "../core/mounts.ts";
import { getDownloadManager } from "../engine/queue.ts";
import {
  HuggingFaceError,
  buildResolveUrl,
  getHfToken,
  getModelInfo,
  maskToken,
  modelDirectory,
  sanitizeRepoFilePath,
  searchModelsPage,
  targetPathForFile,
  validateRepo,
  validateRevision,
  type HfModelSort,
} from "../providers/huggingface.ts";
import { LookupBusyError } from "../providers/lookup.ts";
import { HttpError, json, readJsonBody, type Route } from "./base.ts";

const MAX_FILES_PER_REQUEST = 100;

function toHttpError(error: unknown): never {
  if (error instanceof HuggingFaceError) throw new HttpError(error.message, error.status);
  if (error instanceof LookupBusyError) {
    throw new HttpError(error.message, 429, { "Retry-After": String(error.retryAfterSeconds) }, { retryAfterSeconds: error.retryAfterSeconds });
  }
  throw error;
}

const HF_SORT_VALUES: HfModelSort[] = ["downloads", "likes", "trending", "recent"];

function parseSort(raw: string | null): HfModelSort | undefined {
  if (raw === null || raw === "") return undefined;
  if (!(HF_SORT_VALUES as string[]).includes(raw)) {
    throw new HttpError("sort must be downloads, likes, trending or recent.", 400);
  }
  return raw as HfModelSort;
}

function parseCursor(raw: string | null): string | undefined {
  if (raw === null || raw === "") return undefined;
  if (raw.length > 2000 || /[\u0000-\u001f\u007f]/.test(raw)) throw new HttpError("Invalid cursor.", 400);
  return raw;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function tokenState(): { configured: boolean; masked: string | null } {
  const token = getHfToken();
  return { configured: Boolean(token), masked: maskToken(token) };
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
    throw new HttpError('Request body must be { "token": "hf_..." }.', 400);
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
    repo = validateRepo(record.repo);
    revision = validateRevision(record.revision);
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
      clean = sanitizeRepoFilePath(raw);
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

export const huggingFaceRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/huggingface/search",
    handler: async ({ url }) => {
      const query = url.searchParams.get("q") ?? "";
      const ggufParam = url.searchParams.get("gguf");
      const ggufOnly = ggufParam === "1" || ggufParam === "true";
      const limit = parseLimit(url.searchParams.get("limit"));
      const sort = parseSort(url.searchParams.get("sort"));
      const cursor = parseCursor(url.searchParams.get("cursor"));
      try {
        // An empty query browses popular models instead of searching.
        const page = await searchModelsPage(query, { ggufOnly, limit, sort, cursor, browse: true });
        return json({ models: page.models, nextCursor: page.nextCursor });
      } catch (error) {
        toHttpError(error);
      }
    },
  },
  {
    method: "GET",
    path: "/api/huggingface/model",
    handler: async ({ url }) => {
      const repo = url.searchParams.get("repo") ?? "";
      const revision = url.searchParams.get("revision") ?? undefined;
      const refresh = url.searchParams.get("refresh");
      try {
        const info = await getModelInfo(repo, revision, { bypassCache: refresh === "1" || refresh === "true" });
        const folder = getConfig().folders.huggingface;
        const targetFolder = modelDirectory(folder, info.repo);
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
    path: "/api/huggingface/downloads",
    handler: async ({ req }) => {
      const request = parseDownloadRequest(await readJsonBody(req));
      let info;
      try {
        info = await getModelInfo(request.repo, request.revision);
      } catch (error) {
        toHttpError(error);
      }

      const folder = getConfig().folders.huggingface;
      const byPath = new Map(info.files.map((file) => [file.path, file]));
      const modelDir = modelDirectory(folder, info.repo);
      const location = describeFolder(modelDir);
      const warnings: string[] = [];
      if (!location.persistent) {
        warnings.push("The Hugging Face folder is outside a host mount. Files saved there are lost when the container is rebuilt.");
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
        const targetPath = targetPathForFile(folder, info.repo, path);
        const active = activeByTarget.get(targetPath);
        if (active) {
          warnings.push(`Already in the queue: ${path}`);
          jobs.push(active);
          continue;
        }
        const url = buildResolveUrl(info.repo, info.revision, path);
        const job = manager.enqueue({
          provider: "huggingface",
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
    path: "/api/providers/huggingface/token",
    handler: () => json(tokenState()),
  },
  {
    method: "PUT",
    path: "/api/providers/huggingface/token",
    handler: async ({ req }) => {
      const token = validateTokenInput(await readJsonBody(req));
      setProviderOption("huggingface", "token", token);
      return json(tokenState());
    },
  },
  {
    method: "DELETE",
    path: "/api/providers/huggingface/token",
    handler: () => {
      removeProviderOption("huggingface", "token");
      return json(tokenState());
    },
  },
];
