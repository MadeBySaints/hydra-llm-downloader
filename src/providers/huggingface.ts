import { getConfig, type AppConfig } from "../core/config.ts";
import { MODEL_CACHE_TTL_MS, SEARCH_CACHE_TTL_MS, getLookupGate, tokenKeyPart } from "./lookup.ts";
import {
  deriveModelFeatures,
  estimateModelSizeBytes,
  estimateParamsB,
  modelPageUrl,
  type ModelFeature,
} from "./model-meta.ts";

export const HF_DEFAULT_BASE = "https://huggingface.co";
export const HF_USER_AGENT = "hydrallmstudio/0.2";
const HF_API_TIMEOUT_MS = 8000;

/**
 * Error raised by Hugging Face helpers. `status` is the HTTP status our own
 * API should answer with (400 bad input, 401 needs a token, 404 not found,
 * 429 rate limited, 502/503/504 upstream problems).
 */
export class HuggingFaceError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "HuggingFaceError";
    this.status = status;
  }
}

/**
 * Official source is https://huggingface.co. HYDRA_HF_BASE_URL is a test/dev
 * override (for example a local mock server in the test suite); it is not
 * meant for normal use.
 */
export function hfBaseUrl(): string {
  const raw = process.env.HYDRA_HF_BASE_URL?.trim();
  if (raw) return raw.replace(/\/+$/, "");
  return HF_DEFAULT_BASE;
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

export function getHfToken(config: AppConfig = getConfig()): string | null {
  const options = config.providerOptions?.huggingface;
  if (!options || typeof options !== "object" || Array.isArray(options)) return null;
  const token = (options as Record<string, unknown>).token;
  if (typeof token !== "string") return null;
  const trimmed = token.trim();
  return trimmed ? trimmed : null;
}

/** Short, non-reversible display form of a token, e.g. "hf_…abcd". */
export function maskToken(token: string | null): string | null {
  if (!token) return null;
  if (token.length <= 8) return "••••";
  return `${token.slice(0, 3)}…${token.slice(-4)}`;
}

export function buildAuthHeaders(token: string | null): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** Auth headers for a job at request time. Never stored on the job. */
export function headersForJob(provider: string, config: AppConfig = getConfig()): Record<string, string> {
  if (provider !== "huggingface") return {};
  return buildAuthHeaders(getHfToken(config));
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

const REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}(\/[A-Za-z0-9][A-Za-z0-9._-]{0,95})?$/;

/** Validate a repo id like "org/name" or "name". Throws HuggingFaceError(400). */
export function validateRepo(repoInput: unknown): string {
  if (typeof repoInput !== "string") throw new HuggingFaceError("Model repo must be a string like \"org/name\".", 400);
  const repo = repoInput.trim();
  if (!repo) throw new HuggingFaceError("Model repo is required, for example \"org/name\".", 400);
  if (repo.length > 200 || !REPO_PATTERN.test(repo)) {
    throw new HuggingFaceError(`Invalid model repo \"${repo.slice(0, 80)}\". Use the form \"org/name\" or \"name\".`, 400);
  }
  return repo;
}

/** Validate a revision (branch, tag or commit). Defaults to "main". */
export function validateRevision(revisionInput: unknown): string {
  if (revisionInput === undefined || revisionInput === null || revisionInput === "") return "main";
  if (typeof revisionInput !== "string") throw new HuggingFaceError("Revision must be a string.", 400);
  const revision = revisionInput.trim();
  if (!revision) return "main";
  if (revision.length > 200 || !/^[A-Za-z0-9._/-]+$/.test(revision)) {
    throw new HuggingFaceError("Invalid revision name.", 400);
  }
  const parts = revision.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new HuggingFaceError("Invalid revision name.", 400);
  }
  return revision;
}

/**
 * Validate a repo-relative file path (like "Qwen3-8B-Q4_K_M.gguf" or
 * "subfolder/file.gguf"). Rejects traversal and characters that are not valid
 * in file names on Windows, because the path becomes part of the target path.
 */
