import { getConfig, type AppConfig } from "../core/config.ts";
import { isInDocker } from "../core/mounts.ts";
import { ollamaBaseUrl, unreachableHint } from "../providers/ollama.ts";
import { isChatProvider, type ChatProvider } from "./store.ts";

/**
 * Chat backends: Ollama (native /api/chat) and any OpenAI-compatible local
 * server such as llama.cpp's llama-server, LM Studio, Jan or vLLM.
 */

export const DEFAULT_LLAMACPP_LOCAL = "http://127.0.0.1:8081";
export const DEFAULT_LLAMACPP_DOCKER = "http://host.docker.internal:8081";
const CONNECT_TIMEOUT_MS = 2500;

export class ChatBackendError extends Error {
  readonly status: number;

  constructor(message: string, status = 502) {
    super(message);
    this.name = "ChatBackendError";
    this.status = status;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

// Ollama lists embedding-only models next to chat models. Names are the best
// signal /api/tags gives us, so leave out well-known embedding model names.
const EMBEDDING_MODEL_PATTERN = /embed|(?:^|[\/:_-])(?:bge|gte|minilm)(?:[\/:_-]|$)/i;

/** True for Ollama models that only make embeddings and cannot chat. */
export function isEmbeddingModel(name: string): boolean {
  return EMBEDDING_MODEL_PATTERN.test(name);
}

/** Accept only http(s) URLs without credentials, query or hash. Returns the URL without trailing slash. */
export function normalizeOpenAiUrl(raw: unknown): string | null {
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

/** Build an OpenAI-compatible endpoint URL. Adds /v1 when the base URL does not end with it. */
export function openAiEndpoint(baseUrl: string, leaf: "models" | "chat/completions"): string {
  const base = baseUrl.replace(/\/+$/, "");
  const prefix = /\/v1$/i.test(base) ? base : `${base}/v1`;
  return `${prefix}/${leaf}`;
}

/** Where llama.cpp server / LM Studio / Jan is expected: env, then config, then default. */
export function resolveLlamacppUrl(config: AppConfig = getConfig()): string {
  const fromEnv = normalizeOpenAiUrl(process.env.HYDRA_LLAMACPP_URL);
  if (fromEnv) return fromEnv;
  const options = asRecord(config.providerOptions?.llamacpp);
  const fromConfig = normalizeOpenAiUrl(options?.url);
  if (fromConfig) return fromConfig;
  return isInDocker() ? DEFAULT_LLAMACPP_DOCKER : DEFAULT_LLAMACPP_LOCAL;
}

export function llamacppUrlSource(config: AppConfig = getConfig()): "env" | "config" | "default" {
  if (normalizeOpenAiUrl(process.env.HYDRA_LLAMACPP_URL)) return "env";
  const options = asRecord(config.providerOptions?.llamacpp);
  if (normalizeOpenAiUrl(options?.url)) return "config";
  return "default";
}

export interface ChatModelOption {
  id: string;
  label: string;
  sizeBytes: number | null;
  meta: string | null;
}

export interface ChatBackendInfo {
  id: ChatProvider;
  label: string;
  url: string;
  reachable: boolean;
  error: string | null;
  models: ChatModelOption[];
}

function timeoutSignal(ms: number): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

async function listOllamaBackend(config: AppConfig, fetchImpl: typeof fetch, timeoutMs: number): Promise<ChatBackendInfo> {
  const url = ollamaBaseUrl(config);
  const backend: ChatBackendInfo = { id: "ollama", label: "Ollama", url, reachable: false, error: null, models: [] };
  const { signal, clear } = timeoutSignal(timeoutMs);
  try {
    const response = await fetchImpl(`${url}/api/tags`, { headers: { Accept: "application/json" }, signal });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      backend.error = `Ollama at ${url} answered HTTP ${response.status}.`;
      return backend;
    }
    const raw = asRecord(await response.json().catch(() => null));
    const list = raw && Array.isArray(raw.models) ? raw.models : [];
    const models: ChatModelOption[] = [];
    for (const item of list) {
      const entry = asRecord(item);
      if (!entry) continue;
      const name = typeof entry.name === "string" ? entry.name : typeof entry.model === "string" ? entry.model : "";
      if (!name.trim() || isEmbeddingModel(name)) continue;
      const details = asRecord(entry.details);
      const parts: string[] = [];
      if (details && typeof details.parameter_size === "string" && details.parameter_size) parts.push(details.parameter_size);
      if (details && typeof details.quantization_level === "string" && details.quantization_level) parts.push(details.quantization_level);
      models.push({
        id: name,
        label: name,
        sizeBytes: typeof entry.size === "number" && entry.size > 0 ? Math.floor(entry.size) : null,
        meta: parts.length ? parts.join(" · ") : null,
      });
    }
    models.sort((a, b) => a.id.localeCompare(b.id));
    backend.reachable = true;
    backend.models = models;
    return backend;
  } catch (error) {
    backend.error = `Could not reach Ollama at ${url}. ${unreachableHint()}`;
    void error;
    return backend;
  } finally {
    clear();
  }
}

async function listLlamacppBackend(config: AppConfig, fetchImpl: typeof fetch, timeoutMs: number): Promise<ChatBackendInfo> {
  const url = resolveLlamacppUrl(config);
  const backend: ChatBackendInfo = {
    id: "llamacpp",
    label: "llama.cpp server (also LM Studio, Jan, vLLM)",
    url,
    reachable: false,
    error: null,
    models: [],
  };
  const { signal, clear } = timeoutSignal(timeoutMs);
  try {
    const response = await fetchImpl(openAiEndpoint(url, "models"), { headers: { Accept: "application/json" }, signal });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      backend.error = `No OpenAI-compatible server at ${url} (HTTP ${response.status}). Start llama-server, LM Studio's server, or Jan's local API server and set its URL in Chat settings.`;
      return backend;
    }
    const raw = asRecord(await response.json().catch(() => null));
    const list = raw && Array.isArray(raw.data) ? raw.data : [];
    const models: ChatModelOption[] = [];
    for (const item of list) {
      const entry = asRecord(item);
      const id = entry && typeof entry.id === "string" ? entry.id.trim() : "";
      if (!id) continue;
      models.push({ id, label: id, sizeBytes: null, meta: null });
    }
    models.sort((a, b) => a.id.localeCompare(b.id));
    backend.reachable = true;
    backend.models = models;
    return backend;
  } catch {
    backend.error = `Could not reach a chat server at ${url}. Start llama-server (for example: llama-server -m model.gguf --port 8081), or set the server URL in Chat settings.`;
    return backend;
  } finally {
    clear();
  }
}

/** List models from both local chat backends. Network failures are reported per backend, never thrown. */
export async function listChatBackends(
  config: AppConfig = getConfig(),
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<{ backends: ChatBackendInfo[]; llamacppUrl: string; llamacppUrlSource: "env" | "config" | "default"; ollamaUrl: string }> {
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? CONNECT_TIMEOUT_MS;
  const [ollama, llamacpp] = await Promise.all([
    listOllamaBackend(config, fetchFn, timeoutMs),
    listLlamacppBackend(config, fetchFn, timeoutMs),
  ]);
  return {
    backends: [ollama, llamacpp],
    llamacppUrl: resolveLlamacppUrl(config),
    llamacppUrlSource: llamacppUrlSource(config),
    ollamaUrl: ollamaBaseUrl(config),
  };
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface OpenChatStreamOptions {
  config?: AppConfig;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}

async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        yield line;
        newline = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) yield buffer.replace(/\r$/, "");
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

async function upstreamErrorDetail(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  const trimmed = text.trim();
  if (!trimmed) return "";
  try {
    const parsed = asRecord(JSON.parse(trimmed));
    const error = parsed?.error;
    if (typeof error === "string" && error.trim()) return error.trim().slice(0, 300);
    const nested = asRecord(error);
    if (nested && typeof nested.message === "string" && nested.message.trim()) return nested.message.trim().slice(0, 300);
    if (typeof parsed?.message === "string" && parsed.message.trim()) return parsed.message.trim().slice(0, 300);
  } catch {
    // not JSON
  }
  return trimmed.replace(/\s+/g, " ").slice(0, 300);
}

async function connect(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  options: OpenChatStreamOptions,
  unreachableMessage: string,
): Promise<Response> {
  const controller = new AbortController();
  const outer = options.signal;
  const onOuterAbort = () => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", onOuterAbort, { once: true });
  }
  // Local models can take a while to load on the first message. Only the wait
  // for response headers is limited; streaming may run for as long as needed.
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? 90_000);
  let response: Response;
  try {
    response = await fetchImpl(url, { ...init, signal: controller.signal });
  } catch {
    clearTimeout(timer);
    outer?.removeEventListener("abort", onOuterAbort);
    if (outer?.aborted) throw new ChatBackendError("Request stopped.", 499);
    if (timedOut) {
      throw new ChatBackendError(`The chat server did not answer in time. It may still be loading the model. Try again in a moment. (${url})`, 504);
    }
    throw new ChatBackendError(unreachableMessage, 503);
  }
  clearTimeout(timer);
  // Keep the caller's signal tied to the fetch so Stop also aborts the stream body.
  if (outer) {
    if (outer.aborted) controller.abort();
  }
  responseSignalKeepAlive.set(response, { controller, outer, onOuterAbort });
  return response;
}

