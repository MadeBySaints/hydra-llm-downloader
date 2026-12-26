import { getConfig, type AppConfig } from "../core/config.ts";
import { MODEL_CACHE_TTL_MS, SEARCH_CACHE_TTL_MS, getLookupGate, tokenKeyPart } from "./lookup.ts";
import {
  compareHfFiles,
  isGguf,
  isMmproj,
  maskToken,
  parseQuant,
  sanitizeRepoFilePath,
  validateRevision,
  type HfFile,
} from "./huggingface.ts";
import {
  deriveModelFeatures,
  estimateModelSizeBytes,
  estimateParamsB,
  modelPageUrl,
  type ModelFeature,
} from "./model-meta.ts";

export const MODELSCOPE_DEFAULT_BASE = "https://modelscope.cn";
/** ModelScope's web API rejects non-browser clients (YUNWAF), so use a browser User-Agent. */
export const MODELSCOPE_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MODELSCOPE_API_TIMEOUT_MS = 8000;

/**
 * Error raised by ModelScope helpers. `status` is the HTTP status our own API
 * should answer with (400 bad input, 401 needs a token, 404 not found,
 * 429 rate limited, 502/503/504 upstream problems).
 */
export class ModelScopeError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "ModelScopeError";
    this.status = status;
  }
}

/** Official source is https://modelscope.cn. HYDRA_MODELSCOPE_BASE_URL overrides it for tests/dev only. */
export function modelscopeBaseUrl(): string {
  const raw = process.env.HYDRA_MODELSCOPE_BASE_URL?.trim();
  if (raw) return raw.replace(/\/+$/, "");
  return MODELSCOPE_DEFAULT_BASE;
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

export function getModelScopeToken(config: AppConfig = getConfig()): string | null {
  const options = config.providerOptions?.modelscope;
  if (!options || typeof options !== "object" || Array.isArray(options)) return null;
  const token = (options as Record<string, unknown>).token;
  if (typeof token !== "string") return null;
  const trimmed = token.trim();
  return trimmed ? trimmed : null;
}

export function maskModelScopeToken(token: string | null): string | null {
  return maskToken(token);
}

/** Auth headers for a ModelScope job at request time. Never stored on a job. */
export function modelScopeHeadersForJob(config: AppConfig = getConfig()): Record<string, string> {
  const token = getModelScopeToken(config);
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// ---------------------------------------------------------------------------
// Validation and pure helpers
// ---------------------------------------------------------------------------

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

const OWNER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;

/** Validate a ModelScope repo id like "Qwen/Qwen3-8B-GGUF". Throws ModelScopeError(400). */
export function validateModelScopeRepo(repoInput: unknown): string {
  if (typeof repoInput !== "string") throw new ModelScopeError('Model repo must be a string like "org/name".', 400);
  const repo = repoInput.trim();
  if (!repo) throw new ModelScopeError('Model repo is required, for example "Qwen/Qwen3-8B-GGUF".', 400);
  const parts = repo.split("/");
  if (repo.length > 200 || parts.length !== 2 || !parts.every((part) => OWNER_PATTERN.test(part))) {
    throw new ModelScopeError(`Invalid ModelScope repo "${repo.slice(0, 80)}". Use the form "org/name".`, 400);
  }
  return repo;
}

/** Validate a revision. ModelScope's default branch is "master". */
export function validateModelScopeRevision(revisionInput: unknown): string {
  if (revisionInput === undefined || revisionInput === null || revisionInput === "") return "master";
  if (typeof revisionInput !== "string") throw new ModelScopeError("Revision must be a string.", 400);
  if (!revisionInput.trim()) return "master";
  try {
    return validateRevision(revisionInput);
  } catch {
    throw new ModelScopeError("Invalid revision name.", 400);
  }
}

export function sanitizeModelScopeFilePath(input: unknown): string {
  try {
    return sanitizeRepoFilePath(input);
  } catch (error) {
    throw new ModelScopeError(messageOf(error), 400);
  }
}

function encodeRepo(repo: string): string {
  return repo.split("/").map(encodeURIComponent).join("/");
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** Folder for a repo's files: <provider folder>/<repo>, e.g. /data/modelscope/org/name. */
export function modelScopeDirectory(folder: string, repo: string): string {
  const cleanFolder = folder.replace(/\/+$/, "");
  return `${cleanFolder}/${validateModelScopeRepo(repo)}`;
}

/** Final path for one repo file: <provider folder>/<repo>/<file path>. */
export function modelScopeTargetPathForFile(folder: string, repo: string, filePath: string): string {
  const dir = modelScopeDirectory(folder, repo);
  const cleanPath = sanitizeModelScopeFilePath(filePath);
  const target = `${dir}/${cleanPath}`;
  if (!target.startsWith(`${dir}/`)) throw new ModelScopeError("Invalid file path.", 400);
  return target;
}

/** Download URL: <base>/<repo>/resolve/<revision>/<file path>. */
export function buildModelScopeResolveUrl(
  repoInput: string,
  revisionInput: string | null | undefined,
  filePath: string,
  baseUrl: string = modelscopeBaseUrl(),
): string {
  const repo = validateModelScopeRepo(repoInput);
  const revision = validateModelScopeRevision(revisionInput);
  const file = sanitizeModelScopeFilePath(filePath);
  return `${baseUrl.replace(/\/+$/, "")}/${encodeRepo(repo)}/resolve/${encodePath(revision)}/${encodePath(file)}`;
}

function normalizeSha(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.trim().toLowerCase().replace(/^sha256:/, "");
  return /^[a-f0-9]{64}$/.test(cleaned) ? cleaned : null;
}

function positiveNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  }
  return null;
}

function normalizeGated(value: unknown): boolean | string {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || trimmed === "false") return false;
    return trimmed;
  }
  return false;
}