export function sanitizeRepoFilePath(input: unknown): string {
  if (typeof input !== "string") throw new HuggingFaceError("File path must be a string.", 400);
  const path = input;
  if (!path || path.length > 500) throw new HuggingFaceError("Invalid file path.", 400);
  if (path.startsWith("/") || path.endsWith("/") || path.includes("\\")) {
    throw new HuggingFaceError(`Invalid file path: ${path.slice(0, 120)}`, 400);
  }
  if (/[<>:"|?*\u0000-\u001f]/.test(path)) {
    throw new HuggingFaceError(`File path contains characters that cannot be saved on Windows: ${path.slice(0, 120)}`, 400);
  }
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new HuggingFaceError(`Invalid file path: ${path.slice(0, 120)}`, 400);
  }
  return path;
}

function encodeRepo(repo: string): string {
  return repo.split("/").map(encodeURIComponent).join("/");
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** Folder for a repo's files: <provider folder>/<repo> (e.g. /data/huggingface/org/name). */
export function modelDirectory(folder: string, repo: string): string {
  const cleanFolder = folder.replace(/\/+$/, "");
  return `${cleanFolder}/${validateRepo(repo)}`;
}

/** Final path for one repo file: <provider folder>/<repo>/<file path>. */
export function targetPathForFile(folder: string, repo: string, filePath: string): string {
  const dir = modelDirectory(folder, repo);
  const cleanPath = sanitizeRepoFilePath(filePath);
  const target = `${dir}/${cleanPath}`;
  if (!target.startsWith(`${dir}/`)) throw new HuggingFaceError("Invalid file path.", 400);
  return target;
}

/** Download URL: <base>/<repo>/resolve/<revision>/<file path>. */
export function buildResolveUrl(repoInput: string, revisionInput: string | null | undefined, filePath: string, baseUrl: string = hfBaseUrl()): string {
  const repo = validateRepo(repoInput);
  const revision = validateRevision(revisionInput);
  const file = sanitizeRepoFilePath(filePath);
  return `${baseUrl.replace(/\/+$/, "")}/${encodeRepo(repo)}/resolve/${encodePath(revision)}/${encodePath(file)}`;
}

export function isGguf(filePath: string): boolean {
  return filePath.toLowerCase().endsWith(".gguf");
}

/** Vision projector files (mmproj) are optional extras for multimodal GGUFs. */
export function isMmproj(filePath: string): boolean {
  const base = filePath.split("/").pop() ?? filePath;
  return /^mmproj/i.test(base) && isGguf(base);
}

const QUANT_PATTERN = /(?:UD-)?(IQ\d+(?:_[A-Z]{1,4})*|Q\d+(?:_[A-Z0-9]{1,4})*|BF16|F16|F32|FP16|FP32|MXFP4(?:_MOE)?)/i;

/** Pull the quantisation label out of a GGUF file name, e.g. "Q4_K_M". */
export function parseQuant(filePath: string): string | null {
  const base = filePath.split("/").pop() ?? filePath;
  if (!isGguf(base)) return null;
  const match = QUANT_PATTERN.exec(base);
  if (!match) return null;
  return match[0].toUpperCase();
}

const QUANT_ORDER = [
  "IQ1_S",
  "IQ1_M",
  "IQ2_XXS",
  "IQ2_XS",
  "IQ2_S",
  "IQ2_M",
  "Q2_K",
  "Q2_K_S",
  "IQ3_XXS",
  "IQ3_XS",
  "IQ3_S",
  "IQ3_M",
  "Q3_K_S",
  "Q3_K_M",
  "Q3_K_L",
  "IQ4_NL",
  "IQ4_XS",
  "Q4_0",
  "Q4_1",
  "Q4_K_S",
  "Q4_K_M",
  "Q5_0",
  "Q5_1",
  "Q5_K_S",
  "Q5_K_M",
  "Q6_K",
  "Q8_0",
  "F16",
  "FP16",
  "BF16",
  "F32",
  "FP32",
];

function quantRank(quant: string | null): number {
  if (!quant) return 999;
  const base = quant.replace(/^UD-/, "");
  const index = QUANT_ORDER.indexOf(base);
  return index >= 0 ? index : 998;
}

function fileGroup(file: HfFile): number {
  if (file.isGguf && !file.isMmproj) return 0;
  if (file.isMmproj) return 1;
  return 2;
}

export function compareHfFiles(a: HfFile, b: HfFile): number {
  const group = fileGroup(a) - fileGroup(b);
  if (group !== 0) return group;
  if (group === 0) {
    const rank = quantRank(a.quant) - quantRank(b.quant);
    if (rank !== 0) return rank;
  }
  return a.path.localeCompare(b.path, undefined, { sensitivity: "base" });
}

export interface HfFile {
  path: string;
  size: number;
  sha256: string | null;
  isGguf: boolean;
  isMmproj: boolean;
  quant: string | null;
}

export interface HfModelInfo {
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

export interface HfSearchResult {
  id: string;
  author: string;
  downloads: number;
  likes: number;
  gated: boolean | string;
  tags: string[];
  lastModified: string | null;
  pipelineTag: string | null;
  /** Public Hugging Face model page. */
  url: string;
  /** Feature hints derived from tags, pipeline and name. */
  features: ModelFeature[];
  /** Estimated parameter count in billions, from the model id. */
  paramsB: number | null;
  /** Rough Q4 file size in bytes, from paramsB. */
  estimatedSizeBytes: number | null;
}

function normalizeSha(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.trim().toLowerCase().replace(/^sha256:/, "");
  return /^[a-f0-9]{64}$/.test(cleaned) ? cleaned : null;
}

function positiveNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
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

function normalizeLicense(raw: Record<string, unknown>): string | null {
  const card = asRecord(raw.cardData);
  if (card) {
    const candidates = [card.license, card.license_name];
    for (const candidate of candidates) {
      if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
      if (Array.isArray(candidate)) {
        const first = candidate.find((item): item is string => typeof item === "string" && item.trim().length > 0);
        if (first) return first.trim();
      }
    }
  }
  if (Array.isArray(raw.tags)) {
    for (const tag of raw.tags) {
      if (typeof tag === "string" && tag.toLowerCase().startsWith("license:")) {
        const value = tag.slice("license:".length).trim();
        if (value) return value;
      }
    }
  }
  return null;
}

function makeHfFile(path: string, size: number, sha256: string | null): HfFile {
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

/** Parse the /api/models/<repo>?blobs=true answer into our model info. */
export function parseModelInfo(repo: string, revision: string, raw: unknown): HfModelInfo {
  const record = asRecord(raw);
  if (!record) throw new HuggingFaceError("huggingface.co sent an unexpected answer.", 502);

  const files: HfFile[] = [];
  const seen = new Set<string>();
  if (Array.isArray(record.siblings)) {
    for (const item of record.siblings) {
      const sibling = asRecord(item);
      if (!sibling || typeof sibling.rfilename !== "string") continue;
      const path = sibling.rfilename;
      if (!path || seen.has(path)) continue;
      try {
        sanitizeRepoFilePath(path);
      } catch {
        continue;
      }
      const lfs = asRecord(sibling.lfs);
      const size = positiveNumber(sibling.size) ?? positiveNumber(lfs?.size) ?? 0;
      const sha = normalizeSha(lfs?.sha256) ?? normalizeSha(lfs?.oid);
      seen.add(path);
      files.push(makeHfFile(path, size, sha));
    }
  }

  return finishInfo(repo, revision, record, files);
}

function stringTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function positiveInteger(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  }
  return null;
}

/** Context window from HF model config, when the API lists it. */
function contextLengthFromRaw(raw: Record<string, unknown>): number | null {
  const gguf = asRecord(raw.gguf);
  const ggufContext = positiveInteger(gguf?.context_length ?? gguf?.contextLength);
  if (ggufContext) return ggufContext;
  const config = asRecord(raw.config);
  if (config) {
    const direct = positiveInteger(config.max_position_embeddings ?? config.maxPositionEmbeddings);
    if (direct) return direct;
    const textConfig = asRecord(config.text_config ?? config.textConfig);
    const nested = positiveInteger(textConfig?.max_position_embeddings ?? textConfig?.maxPositionEmbeddings);
    if (nested) return nested;
  }
  return positiveInteger(raw.max_position_embeddings ?? raw.maxPositionEmbeddings);
}

function finishInfo(repo: string, revision: string, record: Record<string, unknown>, files: HfFile[]): HfModelInfo {
  files.sort(compareHfFiles);
  const mainGguf = files.filter((file) => file.isGguf && !file.isMmproj);
  const tags = stringTags(record.tags);
  const pipelineTag = typeof record.pipeline_tag === "string" ? record.pipeline_tag : null;
  if (files.some((file) => file.isMmproj)) tags.push("mmproj");
  const paramsB = estimateParamsB(repo);
  return {
    repo,
    revision,
    gated: normalizeGated(record.gated),
    license: normalizeLicense(record),
    files,
    totalGgufBytes: mainGguf.reduce((sum, file) => sum + file.size, 0),
    hasGguf: mainGguf.length > 0,
    features: deriveModelFeatures({ id: repo, tags, pipelineTag }),
    contextLength: contextLengthFromRaw(record),
    paramsB,
    estimatedSizeBytes: paramsB ? estimateModelSizeBytes(paramsB) : null,
    pageUrl: modelPageUrl("huggingface", repo),
  };
}

/** Merge tree listing sizes/hashes into parsed model info (fills missing sizes). */
export function mergeTreeIntoInfo(info: HfModelInfo, treeRaw: unknown): HfModelInfo {
  if (!Array.isArray(treeRaw)) return info;
  const byPath = new Map(info.files.map((file) => [file.path, file]));
  for (const item of treeRaw) {
    const entry = asRecord(item);
    if (!entry || typeof entry.path !== "string") continue;
    if (entry.type !== undefined && entry.type !== "file") continue;
    const path = entry.path;
    let safe: string;
    try {
      safe = sanitizeRepoFilePath(path);
    } catch {
      continue;
    }
    const lfs = asRecord(entry.lfs);
    const size = positiveNumber(entry.size) ?? positiveNumber(lfs?.size) ?? 0;
    const sha = normalizeSha(lfs?.sha256) ?? normalizeSha(lfs?.oid);
    const existing = byPath.get(safe);
    if (existing) {
      if (existing.size <= 0 && size > 0) existing.size = size;
      if (!existing.sha256 && sha) existing.sha256 = sha;
    } else {
      const file = makeHfFile(safe, size, sha);
      info.files.push(file);
      byPath.set(safe, file);
    }
  }
  info.files.sort(compareHfFiles);
  const mainGguf = info.files.filter((file) => file.isGguf && !file.isMmproj);
  info.totalGgufBytes = mainGguf.reduce((sum, file) => sum + file.size, 0);
  info.hasGguf = mainGguf.length > 0;
  return info;
}

export function parseSearchResults(raw: unknown): HfSearchResult[] {
  if (!Array.isArray(raw)) throw new HuggingFaceError("huggingface.co sent an unexpected answer.", 502);
  const results: HfSearchResult[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (!record || typeof record.id !== "string") continue;
    const id = record.id;
    try {
      validateRepo(id);
    } catch {
      continue;
    }
    const tags = stringTags(record.tags).slice(0, 16);
    const pipelineTag = typeof record.pipeline_tag === "string" ? record.pipeline_tag : null;
    const paramsB = estimateParamsB(id);
    results.push({
      id,
      author: id.includes("/") ? id.split("/")[0]! : "",
      downloads: positiveNumber(record.downloads) ?? 0,
      likes: positiveNumber(record.likes) ?? 0,
      gated: normalizeGated(record.gated),
      tags,
      lastModified: typeof record.lastModified === "string" ? record.lastModified : null,
      pipelineTag,
      url: modelPageUrl("huggingface", id),
      features: deriveModelFeatures({ id, tags, pipelineTag }),
      paramsB,
      estimatedSizeBytes: paramsB ? estimateModelSizeBytes(paramsB) : null,
    });
  }
  return results;
}

// ---------------------------------------------------------------------------
// Network
// ---------------------------------------------------------------------------

export interface HfRequestOptions {
  fetchImpl?: typeof fetch;
  token?: string | null;
  timeoutMs?: number;
  baseUrl?: string;
  /** Skip the lookup cache read (explicit refresh). A lookup slot is still used. */
  bypassCache?: boolean;
}

function mapUpstreamStatus(status: number): HuggingFaceError {
  if (status === 401 || status === 403) {
    return new HuggingFaceError(
      `Hugging Face refused access (HTTP ${status}). If this model is gated, add a Hugging Face token in the Models panel and accept the licence on huggingface.co.`,
      401,
    );
  }
  if (status === 404) return new HuggingFaceError("Not found on huggingface.co (HTTP 404). Check the model name and revision.", 404);
  if (status === 429) return new HuggingFaceError("Hugging Face rate limit reached. Wait a moment and try again.", 429);
  return new HuggingFaceError(`huggingface.co returned HTTP ${status}.`, 502);
}

async function hfGetJsonFull(
  pathAndQuery: string,
  options: HfRequestOptions = {},
): Promise<{ data: unknown; link: string | null }> {
  const fetchFn = options.fetchImpl ?? fetch;
  const base = (options.baseUrl ?? hfBaseUrl()).replace(/\/+$/, "");
  const token = options.token !== undefined ? options.token : getHfToken();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? HF_API_TIMEOUT_MS);

  try {
    let response: Response;
    try {
      response = await fetchFn(`${base}${pathAndQuery}`, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": HF_USER_AGENT,
          ...buildAuthHeaders(token),
        },
        signal: controller.signal,
        redirect: "follow",
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new HuggingFaceError("huggingface.co took too long to answer. Check your network connection and try again.", 504);
      }
      throw new HuggingFaceError(`Could not reach huggingface.co. Check your network connection and try again. (${messageOf(error)})`, 503);
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw mapUpstreamStatus(response.status);
    }

    const link = response.headers.get("link");
    try {
      return { data: await response.json(), link };
    } catch {
      throw new HuggingFaceError("huggingface.co sent an unexpected answer.", 502);
    }
  } finally {
    clearTimeout(timeout);
  }
}

