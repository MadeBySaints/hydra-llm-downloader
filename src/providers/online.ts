import { getConfig, type AppConfig } from "../core/config.ts";
import { isInDocker } from "../core/mounts.ts";
import { ollamaBaseUrl } from "./ollama.ts";

/**
 * Online and local chat providers: OpenRouter, FreeLLMAPI, Anthropic (Claude)
 * and OpenAI (Codex / GPT). API keys live in config.providerOptions and are
 * never returned in clear text. Local API detection is read-only and short.
 */

export const ONLINE_PROVIDER_IDS = ["openrouter", "freellmapi", "anthropic", "openai"] as const;
export type OnlineProviderId = (typeof ONLINE_PROVIDER_IDS)[number];

export const ONLINE_PROVIDER_LABELS: Record<OnlineProviderId, string> = {
  openrouter: "OpenRouter",
  freellmapi: "FreeLLMAPI",
  anthropic: "Claude (Anthropic)",
  openai: "OpenAI (Codex / GPT)",
};

export const ONLINE_FEATURES = ["tools", "vision", "reasoning", "code", "embeddings", "audio"] as const;
export type OnlineFeature = (typeof ONLINE_FEATURES)[number];

export interface OnlineModel {
  id: string;
  name: string;
  contextLength: number | null;
  free: boolean;
  features: OnlineFeature[];
  pageUrl: string | null;
}

export type OnlineProviderState = "connected" | "key-needed" | "unreachable" | "error";

export interface OnlineProviderStatus {
  state: OnlineProviderState;
  message: string;
  modelCount: number;
}

export interface OnlineProviderSnapshot {
  id: OnlineProviderId;
  label: string;
  kind: "cloud" | "local";
  description: string;
  siteUrl: string;
  keysUrl: string;
  url: string;
  urlEditable: boolean;
  keyConfigured: boolean;
  keyMasked: string | null;
  status: OnlineProviderStatus;
  models: OnlineModel[];
  error: string | null;
}

export type DetectedChatProvider = "ollama" | "llamacpp" | "freellmapi";

export interface DetectedApi {
  id: string;
  label: string;
  url: string;
  reachable: true;
  modelCount: number;
  models: string[];
  chatProvider: DetectedChatProvider;
  chatUrl: string | null;
  hint: string;
}

export interface OnlineRequestOptions {
  config?: AppConfig;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim());
}

function positiveNumber(value: unknown): number | null {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number) || number <= 0) return null;
  return Math.floor(number);
}

/** Accept only http(s) URLs without credentials, query or hash. Returns the URL without trailing slash. */
export function normalizeOnlineUrl(raw: unknown): string | null {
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

function withV1(base: string): string {
  const clean = base.replace(/\/+$/, "");
  return /\/v1$/i.test(clean) ? clean : `${clean}/v1`;
}

function optionRecord(provider: string, config: AppConfig): Record<string, unknown> | null {
  return asRecord(config.providerOptions?.[provider]);
}

export function getOnlineKey(provider: OnlineProviderId, config: AppConfig = getConfig()): string | null {
  const options = optionRecord(provider, config);
  const key = options?.key;
  if (typeof key !== "string") return null;
  const trimmed = key.trim();
  return trimmed ? trimmed : null;
}

/** Short, non-reversible display form of a key. Never returns the full key. */
export function maskOnlineKey(key: string | null | undefined): string | null {
  if (!key) return null;
  if (key.length <= 8) return "••••";
  return `${key.slice(0, 3)}…${key.slice(-4)}`;
}

/** Effective API base URL for one online provider. Env overrides are for tests/dev. */
export function onlineBaseUrl(provider: OnlineProviderId, config: AppConfig = getConfig()): string {
  if (provider === "openrouter") {
    return normalizeOnlineUrl(process.env.HYDRA_OPENROUTER_URL) ?? "https://openrouter.ai/api/v1";
  }
  if (provider === "anthropic") {
    return normalizeOnlineUrl(process.env.HYDRA_ANTHROPIC_URL) ?? "https://api.anthropic.com/v1";
  }
  if (provider === "openai") {
    return normalizeOnlineUrl(process.env.HYDRA_OPENAI_URL) ?? "https://api.openai.com/v1";
  }
  return (
    normalizeOnlineUrl(process.env.HYDRA_FREELLMAPI_URL) ??
    normalizeOnlineUrl(optionRecord("freellmapi", config)?.url) ??
    "http://127.0.0.1:3001"
  );
}

/** Anthropic needs its version header on every request. */
export const ANTHROPIC_VERSION = "2023-06-01";

export function anthropicHeaders(key: string): Record<string, string> {
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    "x-api-key": key,
    "anthropic-version": ANTHROPIC_VERSION,
  };
}

