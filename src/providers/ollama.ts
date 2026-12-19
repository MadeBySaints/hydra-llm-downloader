import { getConfig, type AppConfig } from "../core/config.ts";
import { isInDocker } from "../core/mounts.ts";

export const OLLAMA_LOCAL_URL = "http://127.0.0.1:11434";
export const OLLAMA_DOCKER_URL = "http://ollama:11434";

const STATUS_TIMEOUT_MS = 2500;
const REQUEST_TIMEOUT_MS = 8000;
const MAX_MODEL_NAME_LENGTH = 120;

/**
 * Error raised by Ollama helpers. `status` is the HTTP status our own API
 * should answer with (400 bad input, 404 model not found, 502 upstream
 * problem, 503 unreachable, 504 timeout).
 */
export class OllamaError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "OllamaError";
    this.status = status;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

// ---------------------------------------------------------------------------
// URL and input validation
// ---------------------------------------------------------------------------

/**
 * Accept only http(s) URLs without credentials, query or hash. Returns the
 * normalized base URL (no trailing slash) or null when the value is invalid.
 */
export function normalizeOllamaUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text || text.length > 500 || /\s/.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.search || url.hash) return null;
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${url.host}${path}`;
}

/** Ollama address: HYDRA_OLLAMA_URL env, then config.providerOptions.ollama.url, then the default. */
export function ollamaBaseUrl(config: AppConfig = getConfig()): string {
  const fromEnv = normalizeOllamaUrl(process.env.HYDRA_OLLAMA_URL);
  if (fromEnv) return fromEnv;
  const options = asRecord(config.providerOptions?.ollama);
  const fromConfig = normalizeOllamaUrl(options?.url);
  if (fromConfig) return fromConfig;
  return isInDocker() ? OLLAMA_DOCKER_URL : OLLAMA_LOCAL_URL;
}

export function unreachableHint(): string {
  if (isInDocker()) {
    return "Start the bundled Ollama service with `docker compose --profile ollama up -d --build`, or set HYDRA_OLLAMA_URL=http://host.docker.internal:11434 to use an Ollama on your host (start it with OLLAMA_HOST=0.0.0.0:11434).";
  }
  return "Start Ollama (ollama serve) or set HYDRA_OLLAMA_URL to a reachable Ollama address.";
}

const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*(?::[A-Za-z0-9._-]+)?$/;

/** Validate an Ollama model reference like "qwen3:8b" or "library/qwen3:latest". */
export function validateModelName(input: unknown): string {
  if (typeof input !== "string") throw new OllamaError('Model name must be a string like "qwen3:8b".', 400);
  const name = input.trim();
  if (!name) throw new OllamaError('Model name is required, for example "qwen3:8b".', 400);
  if (name.length > MAX_MODEL_NAME_LENGTH) {
    throw new OllamaError(`Model name is too long (${MAX_MODEL_NAME_LENGTH} characters at most).`, 400);
  }
  if (
    !MODEL_PATTERN.test(name) ||
    name.endsWith("/") ||
    name.includes("//") ||
    name.includes("..") ||
    name.includes("\\") ||
    name.includes("://")
  ) {
    throw new OllamaError(
      `Invalid model name "${truncate(name, 80)}". Use the form "name:tag", "namespace/name:tag" or "namespace/name".`,
      400,
    );
  }
  return name;
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

async function readErrorDetail(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text) return "";
    try {
      const parsed: unknown = JSON.parse(text);
      const record = asRecord(parsed);
      if (record && typeof record.error === "string") return truncate(record.error, 240);
    } catch {
      // not JSON
    }
    return truncate(text, 240);
  } catch {
    return "";
  }
}

async function jsonRequest(
  path: string,
  init: RequestInit,
  options: { timeoutMs?: number; config?: AppConfig } = {},
): Promise<{ base: string; response: Response }> {
  const config = options.config ?? getConfig();
  const base = ollamaBaseUrl(config);
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch(`${base}${path}`, { ...init, signal: timeoutSignal });
    return { base, response };
  } catch (error) {
    if (timeoutSignal.aborted) {
      throw new OllamaError(`Ollama at ${base} did not answer in time. ${unreachableHint()}`, 504);
    }
    throw new OllamaError(`Could not reach Ollama at ${base}. ${unreachableHint()}`, 503);
  }
}

function upstreamError(action: string, status: number, base: string, detail = ""): OllamaError {
  const suffix = detail ? `: ${detail}` : ".";
  return new OllamaError(`Ollama at ${base} could not ${action} (HTTP ${status})${suffix}`, 502);
}

// ---------------------------------------------------------------------------
// Status, list, delete
// ---------------------------------------------------------------------------

export interface OllamaStatus {
  reachable: boolean;
  url: string;
  version: string | null;
  inDocker: boolean;
  hint: string | null;
}

/** Check whether an Ollama server answers. Never throws for network problems. */
export async function getOllamaStatus(options: { config?: AppConfig; timeoutMs?: number } = {}): Promise<OllamaStatus> {
  const config = options.config ?? getConfig();
  const base = ollamaBaseUrl(config);
  const inDocker = isInDocker();
  try {
    const { response } = await jsonRequest(
      "/api/version",
      { method: "GET", headers: { Accept: "application/json" } },
      { timeoutMs: options.timeoutMs ?? STATUS_TIMEOUT_MS, config },
    );
    if (!response.ok) {
      return {
        reachable: false,
        url: base,
        version: null,
        inDocker,
        hint: `Ollama at ${base} answered with HTTP ${response.status}.`,
      };
    }
    const data = asRecord(await response.json().catch(() => null));
    const version = data && typeof data.version === "string" ? data.version : null;
    return { reachable: true, url: base, version, inDocker, hint: null };
  } catch (error) {
    const hint = error instanceof OllamaError ? error.message : `Could not reach Ollama at ${base}. ${unreachableHint()}`;
    return { reachable: false, url: base, version: null, inDocker, hint };
  }
}

export interface OllamaModelDetails {
  family: string | null;
  parameterSize: string | null;
  quantizationLevel: string | null;
}

export interface OllamaModel {
  name: string;
  sizeBytes: number;
  modifiedAt: string | null;
  digest: string | null;
  details: OllamaModelDetails;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function parseTagsResponse(raw: unknown): OllamaModel[] {
  const record = asRecord(raw);
  const list = record && Array.isArray(record.models) ? record.models : [];
  const models: OllamaModel[] = [];
  for (const item of list) {
    const entry = asRecord(item);
    if (!entry) continue;
    const name = stringOrNull(entry.name) ?? stringOrNull(entry.model);
    if (!name) continue;
    const detailsRaw = asRecord(entry.details);
    models.push({
      name,
      sizeBytes: typeof entry.size === "number" && Number.isFinite(entry.size) && entry.size > 0 ? Math.floor(entry.size) : 0,
      modifiedAt: stringOrNull(entry.modified_at),
      digest: stringOrNull(entry.digest),
      details: {
        family: stringOrNull(detailsRaw?.family),
        parameterSize: stringOrNull(detailsRaw?.parameter_size),
        quantizationLevel: stringOrNull(detailsRaw?.quantization_level),
      },
    });
  }
  models.sort((a, b) => a.name.localeCompare(b.name));
  return models;
}

export async function listOllamaModels(options: { config?: AppConfig } = {}): Promise<OllamaModel[]> {
  const config = options.config ?? getConfig();
  const { base, response } = await jsonRequest("/api/tags", { method: "GET", headers: { Accept: "application/json" } }, { config });
  if (!response.ok) {
    const detail = await readErrorDetail(response);
    throw upstreamError("list models", response.status, base, detail);
  }
  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    throw new OllamaError(`Ollama at ${base} sent an unexpected response to the model list.`, 502);
  }
  return parseTagsResponse(raw);
}

export async function deleteOllamaModel(nameInput: unknown, options: { config?: AppConfig } = {}): Promise<{ ok: true; name: string }> {
  const name = validateModelName(nameInput);
  const config = options.config ?? getConfig();
  const { base, response } = await jsonRequest(
    "/api/delete",
    {
      method: "DELETE",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ name, model: name }),
    },
    { config },
  );
  if (response.ok) return { ok: true, name };
  const detail = await readErrorDetail(response);
  if (response.status === 404) {
    throw new OllamaError(`Model "${name}" was not found in Ollama.`, 404);
  }
  throw upstreamError(`delete "${name}"`, response.status, base, detail);
}

// ---------------------------------------------------------------------------
// Pull
// ---------------------------------------------------------------------------

export interface OllamaPullEvent {
  status: string;
  digest?: string;
  total?: number;
  completed?: number;
}

/** Parse one NDJSON line from /api/pull. Null for blank or malformed lines. */
export function parsePullLine(line: string): (OllamaPullEvent & { error?: string }) | null {
  const text = line.trim();
  if (!text) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const record = asRecord(raw);
  if (!record) return null;
  if (typeof record.error === "string" && record.error.trim()) {
    return { status: "", error: truncate(record.error, 300) };
  }
  const status = typeof record.status === "string" ? record.status : "";
  const event: OllamaPullEvent & { error?: string } = { status };
  if (typeof record.digest === "string" && record.digest) event.digest = record.digest;
  if (typeof record.total === "number" && Number.isFinite(record.total) && record.total >= 0) event.total = record.total;
  if (typeof record.completed === "number" && Number.isFinite(record.completed) && record.completed >= 0) {
    event.completed = record.completed;
  }
  return event;
}

function pullErrorMessage(name: string, detail: string): string {
  if (/not found|does not exist|no such|file does not exist/i.test(detail)) {
    return `Model "${name}" was not found in the Ollama registry: ${detail}`;
  }
  return `Ollama could not pull "${name}": ${detail}`;
}

export interface PullOptions {
  onEvent?: (event: OllamaPullEvent) => void;
  signal?: AbortSignal;
  config?: AppConfig;
}

/**
 * Pull a model through the Ollama API and stream progress events. The connect
 * phase has a timeout, but the download itself may run for as long as needed;
 * abort it with options.signal.
 */
export async function pullOllamaModel(nameInput: unknown, options: PullOptions = {}): Promise<void> {
  const name = validateModelName(nameInput);
  const config = options.config ?? getConfig();
  const base = ollamaBaseUrl(config);

  const connectController = new AbortController();
  const connectTimer = setTimeout(() => connectController.abort(), REQUEST_TIMEOUT_MS);
  (connectTimer as { unref?: () => void }).unref?.();
  const signal = options.signal ? AbortSignal.any([options.signal, connectController.signal]) : connectController.signal;

  let response: Response;
  try {
    response = await fetch(`${base}/api/pull`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
      body: JSON.stringify({ model: name, stream: true }),
      signal,
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    if (connectController.signal.aborted) {
      throw new OllamaError(`Ollama at ${base} did not answer in time. ${unreachableHint()}`, 504);
    }
    throw new OllamaError(`Could not reach Ollama at ${base}. ${unreachableHint()}`, 503);
  } finally {
    clearTimeout(connectTimer);
  }

  if (!response.ok) {
    const detail = await readErrorDetail(response);
    if (response.status === 404) {
      throw new OllamaError(`Model "${name}" was not found in the Ollama registry${detail ? `: ${detail}` : "."}`, 404);
    }
    throw upstreamError(`pull "${name}"`, response.status, base, detail);
  }
  if (!response.body) {
    throw new OllamaError(`Ollama at ${base} sent an empty response to the pull request.`, 502);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;

  const handleLine = (line: string): void => {
    const event = parsePullLine(line);
    if (!event) return;
    if (event.error) {
      const status = /not found|does not exist|no such/i.test(event.error) ? 404 : 502;
      throw new OllamaError(pullErrorMessage(name, event.error), status);
    }
    if (event.status === "success") finished = true;
    options.onEvent?.(event);
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        handleLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) handleLine(buffer);
  } catch (error) {
    if (options.signal?.aborted) throw error;
    if (error instanceof OllamaError) throw error;
    throw new OllamaError(`The connection to Ollama was lost during the pull: ${messageOf(error)}`, 502);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }

  if (options.signal?.aborted) {
    throw new OllamaError("Pull stopped.", 499);
  }
  if (!finished) {
    throw new OllamaError("Ollama closed the pull stream before the model was ready.", 502);
  }
}