async function hfGetJson(pathAndQuery: string, options: HfRequestOptions = {}): Promise<unknown> {
  return (await hfGetJsonFull(pathAndQuery, options)).data;
}

export type HfModelSort = "downloads" | "likes" | "trending" | "recent";

export const HF_SORT_PARAMS: Record<HfModelSort, string> = {
  downloads: "downloads",
  likes: "likes",
  trending: "trendingScore",
  recent: "lastModified",
};

export interface SearchModelsOptions extends HfRequestOptions {
  ggufOnly?: boolean;
  limit?: number;
  /** Sort order. Defaults to "downloads". */
  sort?: HfModelSort;
  /** Opaque cursor from a previous page's nextCursor. */
  cursor?: string;
  /** Allow an empty query to browse popular models. */
  browse?: boolean;
}

export interface HfSearchPage {
  models: HfSearchResult[];
  nextCursor: string | null;
}

/** Read the next-page cursor from a Hugging Face Link header. */
export function parseNextCursor(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  const match = /<([^>]+)>;\s*rel="next"/i.exec(linkHeader);
  if (!match) return null;
  try {
    const url = new URL(match[1]!, HF_DEFAULT_BASE);
    const cursor = url.searchParams.get("cursor");
    if (!cursor || cursor.length > 2000) return null;
    return cursor;
  } catch {
    return null;
  }
}