// ---------------------------------------------------------------------------
// Feature derivation
// ---------------------------------------------------------------------------

function addFeature(list: OnlineFeature[], feature: OnlineFeature): void {
  if (!list.includes(feature)) list.push(feature);
}

function textFeatures(text: string): OnlineFeature[] {
  const value = text.toLowerCase();
  const out: OnlineFeature[] = [];
  if (/(^|[^a-z])(tools?|function[-_ ]?call(ing)?|tool_choice)([^a-z]|$)|agentic/.test(value)) addFeature(out, "tools");
  if (/vision|multimodal|image[-_ ]?(text|input|understanding)|(^|[^a-z])vl([^a-z]|$)|llava|pixtral|internvl|image-text/.test(value)) {
    addFeature(out, "vision");
  }
  if (/reason|thinking|qwq|deepseek-r1|magistral|gpt-oss|(^|[^a-z0-9])o[134]([^a-z0-9]|$)|gpt-5/.test(value)) addFeature(out, "reasoning");
  if (/coder|codestral|devstral|starcoder|codex|code-generation|code generation/.test(value)) addFeature(out, "code");
  if (/embed|sentence-transformers|(^|[^a-z])(bge|gte|minilm)([^a-z]|$)/.test(value)) addFeature(out, "embeddings");
  if (/audio|whisper|speech|(^|[^a-z])tts([^a-z]|$)/.test(value)) addFeature(out, "audio");
  return out;
}

function mergeFeatures(groups: OnlineFeature[][]): OnlineFeature[] {
  const merged: OnlineFeature[] = [];
  for (const group of groups) {
    for (const feature of group) addFeature(merged, feature);
  }
  return merged;
}

const NON_CHAT_MODEL_PATTERN =
  /embed|whisper|(^|[^a-z])tts([^a-z]|$)|lyria|music|suno|riffusion|dall-?e|moderation|realtime|transcribe|speech|(^|[^a-z])audio|(^|[^a-z])image|sora|babbage|davinci|curie|(^|[^a-z])ada([^a-z]|$)|computer-use/i;

// ---------------------------------------------------------------------------
// Parsers (pure, unit tested)
// ---------------------------------------------------------------------------

