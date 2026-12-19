import { getConfig, type AppConfig } from "../core/config.ts";
import { isInDocker } from "../core/mounts.ts";
import { ollamaBaseUrl, unreachableHint } from "../providers/ollama.ts";
import { isChatProvider, type ChatProvider, type ChatSettings } from "./store.ts";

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

// ---------------------------------------------------------------------------
// Chat streaming (with optional model settings and workspace tools)
// ---------------------------------------------------------------------------

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface ChatToolCall {
  id: string;
  name: string;
  /** JSON string with the tool arguments. */
  arguments: string;
}

export interface ChatToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export type BackendTurn =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ChatToolCall[] }
  | { role: "tool"; content: string; toolCallId: string; toolName: string };

export type ChatRoundEvent =
  | { type: "delta"; content: string }
  | { type: "tool_calls"; calls: ChatToolCall[] }
  | { type: "done"; finishReason: string | null };

export interface OpenChatStreamOptions {
  config?: AppConfig;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface ChatRoundOptions extends OpenChatStreamOptions {
  settings?: Partial<ChatSettings>;
  tools?: ChatToolSpec[];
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

/** Read Server-Sent Events and yield each complete `data:` payload. */
async function* readSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let dataLines: string[] = [];
  for await (const line of readLines(body)) {
    if (line === "") {
      if (dataLines.length) {
        yield dataLines.join("\n");
        dataLines = [];
      }
      continue;
    }
    if (line.startsWith(":")) continue;
    if (line.startsWith("data:")) {
      let value = line.slice(5);
      if (value.startsWith(" ")) value = value.slice(1);
      dataLines.push(value);
    }
  }
  if (dataLines.length) yield dataLines.join("\n");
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

function parseArgumentsObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    const record = asRecord(parsed);
    if (record) return record;
  } catch {
    // fall through
  }
  return {};
}

function ollamaMessages(turns: BackendTurn[]): Array<Record<string, unknown>> {
  return turns.map((turn) => {
    if (turn.role === "tool") return { role: "tool", content: turn.content, tool_name: turn.toolName };
    if (turn.role === "assistant") {
      const message: Record<string, unknown> = { role: "assistant", content: turn.content };
      if (turn.toolCalls && turn.toolCalls.length > 0) {
        message.tool_calls = turn.toolCalls.map((call) => ({
          function: { name: call.name, arguments: parseArgumentsObject(call.arguments) },
        }));
      }
      return message;
    }
    return { role: turn.role, content: turn.content };
  });
}

function openAiMessages(turns: BackendTurn[]): Array<Record<string, unknown>> {
  return turns.map((turn) => {
    if (turn.role === "tool") return { role: "tool", tool_call_id: turn.toolCallId, content: turn.content };
    if (turn.role === "assistant") {
      if (turn.toolCalls && turn.toolCalls.length > 0) {
        return {
          role: "assistant",
          content: turn.content || null,
          tool_calls: turn.toolCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: call.arguments || "{}" },
          })),
        };
      }
      return { role: "assistant", content: turn.content };
    }
    return { role: turn.role, content: turn.content };
  });
}

function toolDefinitions(tools: ChatToolSpec[] | undefined): Array<Record<string, unknown>> | null {
  if (!tools || tools.length === 0) return null;
  return tools.map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
}

/** Ollama generation options from chat settings. */
export function ollamaOptionsFromSettings(settings: Partial<ChatSettings> | undefined): Record<string, number> {
  const options: Record<string, number> = {};
  if (!settings) return options;
  if (typeof settings.temperature === "number") options.temperature = settings.temperature;
  if (typeof settings.topP === "number") options.top_p = settings.topP;
  if (typeof settings.topK === "number" && settings.topK > 0) options.top_k = settings.topK;
  if (typeof settings.maxTokens === "number" && settings.maxTokens > 0) options.num_predict = settings.maxTokens;
  if (typeof settings.contextSize === "number" && settings.contextSize > 0) options.num_ctx = settings.contextSize;
  if (typeof settings.seed === "number") options.seed = settings.seed;
  return options;
}

/** Standard OpenAI request fields from chat settings. Context size is not an OpenAI field. */
export function openAiParamsFromSettings(settings: Partial<ChatSettings> | undefined): Record<string, number> {
  const params: Record<string, number> = {};
  if (!settings) return params;
  if (typeof settings.temperature === "number") params.temperature = settings.temperature;
  if (typeof settings.topP === "number") params.top_p = settings.topP;
  if (typeof settings.maxTokens === "number" && settings.maxTokens > 0) params.max_tokens = settings.maxTokens;
  if (typeof settings.seed === "number") params.seed = settings.seed;
  return params;
}

/**
 * Open one streaming chat round. Text deltas and tool calls are yielded as
 * events, then a final `done` event with the finish reason. Connection and
 * HTTP errors throw ChatBackendError before any event is yielded.
 */