/**
 * Search or browse models on huggingface.co. One page of results plus the
 * cursor for the next page. Goes through the shared lookup gate (rate limit,
 * cache, single-flight) unless a custom fetchImpl is passed by a unit test.
 */
export async function searchModelsPage(queryInput: unknown, options: SearchModelsOptions = {}): Promise<HfSearchPage> {
  if (typeof queryInput !== "string") {
    throw new HuggingFaceError("Enter a search term, for example \"qwen gguf\".", 400);
  }
  const query = queryInput.trim();
  if (!query && options.browse !== true) {
    throw new HuggingFaceError("Enter a search term, for example \"qwen gguf\".", 400);
  }
  if (query.length > 200) throw new HuggingFaceError("Search term is too long (200 characters max).", 400);

  let limit = 20;
  if (options.limit !== undefined) {
    if (!Number.isFinite(options.limit) || options.limit < 1 || options.limit > 50) {
      throw new HuggingFaceError("limit must be a number from 1 to 50.", 400);
    }
    limit = Math.floor(options.limit);
  }

  const sort = options.sort ?? "downloads";
  if (!(sort in HF_SORT_PARAMS)) {
    throw new HuggingFaceError("sort must be downloads, likes, trending or recent.", 400);
  }

  let cursor: string | null = null;
  if (options.cursor !== undefined && options.cursor !== null && options.cursor !== "") {
    if (typeof options.cursor !== "string" || options.cursor.length > 2000 || /[\u0000-\u001f\u007f]/.test(options.cursor)) {
      throw new HuggingFaceError("Invalid cursor.", 400);
    }
    cursor = options.cursor;
  }

  const params = new URLSearchParams();
  if (query) params.set("search", query);
  params.set("limit", String(limit));
  params.set("sort", HF_SORT_PARAMS[sort]);
  params.set("direction", "-1");
  if (options.ggufOnly) params.set("filter", "gguf");
  if (cursor) params.set("cursor", cursor);

  const work = async (): Promise<HfSearchPage> => {
    const { data, link } = await hfGetJsonFull(`/api/models?${params.toString()}`, options);
    return { models: parseSearchResults(data), nextCursor: parseNextCursor(link) };
  };
  if (options.fetchImpl) return work();

  const token = options.token !== undefined ? options.token : getHfToken();
  const base = (options.baseUrl ?? hfBaseUrl()).replace(/\/+$/, "");
  const key = JSON.stringify(["hf", "search", base, tokenKeyPart(token), query, options.ggufOnly === true, limit, sort, cursor]);
  return getLookupGate("huggingface").run(key, work, SEARCH_CACHE_TTL_MS);
}