export function parseOpenRouterModels(raw: unknown): OnlineModel[] {
  const root = asRecord(raw);
  const list = root && Array.isArray(root.data) ? root.data : Array.isArray(raw) ? raw : [];
  const models: OnlineModel[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const row = asRecord(item);
    if (!row) continue;
    const id = asString(row.id) ?? asString(row.name);
    if (!id || seen.has(id) || NON_CHAT_MODEL_PATTERN.test(id)) continue;
    seen.add(id);

    const pricing = asRecord(row.pricing);
    const prompt = pricing ? Number(pricing.prompt) : Number.NaN;
    const completion = pricing ? Number(pricing.completion) : Number.NaN;
    const free =
      id.endsWith(":free") ||
      (pricing !== null && Number.isFinite(prompt) && Number.isFinite(completion) && prompt === 0 && completion === 0);

    const architecture = asRecord(row.architecture);
    const inputMods = stringArray(architecture?.input_modalities).map((value) => value.toLowerCase());
    const outputMods = stringArray(architecture?.output_modalities).map((value) => value.toLowerCase());
    // Chat needs a text reply. Leave out audio, image or embedding-only models.
    if (outputMods.length > 0 && !outputMods.includes("text")) continue;
    const modality = (asString(architecture?.modality) ?? "").toLowerCase();
    const supported = stringArray(row.supported_parameters).map((value) => value.toLowerCase());
    const text = `${id} ${asString(row.name) ?? ""}`;

    const features: OnlineFeature[] = [];
    if (supported.length > 0) {
      if (supported.some((param) => param === "tools" || param === "tool_choice" || param.includes("function"))) {
        addFeature(features, "tools");
      }
    } else if (textFeatures(text).includes("tools")) {
      addFeature(features, "tools");
    }
    if (inputMods.includes("image") || modality.includes("image")) addFeature(features, "vision");
    if (supported.some((param) => param.includes("reasoning"))) addFeature(features, "reasoning");
    if (outputMods.includes("audio") || inputMods.includes("audio")) addFeature(features, "audio");
    mergeFeatures([features, textFeatures(text)]).forEach((feature) => addFeature(features, feature));

    models.push({
      id,
      name: asString(row.name) ?? id,
      contextLength: positiveNumber(row.context_length) ?? positiveNumber(asRecord(row.top_provider)?.context_length),
      free,
      features,
      pageUrl: `https://openrouter.ai/${id}`,
    });
  }
  models.sort((a, b) => a.id.localeCompare(b.id));
  return models;
}

export function parseAnthropicModels(raw: unknown): OnlineModel[] {
  const root = asRecord(raw);
  const list = root && Array.isArray(root.data) ? root.data : Array.isArray(raw) ? raw : [];
  const models: OnlineModel[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const row = asRecord(item);
    if (!row) continue;
    const id = asString(row.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const features: OnlineFeature[] = ["tools", "vision"];
    if (/3[-.]?7|(?:sonnet|opus|haiku)-4|claude-4|thinking/i.test(id)) addFeature(features, "reasoning");
    models.push({
      id,
      name: asString(row.display_name) ?? id,
      contextLength: null,
      free: false,
      features,
      pageUrl: "https://www.anthropic.com/claude",
    });
  }
  return models;
}

export function parseOpenAiModels(raw: unknown): OnlineModel[] {
  const root = asRecord(raw);
  const list = root && Array.isArray(root.data) ? root.data : Array.isArray(raw) ? raw : [];
  const models: OnlineModel[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const row = asRecord(item);
    if (!row) continue;
    const id = asString(row.id);
    if (!id || seen.has(id) || NON_CHAT_MODEL_PATTERN.test(id)) continue;
    seen.add(id);
    const features: OnlineFeature[] = [];
    if (/gpt-|chatgpt|(^|[^a-z])o[134]([^a-z]|$)/.test(id)) addFeature(features, "tools");
    if (/gpt-4o|gpt-4\.1|gpt-5|chatgpt-4o|(^|[^a-z])o[134]([^a-z]|$)/.test(id)) addFeature(features, "vision");
    if (/(^|[^a-z])o[134](-|$)|gpt-5/.test(id)) addFeature(features, "reasoning");
    if (/codex/.test(id)) addFeature(features, "code");
    models.push({
      id,
      name: id,
      contextLength: null,
      free: false,
      features,
      pageUrl: "https://platform.openai.com/docs/models",
    });
  }
  models.sort((a, b) => a.id.localeCompare(b.id));
  return models;
}

export function parseFreeLlmApiModels(raw: unknown): OnlineModel[] {
  const root = asRecord(raw);
  const list = Array.isArray(raw)
    ? raw
    : root && Array.isArray(root.data)
      ? root.data
      : root && Array.isArray(root.models)
        ? root.models
        : [];
  const models: OnlineModel[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item === "string") {
      const id = item.trim();
      if (!id || seen.has(id) || NON_CHAT_MODEL_PATTERN.test(id)) continue;
      seen.add(id);
      models.push({ id, name: id, contextLength: null, free: true, features: textFeatures(id), pageUrl: null });
      continue;
    }
    const row = asRecord(item);
    if (!row) continue;
    const id = asString(row.id) ?? asString(row.name) ?? asString(row.model);
    if (!id || seen.has(id) || NON_CHAT_MODEL_PATTERN.test(id)) continue;
    seen.add(id);
    const supported = stringArray(row.supported_parameters).map((value) => value.toLowerCase());
    const features: OnlineFeature[] = [];
    if (supported.some((param) => param === "tools" || param === "tool_choice" || param.includes("function"))) {
      addFeature(features, "tools");
    }
    if (supported.some((param) => param.includes("reasoning"))) addFeature(features, "reasoning");
    mergeFeatures([features, textFeatures(`${id} ${asString(row.name) ?? ""}`)]).forEach((feature) => addFeature(features, feature));
    models.push({
      id,
      name: asString(row.name) ?? id,
      contextLength: positiveNumber(row.context_length) ?? positiveNumber(row.context_window),
      free: true,
      features,
      pageUrl: null,
    });
  }
  models.sort((a, b) => a.id.localeCompare(b.id));
  return models.slice(0, 1000);
}