// Keep the abort controller reachable for the response body stream while a reply is streaming.
const responseSignalKeepAlive = new WeakMap<Response, { controller: AbortController; outer?: AbortSignal; onOuterAbort: () => void }>();

function releaseResponseSignal(response: Response): void {
  const entry = responseSignalKeepAlive.get(response);
  if (!entry) return;
  entry.outer?.removeEventListener("abort", entry.onOuterAbort);
  responseSignalKeepAlive.delete(response);
}

/**
 * Open a streaming chat reply. Connection and HTTP errors throw ChatBackendError
 * before any text is yielded. The returned async iterable yields text deltas.
 */
export async function openChatStream(
  providerInput: unknown,
  modelInput: unknown,
  messages: ChatTurn[],
  options: OpenChatStreamOptions = {},
): Promise<AsyncIterable<string>> {
  if (!isChatProvider(providerInput)) throw new ChatBackendError('provider must be "ollama" or "llamacpp".', 400);
  const provider = providerInput;
  if (typeof modelInput !== "string" || !modelInput.trim()) throw new ChatBackendError("Pick a model first.", 400);
  const model = modelInput.trim();
  const config = options.config ?? getConfig();
  const fetchFn = options.fetchImpl ?? fetch;

  if (provider === "ollama") {
    const base = ollamaBaseUrl(config);
    const response = await connect(
      `${base}/api/chat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
        body: JSON.stringify({ model, messages, stream: true }),
      },
      fetchFn,
      options,
      `Could not reach Ollama at ${base}. Start Ollama or check HYDRA_OLLAMA_URL.`,
    );
    if (!response.ok) {
      const detail = await upstreamErrorDetail(response);
      releaseResponseSignal(response);
      if (response.status === 404) {
        throw new ChatBackendError(`Model "${model}" was not found in Ollama. Pull it in Downloads first, or pick another model.`, 404);
      }
      if (response.status === 401 || response.status === 403) {
        throw new ChatBackendError(`Ollama refused the request (HTTP ${response.status}).${detail ? ` ${detail}` : ""}`, response.status);
      }
      throw new ChatBackendError(`Ollama answered HTTP ${response.status}.${detail ? ` ${detail}` : ""}`, 502);
    }
    const body = response.body;
    if (!body) {
      releaseResponseSignal(response);
      throw new ChatBackendError("Ollama sent an empty response.", 502);
    }
    return (async function* () {
      try {
        for await (const line of readLines(body)) {
          const text = line.trim();
          if (!text) continue;
          let parsed: Record<string, unknown> | null = null;
          try {
            parsed = asRecord(JSON.parse(text));
          } catch {
            continue;
          }
          if (!parsed) continue;
          if (typeof parsed.error === "string" && parsed.error.trim()) {
            throw new ChatBackendError(`Ollama error: ${parsed.error.trim()}`, 502);
          }
          const message = asRecord(parsed.message);
          const content = message && typeof message.content === "string" ? message.content : "";
          if (content) yield content;
          if (parsed.done === true) break;
        }
      } finally {
        releaseResponseSignal(response);
      }
    })();
  }

  const base = resolveLlamacppUrl(config);
  const response = await connect(
    openAiEndpoint(base, "chat/completions"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({ model, messages, stream: true }),
    },
    fetchFn,
    options,
    `Could not reach the chat server at ${base}. Start llama-server (for example: llama-server -m model.gguf --port 8081), or set the server URL in Chat settings.`,
  );
  if (!response.ok) {
    const detail = await upstreamErrorDetail(response);
    releaseResponseSignal(response);
    if (response.status === 404) {
      throw new ChatBackendError(`Model "${model}" was not found at ${base}. Check the model name, or start llama-server with this model loaded.`, 404);
    }
    throw new ChatBackendError(`The chat server at ${base} answered HTTP ${response.status}.${detail ? ` ${detail}` : ""}`, 502);
  }
  const body = response.body;
  if (!body) {
    releaseResponseSignal(response);
    throw new ChatBackendError(`The chat server at ${base} sent an empty response.`, 502);
  }
  return (async function* () {
    try {
      for await (const line of readLines(body)) {
        const text = line.trim();
        if (!text || !text.startsWith("data:")) continue;
        const payload = text.slice(5).trim();
        if (!payload) continue;
        if (payload === "[DONE]") break;
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = asRecord(JSON.parse(payload));
        } catch {
          continue;
        }
        if (!parsed) continue;
        if (parsed.error !== undefined && parsed.error !== null) {
          const error = typeof parsed.error === "string" ? parsed.error : (asRecord(parsed.error)?.message as string | undefined) ?? "unknown error";
          throw new ChatBackendError(`The chat server reported an error: ${error}`, 502);
        }
        const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
        const choice = asRecord(choices[0]);
        const delta = choice ? asRecord(choice.delta) : null;
        const message = choice ? asRecord(choice.message) : null;
        const content = typeof delta?.content === "string" ? delta.content : typeof message?.content === "string" ? message.content : "";
        if (content) yield content;
      }
    } finally {
      releaseResponseSignal(response);
    }
  })();
}