/** Search models on huggingface.co. Returns one page of results. */
export async function searchModels(queryInput: unknown, options: SearchModelsOptions = {}): Promise<HfSearchResult[]> {
  return (await searchModelsPage(queryInput, options)).models;
}

/** Model details and file list (sizes, SHA-256 for LFS files, GGUF info). */
export async function getModelInfo(repoInput: unknown, revisionInput?: unknown, options: HfRequestOptions = {}): Promise<HfModelInfo> {
  const repo = validateRepo(repoInput);
  const revision = validateRevision(revisionInput);

  const work = async (): Promise<HfModelInfo> => {
    const raw = await hfGetJson(`/api/models/${encodeRepo(repo)}?blobs=true`, options);
    const info = parseModelInfo(repo, revision, raw);

    if (info.files.length === 0 || info.files.some((file) => file.size <= 0)) {
      try {
        const tree = await hfGetJson(`/api/models/${encodeRepo(repo)}/tree/${encodePath(revision)}?recursive=true`, options);
        mergeTreeIntoInfo(info, tree);
      } catch (error) {
        if (info.files.length === 0) throw error;
      }
    }
    return info;
  };
  if (options.fetchImpl) return work();

  const token = options.token !== undefined ? options.token : getHfToken();
  const base = (options.baseUrl ?? hfBaseUrl()).replace(/\/+$/, "");
  const key = JSON.stringify(["hf", "model", base, tokenKeyPart(token), repo, revision]);
  return getLookupGate("huggingface").run(key, work, MODEL_CACHE_TTL_MS, { bypassCache: options.bypassCache === true });
}