export async function streamChatRound(
  providerInput: unknown,
  modelInput: unknown,
  turns: BackendTurn[],
  options: ChatRoundOptions = {},
): Promise<AsyncIterable<ChatRoundEvent>> {
  if (!isChatProvider(providerInput)) throw new ChatBackendError('provider must be "ollama" or "llamacpp".', 400);
  const provider = providerInput;
  if (typeof modelInput !== "string" || !modelInput.trim()) throw new ChatBackendError("Pick a model first.", 400);
  const model = modelInput.trim();
  const config = options.config ?? getConfig();
  const fetchFn = options.fetchImpl ?? fetch;
  const toolDefs = toolDefinitions(options.tools);

  if (provider === "ollama") {
    const base = ollamaBaseUrl(config);
    const body: Record<string, unknown> = {
      model,
      messages: ollamaMessages(turns),
      stream: true,
    };
    const generationOptions = ollamaOptionsFromSettings(options.settings);
    if (Object.keys(generationOptions).length > 0) body.options = generationOptions;
    if (toolDefs) body.tools = toolDefs;

    const response = await connect(
      `${base}/api/chat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
        body: JSON.stringify(body),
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
    const stream = response.body;
    if (!stream) {
      releaseResponseSignal(response);
      throw new ChatBackendError("Ollama sent an empty response.", 502);
    }
    return (async function* () {
      let finishReason: string | null = null;
      let callCounter = 0;
      try {
        for await (const line of readLines(stream)) {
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
          if (message) {
            const content = typeof message.content === "string" ? message.content : "";
            if (content) yield { type: "delta", content };
            if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
              const calls: ChatToolCall[] = [];
              for (const rawCall of message.tool_calls) {
                const callRecord = asRecord(rawCall);
                const fn = callRecord ? asRecord(callRecord.function) : null;
                const name = fn && typeof fn.name === "string" ? fn.name : "";
                if (!name) continue;
                let args = "{}";
                if (fn && typeof fn.arguments === "string") args = fn.arguments;
                else if (fn && fn.arguments && typeof fn.arguments === "object") args = JSON.stringify(fn.arguments);
                const id =
                  callRecord && typeof callRecord.id === "string" && callRecord.id ? callRecord.id : `call_${callCounter++}`;
                calls.push({ id, name, arguments: args });
              }
              if (calls.length > 0) yield { type: "tool_calls", calls };
            }
          }
          if (parsed.done === true) {
            if (typeof parsed.done_reason === "string" && parsed.done_reason) finishReason = parsed.done_reason;
            break;
          }
        }
        yield { type: "done", finishReason };
      } finally {
        releaseResponseSignal(response);
      }
    })();
  }

  const base = resolveLlamacppUrl(config);
  const body: Record<string, unknown> = {
    model,
    messages: openAiMessages(turns),
    stream: true,
    ...openAiParamsFromSettings(options.settings),
  };
  if (toolDefs) body.tools = toolDefs;

  const response = await connect(
    openAiEndpoint(base, "chat/completions"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(body),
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
  const stream = response.body;
  if (!stream) {
    releaseResponseSignal(response);
    throw new ChatBackendError(`The chat server at ${base} sent an empty response.`, 502);
  }
  return (async function* () {
    let finishReason: string | null = null;
    const pendingCalls = new Map<number, ChatToolCall>();
    let nextIndex = 0;

    const addCall = (rawCall: unknown, fallbackIndex: number): void => {
      const callRecord = asRecord(rawCall);
      if (!callRecord) return;
      const fn = asRecord(callRecord.function);
      let index = fallbackIndex;
      if (typeof callRecord.index === "number" && Number.isInteger(callRecord.index) && callRecord.index >= 0) index = callRecord.index;
      nextIndex = Math.max(nextIndex, index + 1);
      const existing = pendingCalls.get(index) ?? { id: `call_${index}`, name: "", arguments: "" };
      if (typeof callRecord.id === "string" && callRecord.id) existing.id = callRecord.id;
      if (fn && typeof fn.name === "string" && fn.name) existing.name += fn.name;
      if (fn && typeof fn.arguments === "string") existing.arguments += fn.arguments;
      pendingCalls.set(index, existing);
    };

    try {
      for await (const payload of readSseData(stream)) {
        const trimmed = payload.trim();
        if (!trimmed) continue;
        if (trimmed === "[DONE]") break;
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = asRecord(JSON.parse(trimmed));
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
        if (!choice) continue;
        if (typeof choice.finish_reason === "string" && choice.finish_reason) finishReason = choice.finish_reason;

        const delta = asRecord(choice.delta);
        const content = typeof delta?.content === "string" ? delta.content : "";
        if (content) yield { type: "delta", content };
        if (delta && Array.isArray(delta.tool_calls)) {
          for (const rawCall of delta.tool_calls) addCall(rawCall, nextIndex);
        }
        // Some servers send a complete message with tool calls instead of deltas.
        const message = asRecord(choice.message);
        if (message) {
          const messageContent = typeof message.content === "string" ? message.content : "";
          if (messageContent) yield { type: "delta", content: messageContent };
          if (Array.isArray(message.tool_calls)) {
            for (const rawCall of message.tool_calls) addCall(rawCall, nextIndex);
          }
        }
      }

      const calls = [...pendingCalls.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, call]) => call)
        .filter((call) => call.name.length > 0);
      if (calls.length > 0) yield { type: "tool_calls", calls };
      yield { type: "done", finishReason };
    } finally {
      releaseResponseSignal(response);
    }
  })();
}

/**
 * Compatibility wrapper: open a streaming chat reply and yield only text
 * deltas. Tool calls are ignored. The HTTP errors are thrown before iteration.
 */
export async function openChatStream(
  providerInput: unknown,
  modelInput: unknown,
  messages: ChatTurn[],
  options: OpenChatStreamOptions = {},
): Promise<AsyncIterable<string>> {
  const turns: BackendTurn[] = messages.map((message) => ({ role: message.role, content: message.content }));
  const events = await streamChatRound(providerInput, modelInput, turns, options);
  return (async function* () {
    for await (const event of events) {
      if (event.type === "delta") yield event.content;
    }
  })();
}