function stringList(value: unknown, max = 8): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim()) out.push(item.trim());
    else {
      const record = asRecord(item);
      const name = record && (typeof record.Name === "string" ? record.Name : typeof record.name === "string" ? record.name : null);
      if (name && name.trim()) out.push(name.trim());
    }
    if (out.length >= max) break;
  }
  return out;
}

function licenseFrom(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (Array.isArray(value)) {
    for (const item of value) {
      const inner = licenseFrom(item);
      if (inner) return inner;
    }
    return null;
  }
  const record = asRecord(value);
  if (record) {
    for (const key of ["Name", "name", "License", "license", "value"]) {
      const inner = licenseFrom(record[key]);
      if (inner) return inner;
    }
  }
  return null;
}

function makeModelScopeFile(path: string, size: number, sha256: string | null): HfFile {
  const gguf = isGguf(path);
  return {
    path,
    size: Math.max(0, Math.floor(size)),
    sha256,
    isGguf: gguf,
    isMmproj: isMmproj(path),
    quant: parseQuant(path),
  };
}

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------

export interface ModelScopeSearchResult {
  id: string;
  author: string;
  downloads: number;
  likes: number;
  gated: boolean | string;
  tags: string[];
  lastModified: string | null;
  pipelineTag: string | null;
  /** Public ModelScope model page. */
  url: string;
  /** Feature hints derived from tags, tasks and name. */
  features: ModelFeature[];
  /** Estimated parameter count in billions, from the model id. */
  paramsB: number | null;
  /** Rough Q4 file size in bytes, from paramsB. */
  estimatedSizeBytes: number | null;
}

export interface ModelScopeModelInfo {
  repo: string;
  revision: string;
  gated: boolean | string;
  license: string | null;
  files: HfFile[];
  totalGgufBytes: number;
  hasGguf: boolean;
  features: ModelFeature[];
  contextLength: number | null;
  paramsB: number | null;
  estimatedSizeBytes: number | null;
  pageUrl: string;
}

function firstTaskName(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  for (const item of value) {
    if (typeof item === "string" && item.trim()) return item.trim();
    const record = asRecord(item);
    const name = record && (typeof record.Name === "string" ? record.Name : typeof record.name === "string" ? record.name : null);
    if (name && name.trim()) return name.trim();
  }
  return null;
}

function timestampOrIso(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return new Date(value * 1000).toISOString();
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d{9,13}$/.test(trimmed)) {
      const seconds = Number(trimmed) > 1e11 ? Number(trimmed) / 1000 : Number(trimmed);
      return new Date(seconds * 1000).toISOString();
    }
    return trimmed;
  }
  return null;
}

/**
 * Parse the ModelScope site search answer (PUT /api/v1/dolphin/models):
 * { Code, Data: { Model: { Models: [{ Path, Name, Downloads, Stars, Tags, Tasks, LastUpdatedTime }], TotalCount } } }.
 */
export interface ModelScopeSearchPage {
  models: ModelScopeSearchResult[];
  totalCount: number | null;
  rawCount: number;
}