function parseModelsFor(provider: OnlineProviderId, raw: unknown): OnlineModel[] {
  if (provider === "openrouter") return parseOpenRouterModels(raw);
  if (provider === "anthropic") return parseAnthropicModels(raw);
  if (provider === "openai") return parseOpenAiModels(raw);
  return parseFreeLlmApiModels(raw);
}

// ---------------------------------------------------------------------------
// Provider metadata and probing
// ---------------------------------------------------------------------------

interface ProviderMeta {
  label: string;
  kind: "cloud" | "local";
  description: string;
  siteUrl: string;
  keysUrl: string;
}

const PROVIDER_META: Record<OnlineProviderId, ProviderMeta> = {
  openrouter: {
    label: ONLINE_PROVIDER_LABELS.openrouter,
    kind: "cloud",
    description: "Online models from many providers. Free models end in :free. Add your OpenRouter API key to chat with them.",
    siteUrl: "https://openrouter.ai/",
    keysUrl: "https://openrouter.ai/settings/keys",
  },
  freellmapi: {
    label: ONLINE_PROVIDER_LABELS.freellmapi,
    kind: "local",
    description: "A local router that puts many free provider keys behind one OpenAI-compatible address on this computer.",
    siteUrl: "https://freellmapi.co/",
    keysUrl: "https://github.com/tashfeenahmed/freellmapi/releases/latest",
  },
  anthropic: {
    label: ONLINE_PROVIDER_LABELS.anthropic,
    kind: "cloud",
    description: "Claude models from Anthropic. Add your Anthropic API key to chat with Claude.",
    siteUrl: "https://www.anthropic.com/claude",
    keysUrl: "https://console.anthropic.com/settings/keys",
  },
  openai: {
    label: ONLINE_PROVIDER_LABELS.openai,
    kind: "cloud",
    description: "OpenAI models for Codex and GPT. Add your OpenAI API key to chat with them.",
    siteUrl: "https://platform.openai.com/",
    keysUrl: "https://platform.openai.com/api-keys",
  },
};

interface RawProbe {
  ok: boolean;
  status: number;
  data: unknown;
  network: boolean;
  timedOut: boolean;
}

async function fetchProbe(
  url: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<RawProbe> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { method: "GET", headers, signal: controller.signal });
    const text = await response.text().catch(() => "");
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return { ok: response.ok, status: response.status, data, network: false, timedOut: false };
  } catch {
    return { ok: false, status: 0, data: null, network: true, timedOut: controller.signal.aborted };
  } finally {
    clearTimeout(timer);
  }
}