export function parseModelScopeSearchPage(
  raw: unknown,
  options: { ggufOnly?: boolean; limit?: number } = {},
): ModelScopeSearchPage {
  const root = asRecord(raw);
  const data = root ? asRecord(root.Data ?? root.data) : null;
  const model = data ? asRecord(data.Model ?? data.model) : null;
  const list = model ? (model.Models ?? model.models) : null;
  if (!root || !model || !Array.isArray(list)) {
    throw new ModelScopeError("modelscope.cn sent an unexpected answer.", 502);
  }
  const ggufOnly = options.ggufOnly === true;
  const limit = typeof options.limit === "number" && options.limit > 0 ? Math.floor(options.limit) : 20;
  const results: ModelScopeSearchResult[] = [];
  const seen = new Set<string>();
  const rawTotal = model.TotalCount ?? model.totalCount ?? model.Total ?? model.total;
  const totalCount =
    typeof rawTotal === "number" && Number.isFinite(rawTotal) && rawTotal >= 0 ? Math.floor(rawTotal) : null;

  for (const item of list) {
    if (results.length >= limit) break;
    const record = asRecord(item);
    if (!record) continue;
    const path = typeof record.Path === "string" ? record.Path : "";
    const name = typeof record.Name === "string" ? record.Name : "";
    const rawId =
      path && name
        ? `${path}/${name}`
        : typeof record.id === "string"
          ? record.id
          : typeof record.model_id === "string"
            ? record.model_id
            : "";
    let id: string;
    try {
      id = validateModelScopeRepo(rawId);
    } catch {
      continue;
    }
    if (seen.has(id)) continue;
    const tags = stringList(record.tags ?? record.Tags);
    if (ggufOnly) {
      const looksGguf = id.toLowerCase().includes("gguf") || tags.some((tag) => tag.toLowerCase().replace(/[-_]/g, "") === "gguf");
      if (!looksGguf) continue;
    }
    seen.add(id);
    const pipelineTag =
      typeof record.pipeline_tag === "string" ? record.pipeline_tag : firstTaskName(record.Tasks ?? record.tasks);
    const paramsB = estimateParamsB(id);
    results.push({
      id,
      author: id.split("/")[0]!,
      downloads: positiveNumber(record.downloads ?? record.Downloads) ?? 0,
      likes: positiveNumber(record.likes ?? record.Likes ?? record.Stars ?? record.stars) ?? 0,
      gated: normalizeGated(record.gated ?? record.Gated),
      tags: tags.slice(0, 8),
      lastModified: timestampOrIso(
        record.lastModified ?? record.last_modified ?? record.LastUpdatedTime ?? record.lastUpdatedTime,
      ),
      pipelineTag,
      url: modelPageUrl("modelscope", id),
      features: deriveModelFeatures({ id, tags, pipelineTag }),
      paramsB,
      estimatedSizeBytes: paramsB ? estimateModelSizeBytes(paramsB) : null,
    });
  }
  return { models: results, totalCount, rawCount: list.length };
}

export function parseModelScopeSearchResults(
  raw: unknown,
  options: { ggufOnly?: boolean; limit?: number } = {},
): ModelScopeSearchResult[] {
  return parseModelScopeSearchPage(raw, options).models;
}

export interface ModelScopeDetails {
  license: string | null;
  gated: boolean | string;
}

/** Parse GET /api/v1/models/<repo> -> { Code, Data: { License, Gated, ... } }. */
export function parseModelScopeDetails(raw: unknown): ModelScopeDetails {
  const root = asRecord(raw);
  const data = root ? asRecord(root.Data ?? root.data) : null;
  if (!data) return { license: null, gated: false };
  const license = licenseFrom(data.License ?? data.license ?? data.Licenses ?? data.licenses);
  const gated = normalizeGated(data.Gated ?? data.gated);
  return { license, gated };
}