function modelsRequest(provider: OnlineProviderId, base: string, key: string | null): { url: string; headers: Record<string, string> } {
  if (provider === "anthropic") {
    const headers: Record<string, string> = { Accept: "application/json", "anthropic-version": ANTHROPIC_VERSION };
    if (key) headers["x-api-key"] = key;
    return { url: `${withV1(base)}/models?limit=100`, headers };
  }
  const headers: Record<string, string> = { Accept: "application/json" };
  if (key) headers.Authorization = `Bearer ${key}`;
  if (provider === "openrouter") headers["X-Title"] = "Hydra LLM Studio";
  return { url: `${withV1(base)}/models`, headers };
}

function requiredKeyMessage(provider: OnlineProviderId): string {
  if (provider === "anthropic") return "Add an Anthropic API key to chat with Claude.";
  if (provider === "openai") return "Add an OpenAI API key to chat with these models.";
  if (provider === "openrouter") return "Add an OpenRouter API key to chat with these models.";
  return "Start FreeLLMAPI and add its unified key.";
}

export async function loadOnlineProvider(
  provider: OnlineProviderId,
  options: OnlineRequestOptions = {},
): Promise<OnlineProviderSnapshot> {
  const config = options.config ?? getConfig();
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 3500;
  const meta = PROVIDER_META[provider];
  const key = getOnlineKey(provider, config);
  const url = onlineBaseUrl(provider, config);
  const base: OnlineProviderSnapshot = {
    id: provider,
    label: meta.label,
    kind: meta.kind,
    description: meta.description,
    siteUrl: meta.siteUrl,
    keysUrl: meta.keysUrl,
    url,
    urlEditable: provider === "freellmapi",
    keyConfigured: Boolean(key),
    keyMasked: maskOnlineKey(key),
    status: { state: "unreachable", message: "", modelCount: 0 },
    models: [],
    error: null,
  };

  // Anthropic and OpenAI need a key even to list models.
  if (!key && (provider === "anthropic" || provider === "openai")) {
    return {
      ...base,
      status: { state: "key-needed", message: requiredKeyMessage(provider), modelCount: 0 },
    };
  }

  const request = modelsRequest(provider, url, key);
  const probe = await fetchProbe(request.url, request.headers, fetchImpl, timeoutMs);

  if (probe.network) {
    const message =
      provider === "freellmapi"
        ? `Could not reach FreeLLMAPI at ${url}. Install or start it, then press Detect again.`
        : `Could not reach ${meta.label} at ${url}.${probe.timedOut ? " The request timed out." : " Check your internet connection."}`;
    return { ...base, status: { state: "unreachable", message, modelCount: 0 }, error: message };
  }

  if (probe.status === 401 || probe.status === 403) {
    if (!key) {
      const message =
        provider === "freellmapi"
          ? `FreeLLMAPI is running at ${url}. Add its unified key from the dashboard to chat.`
          : requiredKeyMessage(provider);
      return { ...base, status: { state: "key-needed", message, modelCount: 0 } };
    }
    const message =
      provider === "freellmapi"
        ? `FreeLLMAPI refused the key (HTTP ${probe.status}). Copy the unified key from its dashboard at ${url}.`
        : `${meta.label} refused the API key (HTTP ${probe.status}). Check the key in Online.`;
    return { ...base, status: { state: "error", message, modelCount: 0 }, error: message };
  }

  if (!probe.ok) {
    const message = `${meta.label} answered HTTP ${probe.status}. Try again in a moment.`;
    return { ...base, status: { state: "error", message, modelCount: 0 }, error: message };
  }

  let models: OnlineModel[];
  try {
    models = parseModelsFor(provider, probe.data);
  } catch {
    const message = `${meta.label} sent an unexpected answer.`;
    return { ...base, status: { state: "error", message, modelCount: 0 }, error: message };
  }

  if (!key) {
    const message =
      provider === "freellmapi"
        ? "FreeLLMAPI is running. Add its unified key from the dashboard to chat."
        : requiredKeyMessage(provider);
    return { ...base, models, status: { state: "key-needed", message, modelCount: models.length } };
  }

  // OpenRouter's /models endpoint is public, so a bad key still gets HTTP 200 there.
  // Check the key itself before calling the provider connected.
  if (provider === "openrouter") {
    const keyProbe = await fetchProbe(
      `${withV1(url)}/key`,
      { Accept: "application/json", Authorization: `Bearer ${key}`, "X-Title": "Hydra LLM Studio" },
      fetchImpl,
      timeoutMs,
    );
    if (!keyProbe.ok) {
      const refused = keyProbe.status === 401 || keyProbe.status === 403;
      const message = refused
        ? `OpenRouter refused the API key (HTTP ${keyProbe.status}). Check the key in Online.`
        : `Could not verify the OpenRouter API key (${keyProbe.status ? `HTTP ${keyProbe.status}` : "network error"}). Try again in a moment.`;
      return { ...base, models, status: { state: "error", message, modelCount: models.length }, error: message };
    }
  }

  const message = models.length
    ? `${models.length} ${models.length === 1 ? "model" : "models"} available.`
    : "Connected, but the provider returned no chat models.";
  return { ...base, models, status: { state: "connected", message, modelCount: models.length } };
}