/** Parse GET /api/v1/models/<repo>/repo/files -> { Code, Data: { Files: [{ Path, Size, Sha256, Type }] } }. */
export function parseModelScopeFiles(repo: string, revision: string, raw: unknown): ModelScopeModelInfo {
  const root = asRecord(raw);
  const data = root ? asRecord(root.Data ?? root.data) : null;
  const list = data?.Files ?? data?.files;
  if (!root || !data || !Array.isArray(list)) {
    throw new ModelScopeError("modelscope.cn sent an unexpected answer.", 502);
  }
  const files: HfFile[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const record = asRecord(item);
    if (!record) continue;
    const type = String(record.Type ?? record.type ?? "blob").toLowerCase();
    if (type !== "blob" && type !== "file") continue;
    const rawPath = typeof record.Path === "string" ? record.Path : typeof record.path === "string" ? record.path : "";
    if (!rawPath || rawPath.endsWith("/")) continue;
    let path: string;
    try {
      path = sanitizeRepoFilePath(rawPath);
    } catch {
      continue;
    }
    if (seen.has(path)) continue;
    seen.add(path);
    const size = positiveNumber(record.Size ?? record.size) ?? 0;
    const sha = normalizeSha(record.Sha256 ?? record.sha256 ?? record.SHA256);
    files.push(makeModelScopeFile(path, size, sha));
  }
  files.sort(compareHfFiles);
  const mainGguf = files.filter((file) => file.isGguf && !file.isMmproj);
  const tags = stringList(data.Tags ?? data.tags, 16);
  const pipelineTag = typeof data.pipeline_tag === "string" ? data.pipeline_tag : firstTaskName(data.Tasks ?? data.tasks);
  if (files.some((file) => file.isMmproj)) tags.push("mmproj");
  const paramsB = estimateParamsB(repo);
  return {
    repo,
    revision,
    gated: normalizeGated(data.Gated ?? data.gated),
    license: licenseFrom(data.License ?? data.license),
    files,
    totalGgufBytes: mainGguf.reduce((sum, file) => sum + file.size, 0),
    hasGguf: mainGguf.length > 0,
    features: deriveModelFeatures({ id: repo, tags, pipelineTag }),
    contextLength: null,
    paramsB,
    estimatedSizeBytes: paramsB ? estimateModelSizeBytes(paramsB) : null,
    pageUrl: modelPageUrl("modelscope", repo),
  };
}

// ---------------------------------------------------------------------------
// Network
// ---------------------------------------------------------------------------

export interface ModelScopeRequestOptions {
  fetchImpl?: typeof fetch;
  token?: string | null;
  timeoutMs?: number;
  baseUrl?: string;
  /** Skip the lookup cache read (explicit refresh). A lookup slot is still used. */
  bypassCache?: boolean;
}

function mapUpstreamStatus(status: number): ModelScopeError {
  if (status === 401 || status === 403) {
    return new ModelScopeError(
      `ModelScope refused access (HTTP ${status}). If this model is private or restricted, add a ModelScope token in the Models panel.`,
      401,
    );
  }
  if (status === 404) return new ModelScopeError("Not found on modelscope.cn (HTTP 404). Check the model name and revision.", 404);
  if (status === 429) return new ModelScopeError("ModelScope rate limit reached. Wait a moment and try again.", 429);
  return new ModelScopeError(`modelscope.cn returned HTTP ${status}.`, 502);
}