export async function getOnlineSnapshot(options: OnlineRequestOptions = {}): Promise<{
  providers: OnlineProviderSnapshot[];
  detected: DetectedApi[];
}> {
  const config = options.config ?? getConfig();
  const [providers, detected] = await Promise.all([
    Promise.all(ONLINE_PROVIDER_IDS.map((id) => loadOnlineProvider(id, { ...options, config }))),
    detectLocalApis({ ...options, config }),
  ]);
  return { providers, detected };
}

// ---------------------------------------------------------------------------
// Local API detection
// ---------------------------------------------------------------------------

function resolveConfiguredLlamacpp(config: AppConfig): string {
  const fromEnv = normalizeOnlineUrl(process.env.HYDRA_LLAMACPP_URL);
  if (fromEnv) return fromEnv;
  const fromConfig = normalizeOnlineUrl(optionRecord("llamacpp", config)?.url);
  if (fromConfig) return fromConfig;
  return isInDocker() ? "http://host.docker.internal:8081" : "http://127.0.0.1:8081";
}

function describeOpenAiCandidate(url: string): { id: string; label: string } {
  try {
    const parsed = new URL(url);
    const port = parsed.port;
    if (port === "1234") return { id: "lmstudio", label: "LM Studio" };
    if (port === "1337") return { id: "jan", label: "Jan" };
    if (port === "8000") return { id: "vllm", label: "vLLM" };
  } catch {
    // fall through
  }
  return { id: "llamacpp", label: "llama.cpp server" };
}

function parseOpenAiModelIds(raw: unknown): string[] {
  const root = asRecord(raw);
  const list = root && Array.isArray(root.data) ? root.data : root && Array.isArray(root.models) ? root.models : [];
  const ids: string[] = [];
  for (const item of list) {
    if (typeof item === "string") {
      if (item.trim()) ids.push(item.trim());
      continue;
    }
    const row = asRecord(item);
    const id = row ? (asString(row.id) ?? asString(row.name)) : null;
    if (id) ids.push(id);
  }
  return [...new Set(ids)];
}

function parseOllamaModelNames(raw: unknown): string[] {
  const root = asRecord(raw);
  const list = root && Array.isArray(root.models) ? root.models : [];
  const names: string[] = [];
  for (const item of list) {
    const row = asRecord(item);
    const name = row ? (asString(row.name) ?? asString(row.model)) : null;
    if (name) names.push(name);
  }
  return [...new Set(names)];
}

/**
 * Look for local model APIs that answer right now. Only reachable services
 * are returned. Every request has a short timeout and failures are ignored.
 */