async function msRequestJson(
  method: "GET" | "PUT",
  pathAndQuery: string,
  body: unknown,
  options: ModelScopeRequestOptions = {},
): Promise<unknown> {
  const fetchFn = options.fetchImpl ?? fetch;
  const base = (options.baseUrl ?? modelscopeBaseUrl()).replace(/\/+$/, "");
  const token = options.token !== undefined ? options.token : getModelScopeToken();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? MODELSCOPE_API_TIMEOUT_MS);

  try {
    let response: Response;
    try {
      response = await fetchFn(`${base}${pathAndQuery}`, {
        method,
        headers: {
          Accept: "application/json",
          "User-Agent": MODELSCOPE_USER_AGENT,
          ...(body !== undefined ? { "Content-Type": "application/json", Referer: `${base}/models` } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
        redirect: "follow",
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new ModelScopeError("modelscope.cn took too long to answer. Check your network connection and try again.", 504);
      }
      throw new ModelScopeError(`Could not reach modelscope.cn. Check your network connection and try again. (${messageOf(error)})`, 503);
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw mapUpstreamStatus(response.status);
    }

    try {
      return await response.json();
    } catch {
      throw new ModelScopeError("modelscope.cn sent an unexpected answer.", 502);
    }
  } finally {
    clearTimeout(timeout);
  }
}

export interface ModelScopeSearchOptions extends ModelScopeRequestOptions {
  ggufOnly?: boolean;
  limit?: number;
  /** 1-based result page. Defaults to 1. */
  page?: number;
  /** Allow an empty query to browse models. */
  browse?: boolean;
}

export interface ModelScopeSearchPageResult {
  models: ModelScopeSearchResult[];
  page: number;
  pageSize: number;
  total: number | null;
  hasMore: boolean;
}

export const MODELSCOPE_MAX_PAGE = 1000;

/**
 * Search or browse models on modelscope.cn, one page at a time. Uses the site
 * search endpoint (PUT /api/v1/dolphin/models), because the openapi list
 * endpoint ignores the query. When ggufOnly is set, non-GGUF results are
 * filtered out after the lookup, so a page can show fewer models.
 */
export async function searchModelScopeModelsPage(
  queryInput: unknown,
  options: ModelScopeSearchOptions = {},
): Promise<ModelScopeSearchPageResult> {
  if (typeof queryInput !== "string") {
    throw new ModelScopeError('Enter a search term, for example "qwen gguf".', 400);
  }
  const query = queryInput.trim();
  if (!query && options.browse !== true) {
    throw new ModelScopeError('Enter a search term, for example "qwen gguf".', 400);
  }
  if (query.length > 200) throw new ModelScopeError("Search term is too long (200 characters max).", 400);

  let limit = 20;
  if (options.limit !== undefined) {
    if (!Number.isFinite(options.limit) || options.limit < 1 || options.limit > 50) {
      throw new ModelScopeError("limit must be a number from 1 to 50.", 400);
    }
    limit = Math.floor(options.limit);
  }

  let page = 1;
  if (options.page !== undefined) {
    if (!Number.isFinite(options.page) || !Number.isInteger(options.page) || options.page < 1 || options.page > MODELSCOPE_MAX_PAGE) {
      throw new ModelScopeError(`page must be a whole number from 1 to ${MODELSCOPE_MAX_PAGE}.`, 400);
    }
    page = options.page;
  }

  const work = async (): Promise<ModelScopeSearchPageResult> => {
    const raw = await msRequestJson(
      "PUT",
      "/api/v1/dolphin/models",
      {
        PageSize: limit,
        PageNumber: page,
        SortBy: "Default",
        Target: "",
        SingleCriterion: [],
        Name: query,
      },
      options,
    );
    const parsed = parseModelScopeSearchPage(raw, { ggufOnly: options.ggufOnly, limit });
    const hasMore = parsed.totalCount !== null ? page * limit < parsed.totalCount : parsed.rawCount >= limit;
    return { models: parsed.models, page, pageSize: limit, total: parsed.totalCount, hasMore };
  };
  if (options.fetchImpl) return work();

  const token = options.token !== undefined ? options.token : getModelScopeToken();
  const base = (options.baseUrl ?? modelscopeBaseUrl()).replace(/\/+$/, "");
  const key = JSON.stringify(["ms", "search", base, tokenKeyPart(token), query, options.ggufOnly === true, limit, page]);
  return getLookupGate("modelscope").run(key, work, SEARCH_CACHE_TTL_MS);
}

/** Search or browse models on modelscope.cn. Returns one page of models. */
export async function searchModelScopeModels(queryInput: unknown, options: ModelScopeSearchOptions = {}): Promise<ModelScopeSearchResult[]> {
  return (await searchModelScopeModelsPage(queryInput, options)).models;
}

/** Model details and file list (sizes and SHA-256 when ModelScope lists them). */
export async function getModelScopeModelInfo(
  repoInput: unknown,
  revisionInput?: unknown,
  options: ModelScopeRequestOptions = {},
): Promise<ModelScopeModelInfo> {
  const repo = validateModelScopeRepo(repoInput);
  const revision = validateModelScopeRevision(revisionInput);

  const work = async (): Promise<ModelScopeModelInfo> => {
    const rawFiles = await msRequestJson(
      "GET",
      `/api/v1/models/${encodeRepo(repo)}/repo/files?Revision=${encodeURIComponent(revision)}&Recursive=true`,
      undefined,
      options,
    );
    const info = parseModelScopeFiles(repo, revision, rawFiles);

    // The details endpoint adds licence and gated state; ignore failures here.
    try {
      const rawDetails = await msRequestJson("GET", `/api/v1/models/${encodeRepo(repo)}`, undefined, options);
      const details = parseModelScopeDetails(rawDetails);
      if (details.license) info.license = details.license;
      if (details.gated) info.gated = details.gated;
    } catch {
      // keep the file list even when details are unavailable
    }
    return info;
  };
  if (options.fetchImpl) return work();

  const token = options.token !== undefined ? options.token : getModelScopeToken();
  const base = (options.baseUrl ?? modelscopeBaseUrl()).replace(/\/+$/, "");
  const key = JSON.stringify(["ms", "model", base, tokenKeyPart(token), repo, revision]);
  return getLookupGate("modelscope").run(key, work, MODEL_CACHE_TTL_MS, { bypassCache: options.bypassCache === true });
}