export async function detectLocalApis(options: OnlineRequestOptions = {}): Promise<DetectedApi[]> {
  const config = options.config ?? getConfig();
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 2000;

  const ollamaUrl = ollamaBaseUrl(config);
  const configuredLlama = resolveConfiguredLlamacpp(config);
  const freeLlmBase = onlineBaseUrl("freellmapi", config);
  const freeLlmKey = getOnlineKey("freellmapi", config);

  const openAiCandidates: Array<{ id: string; label: string; url: string }> = [];
  const seenOpenAi = new Set<string>();
  const addOpenAi = (url: string, id?: string, label?: string): void => {
    if (seenOpenAi.has(url)) return;
    seenOpenAi.add(url);
    const described = describeOpenAiCandidate(url);
    openAiCandidates.push({ id: id ?? described.id, label: label ?? described.label, url });
  };
  addOpenAi(configuredLlama);
  addOpenAi("http://127.0.0.1:8081");
  addOpenAi("http://127.0.0.1:1234");
  addOpenAi("http://127.0.0.1:1337");
  addOpenAi("http://127.0.0.1:8000");

  const ollamaTask = (async (): Promise<DetectedApi | null> => {
    const probe = await fetchProbe(`${ollamaUrl}/api/tags`, { Accept: "application/json" }, fetchImpl, timeoutMs);
    if (!probe.ok) return null;
    const models = parseOllamaModelNames(probe.data);
    return {
      id: "ollama",
      label: "Ollama",
      url: ollamaUrl,
      reachable: true,
      modelCount: models.length,
      models: models.slice(0, 30),
      chatProvider: "ollama",
      chatUrl: null,
      hint: "Ollama is reachable. Its models appear in Chat automatically.",
    };
  })();

  const freeLlmTask = (async (): Promise<DetectedApi | null> => {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (freeLlmKey) headers.Authorization = `Bearer ${freeLlmKey}`;
    const probe = await fetchProbe(`${withV1(freeLlmBase)}/models`, headers, fetchImpl, timeoutMs);
    if (!probe.ok && probe.status !== 401 && probe.status !== 403) return null;
    const models = probe.ok ? parseFreeLlmApiModels(probe.data).map((model) => model.id) : [];
    const needsKey = !freeLlmKey || (!probe.ok && (probe.status === 401 || probe.status === 403));
    return {
      id: "freellmapi",
      label: "FreeLLMAPI",
      url: freeLlmBase,
      reachable: true,
      modelCount: models.length,
      models: models.slice(0, 30),
      chatProvider: "freellmapi",
      chatUrl: freeLlmBase,
      hint: needsKey
        ? "FreeLLMAPI is running. Add its unified key in Online to chat."
        : "FreeLLMAPI is reachable. Its models appear in Chat.",
    };
  })();

  const openAiTasks = openAiCandidates.map(async (candidate): Promise<DetectedApi | null> => {
    const probe = await fetchProbe(`${withV1(candidate.url)}/models`, { Accept: "application/json" }, fetchImpl, timeoutMs);
    if (!probe.ok) return null;
    const models = parseOpenAiModelIds(probe.data);
    return {
      id: candidate.id,
      label: candidate.label,
      url: candidate.url,
      reachable: true,
      modelCount: models.length,
      models: models.slice(0, 30),
      chatProvider: "llamacpp",
      chatUrl: candidate.url,
      hint:
        candidate.id === "llamacpp"
          ? "OpenAI-compatible server is reachable. Pick it in Chat or use it now."
          : `${candidate.label} is running. Use it in Chat by setting its server URL.`,
    };
  });

  const [ollamaResult, freeLlmResult, ...openAiResults] = await Promise.all([ollamaTask, freeLlmTask, ...openAiTasks]);
  const detected: DetectedApi[] = [];
  if (ollamaResult) detected.push(ollamaResult);
  if (freeLlmResult) detected.push(freeLlmResult);
  for (const item of openAiResults) {
    if (item) detected.push(item);
  }
  return detected;
}

export function isOnlineProviderId(value: unknown): value is OnlineProviderId {
  return typeof value === "string" && (ONLINE_PROVIDER_IDS as readonly string[]).includes(value);
}
