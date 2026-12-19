import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { getDataDir, joinPosix, normalizeFolderPath } from "../core/config.ts";

/**
 * Chat storage: separate chats saved in `chats.json` in the data folder.
 * Each chat remembers the provider and model it used last, its optional
 * workspace folder and its model settings.
 */

export const DEFAULT_CHAT_TITLE = "New chat";
export const MAX_TITLE_CHARS = 80;
export const MAX_USER_MESSAGE_CHARS = 32_000;
export const MAX_ASSISTANT_MESSAGE_CHARS = 500_000;
export const MAX_SYSTEM_PROMPT_CHARS = 8_000;
export const AUTO_TITLE_CHARS = 48;

export const CHAT_PROVIDERS = ["ollama", "llamacpp", "openrouter", "freellmapi", "anthropic", "openai"] as const;
export type ChatProvider = (typeof CHAT_PROVIDERS)[number];

export class ChatStoreError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "ChatStoreError";
    this.status = status;
  }
}

export interface ChatSettings {
  /** Extra instructions for the model in this chat. */
  systemPrompt: string;
  /** 0 to 2. */
  temperature: number;
  /** 0 to 1. */
  topP: number;
  /** 0 turns top-k off. Ignored by most OpenAI-compatible servers. */
  topK: number;
  /** 0 means no explicit limit (the server default). */
  maxTokens: number;
  /** Context window in tokens. Sent to Ollama as num_ctx. */
  contextSize: number;
  /** null picks a random seed. */
  seed: number | null;
  /** Maximum workspace tool rounds for one reply. */
  maxSteps: number;
}

export const DEFAULT_CHAT_SETTINGS: ChatSettings = {
  systemPrompt: "",
  temperature: 0.7,
  topP: 0.9,
  topK: 40,
  maxTokens: 0,
  contextSize: 8192,
  seed: null,
  maxSteps: 6,
};

export const CONTEXT_MIN = 512;
export const CONTEXT_MAX = 131_072;
export const MAX_TOKENS_MAX = 131_072;
export const STEPS_MIN = 1;
export const STEPS_MAX = 20;
export const TOP_K_MAX = 200;
export const MAX_SEED = 2_147_483_647;

const SETTINGS_KEYS = new Set(["systemPrompt", "temperature", "topP", "topK", "maxTokens", "contextSize", "seed", "maxSteps"]);

export function isChatProvider(value: unknown): value is ChatProvider {
  return typeof value === "string" && (CHAT_PROVIDERS as readonly string[]).includes(value);
}

export function assertChatProvider(value: unknown): ChatProvider {
  if (!isChatProvider(value)) {
    throw new ChatStoreError("provider must be ollama, llamacpp, openrouter, freellmapi, anthropic or openai.", 400);
  }
  return value;
}

export function validateChatModel(value: unknown): string {
  if (typeof value !== "string") throw new ChatStoreError("model must be a string.", 400);
  const model = value.trim();
  if (!model) throw new ChatStoreError("model must not be empty.", 400);
  if (model.length > 200) throw new ChatStoreError("model is too long (200 characters max).", 400);
  if (/[\u0000-\u001f\u007f]/.test(model)) throw new ChatStoreError("model contains an invalid character.", 400);
  return model;
}

export function validateChatTitle(value: unknown): string {
  if (typeof value !== "string") throw new ChatStoreError("title must be a string.", 400);
  const title = value.replace(/\s+/g, " ").trim();
  if (!title) throw new ChatStoreError("title must not be empty.", 400);
  if (title.length > MAX_TITLE_CHARS) throw new ChatStoreError(`title is too long (${MAX_TITLE_CHARS} characters max).`, 400);
  return title;
}

export function validateUserContent(value: unknown): string {
  if (typeof value !== "string") throw new ChatStoreError("content must be a string.", 400);
  const content = value.trim();
  if (!content) throw new ChatStoreError("Message must not be empty.", 400);
  if (content.length > MAX_USER_MESSAGE_CHARS) {
    throw new ChatStoreError(`Message is too long (${MAX_USER_MESSAGE_CHARS} characters max).`, 400);
  }
  if (content.includes("\u0000")) throw new ChatStoreError("Message contains an invalid character.", 400);
  return content;
}

/** Validate an optional workspace folder. Returns a normalized path or null. */
export function validateWorkspace(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new ChatStoreError("workspace must be a folder path or null.", 400);
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > 1000) throw new ChatStoreError("workspace path is too long.", 400);
  try {
    return normalizeFolderPath(trimmed);
  } catch (error) {
    throw new ChatStoreError(error instanceof Error ? error.message : "workspace must be an absolute folder path.", 400);
  }
}

function numberInRange(value: unknown, field: string, min: number, max: number, integer: boolean): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new ChatStoreError(`${field} must be a number.`, 400);
  if (integer && !Number.isInteger(value)) throw new ChatStoreError(`${field} must be a whole number.`, 400);
  if (value < min || value > max) throw new ChatStoreError(`${field} must be from ${min} to ${max}.`, 400);
  return integer ? value : Math.round(value * 100) / 100;
}

function validateSystemPrompt(value: unknown): string {
  if (typeof value !== "string") throw new ChatStoreError("settings.systemPrompt must be a string.", 400);
  if (value.includes("\u0000")) throw new ChatStoreError("settings.systemPrompt contains an invalid character.", 400);
  const trimmed = value.trim();
  if (trimmed.length > MAX_SYSTEM_PROMPT_CHARS) {
    throw new ChatStoreError(`settings.systemPrompt is too long (${MAX_SYSTEM_PROMPT_CHARS} characters max).`, 400);
  }
  return trimmed;
}

/** Merge a partial settings patch into current settings. Unknown keys and bad values are rejected. */
export function applyChatSettingsPatch(current: ChatSettings, patch: unknown): ChatSettings {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new ChatStoreError("settings must be an object.", 400);
  }
  const record = patch as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!SETTINGS_KEYS.has(key)) throw new ChatStoreError(`Unknown settings field: ${key}`, 400);
  }
  const next: ChatSettings = { ...current };
  if ("systemPrompt" in record) next.systemPrompt = validateSystemPrompt(record.systemPrompt);
  if ("temperature" in record) next.temperature = numberInRange(record.temperature, "settings.temperature", 0, 2, false);
  if ("topP" in record) next.topP = numberInRange(record.topP, "settings.topP", 0, 1, false);
  if ("topK" in record) next.topK = numberInRange(record.topK, "settings.topK", 0, TOP_K_MAX, true);
  if ("maxTokens" in record) next.maxTokens = numberInRange(record.maxTokens, "settings.maxTokens", 0, MAX_TOKENS_MAX, true);
  if ("contextSize" in record) next.contextSize = numberInRange(record.contextSize, "settings.contextSize", CONTEXT_MIN, CONTEXT_MAX, true);
  if ("maxSteps" in record) next.maxSteps = numberInRange(record.maxSteps, "settings.maxSteps", STEPS_MIN, STEPS_MAX, true);
  if ("seed" in record) {
    if (record.seed === null) next.seed = null;
    else next.seed = numberInRange(record.seed, "settings.seed", 0, MAX_SEED, true);
  }
  return next;
}

/** Lenient settings reader for stored chats: bad fields fall back to defaults. */
export function sanitizeChatSettings(raw: unknown): ChatSettings {
  const settings: ChatSettings = { ...DEFAULT_CHAT_SETTINGS };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return settings;
  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!SETTINGS_KEYS.has(key)) continue;
    try {
      const patched = applyChatSettingsPatch(settings, { [key]: record[key] });
      Object.assign(settings, patched);
    } catch {
      // keep the default for this field
    }
  }
  return settings;
}

/** Short chat title from the first user message. */
export function autoTitle(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return DEFAULT_CHAT_TITLE;
  if (clean.length <= AUTO_TITLE_CHARS) return clean;
  return `${clean.slice(0, AUTO_TITLE_CHARS - 1).trimEnd()}…`;
}

export type ChatRole = "user" | "assistant";

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  createdAt: string;
  provider: ChatProvider | null;
  model: string | null;
  /** True for an error notice saved in the chat. Error messages are not sent to the model. */
  error?: boolean;
  /** True for a compacted-chat summary written by the model. */
  summary?: boolean;
  /** Short notes about workspace tools used while writing this reply. */
  toolsUsed?: string[];
  /** Finish reason from the backend, for example "length" or "tool_calls". */
  finishReason?: string | null;
}

export interface Chat {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** Provider last used in this chat. */
  provider: ChatProvider | null;
  /** Model last used in this chat. */
  model: string | null;
  /** Optional folder this chat is scoped to for workspace tools. */
  workspace: string | null;
  settings: ChatSettings;
  messages: ChatMessage[];
}

export interface ChatSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  provider: ChatProvider | null;
  model: string | null;
  workspace: string | null;
  messageCount: number;
}

export function summarizeChat(chat: Chat): ChatSummary {
  return {
    id: chat.id,
    title: chat.title,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    provider: chat.provider,
    model: chat.model,
    workspace: chat.workspace,
    messageCount: chat.messages.length,
  };
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function loadMessage(raw: unknown): ChatMessage | null {
  const record = asRecord(raw);
  if (!record || typeof record.id !== "string") return null;
  if (record.role !== "user" && record.role !== "assistant") return null;
  if (typeof record.content !== "string") return null;
  const message: ChatMessage = {
    id: record.id,
    role: record.role,
    content: record.content,
    createdAt: typeof record.createdAt === "string" ? record.createdAt : new Date().toISOString(),
    provider: isChatProvider(record.provider) ? record.provider : null,
    model: typeof record.model === "string" ? record.model : null,
  };
  if (record.error === true) message.error = true;
  if (record.summary === true) message.summary = true;
  if (Array.isArray(record.toolsUsed)) {
    const tools = record.toolsUsed.filter((item): item is string => typeof item === "string" && item.length > 0).slice(0, 30);
    if (tools.length) message.toolsUsed = tools.map((item) => item.slice(0, 300));
  }
  if (typeof record.finishReason === "string" && record.finishReason) message.finishReason = record.finishReason.slice(0, 40);
  return message;
}

function loadWorkspace(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    return validateWorkspace(raw);
  } catch {
    return null;
  }
}

function loadChat(raw: unknown): Chat | null {
  const record = asRecord(raw);
  if (!record || typeof record.id !== "string") return null;
  const messages: ChatMessage[] = [];
  if (Array.isArray(record.messages)) {
    for (const item of record.messages) {
      const message = loadMessage(item);
      if (message) messages.push(message);
    }
  }
  const createdAt = typeof record.createdAt === "string" ? record.createdAt : new Date().toISOString();
  return {
    id: record.id,
    title: typeof record.title === "string" && record.title.trim() ? record.title.trim().slice(0, MAX_TITLE_CHARS) : DEFAULT_CHAT_TITLE,
    createdAt,
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : createdAt,
    provider: isChatProvider(record.provider) ? record.provider : null,
    model: typeof record.model === "string" && record.model.trim() ? record.model.trim() : null,
    workspace: loadWorkspace(record.workspace),
    settings: sanitizeChatSettings(record.settings),
    messages,
  };
}

export interface ChatUpdatePatch {
  title?: unknown;
  provider?: unknown;
  model?: unknown;
  workspace?: unknown;
  settings?: unknown;
}

const UPDATE_KEYS = new Set(["title", "provider", "model", "workspace", "settings"]);

export class ChatStore {
  private readonly chats = new Map<string, Chat>();
  private readonly file: string;

  constructor(private readonly dir: string) {
    this.file = joinPosix(dir, "chats.json");
    this.load();
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as unknown;
      const record = asRecord(parsed);
      const list = record && Array.isArray(record.chats) ? record.chats : Array.isArray(parsed) ? parsed : [];
      for (const item of list) {
        const chat = loadChat(item);
        if (chat) this.chats.set(chat.id, chat);
      }
    } catch {
      // Keep the broken file for inspection. It may hold chats the user wants to recover.
      try {
        renameSync(this.file, `${this.file}.corrupt-${Date.now()}`);
      } catch {
        // ignore
      }
      this.chats.clear();
    }
  }

  private persist(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    writeFileSync(tmp, `${JSON.stringify({ version: 2, chats: [...this.chats.values()] }, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    renameSync(tmp, this.file);
  }

  private requireChat(id: string): Chat {
    const chat = typeof id === "string" ? this.chats.get(id) : undefined;
    if (!chat) throw new ChatStoreError("Chat not found.", 404);
    return chat;
  }

  list(): ChatSummary[] {
    return [...this.chats.values()]
      .map(summarizeChat)
      .sort((a, b) => (b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt)));
  }

  get(id: string): Chat | null {
    const chat = this.chats.get(id);
    return chat ? clone(chat) : null;
  }

  exportAll(): Chat[] {
    return [...this.chats.values()].map((chat) => clone(chat));
  }

  create(input: { title?: unknown; provider?: unknown; model?: unknown; workspace?: unknown; settings?: unknown } = {}): Chat {
    let title = DEFAULT_CHAT_TITLE;
    if (input.title !== undefined && input.title !== null) title = validateChatTitle(input.title);
    let provider: ChatProvider | null = null;
    let model: string | null = null;
    if (input.provider !== undefined && input.provider !== null) provider = assertChatProvider(input.provider);
    if (input.model !== undefined && input.model !== null) model = validateChatModel(input.model);
    const workspace = input.workspace === undefined ? null : validateWorkspace(input.workspace);
    const settings = input.settings === undefined ? { ...DEFAULT_CHAT_SETTINGS } : applyChatSettingsPatch({ ...DEFAULT_CHAT_SETTINGS }, input.settings);
    const now = new Date().toISOString();
    const chat: Chat = {
      id: randomUUID(),
      title,
      createdAt: now,
      updatedAt: now,
      provider,
      model,
      workspace,
      settings,
      messages: [],
    };
    this.chats.set(chat.id, chat);
    this.persist();
    return clone(chat);
  }

  /** Update title, provider, model, workspace or settings. */
  update(id: string, patch: ChatUpdatePatch): Chat {
    const chat = this.requireChat(id);
    for (const key of Object.keys(patch)) {
      if (!UPDATE_KEYS.has(key)) throw new ChatStoreError(`Unknown field: ${key}`, 400);
    }
    if (Object.keys(patch).length === 0) {
      throw new ChatStoreError("Nothing to update. Send title, provider, model, workspace or settings.", 400);
    }

    let title = chat.title;
    let provider = chat.provider;
    let model = chat.model;
    let workspace = chat.workspace;
    let settings = chat.settings;
    let changed = false;

    if ("title" in patch) {
      title = validateChatTitle(patch.title);
      if (title !== chat.title) changed = true;
    }
    if ("provider" in patch) {
      const next = patch.provider === null ? null : assertChatProvider(patch.provider);
      if (next !== chat.provider) changed = true;
      provider = next;
    }
    if ("model" in patch) {
      const next = patch.model === null ? null : validateChatModel(patch.model);
      if (next !== chat.model) changed = true;
      model = next;
    }
    if ("workspace" in patch) {
      const next = validateWorkspace(patch.workspace);
      if (next !== chat.workspace) changed = true;
      workspace = next;
    }
    if ("settings" in patch) {
      const next = applyChatSettingsPatch(chat.settings, patch.settings);
      if (JSON.stringify(next) !== JSON.stringify(chat.settings)) changed = true;
      settings = next;
    }
    if (changed) {
      chat.title = title;
      chat.provider = provider;
      chat.model = model;
      chat.workspace = workspace;
      chat.settings = settings;
      chat.updatedAt = new Date().toISOString();
      this.persist();
    }
    return clone(chat);
  }

  remove(id: string): void {
    if (!this.chats.delete(id)) throw new ChatStoreError("Chat not found.", 404);
    this.persist();
  }

  /** Save the provider and model a chat used last. */
  setLastModel(id: string, provider: ChatProvider, model: string): Chat {
    const chat = this.requireChat(id);
    const cleanModel = validateChatModel(model);
    chat.provider = provider;
    chat.model = cleanModel;
    chat.updatedAt = new Date().toISOString();
    this.persist();
    return clone(chat);
  }

  appendMessage(
    id: string,
    input: {
      role: ChatRole;
      content: string;
      provider?: ChatProvider | null;
      model?: string | null;
      error?: boolean;
      summary?: boolean;
      toolsUsed?: string[];
      finishReason?: string | null;
    },
  ): { chat: Chat; message: ChatMessage } {
    const chat = this.requireChat(id);
    if (input.role !== "user" && input.role !== "assistant") throw new ChatStoreError("role must be user or assistant.", 400);
    if (typeof input.content !== "string") throw new ChatStoreError("content must be a string.", 400);
    const content = input.content;
    if (content.includes("\u0000")) throw new ChatStoreError("Message contains an invalid character.", 400);
    if (input.role === "user") {
      if (!content.trim()) throw new ChatStoreError("Message must not be empty.", 400);
      if (content.length > MAX_USER_MESSAGE_CHARS) {
        throw new ChatStoreError(`Message is too long (${MAX_USER_MESSAGE_CHARS} characters max).`, 400);
      }
    } else {
      if (content.length > MAX_ASSISTANT_MESSAGE_CHARS) throw new ChatStoreError("The model reply is too long to save.", 400);
      // Empty assistant replies (for example when Max tokens cut off thinking)
      // are saved as empty history entries. They are never sent back to the model.
    }

    const now = new Date().toISOString();
    const message: ChatMessage = {
      id: randomUUID(),
      role: input.role,
      content,
      createdAt: now,
      provider: input.provider ?? null,
      model: input.model ?? null,
    };
    if (input.error === true) message.error = true;
    if (input.summary === true) message.summary = true;
    if (Array.isArray(input.toolsUsed) && input.toolsUsed.length > 0) {
      message.toolsUsed = input.toolsUsed
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .slice(0, 30)
        .map((item) => item.trim().slice(0, 300));
    }
    if (typeof input.finishReason === "string" && input.finishReason) message.finishReason = input.finishReason.slice(0, 40);

    const firstUserMessage = input.role === "user" && !chat.messages.some((item) => item.role === "user");
    chat.messages.push(message);
    if (firstUserMessage && (chat.title === DEFAULT_CHAT_TITLE || !chat.title.trim())) {
      chat.title = autoTitle(content);
    }
    chat.updatedAt = now;
    this.persist();
    return { chat: clone(chat), message: clone(message) };
  }

  /**
   * Replace older messages with one model-written summary. Recent non-error
   * messages stay as they are. Error notices before the cut are dropped too.
   */
  applyCompaction(
    id: string,
    summary: { content: string; provider: ChatProvider | null; model: string | null },
    keepRecent = 2,
  ): { chat: Chat; removed: number; summaryMessage: ChatMessage } {
    const chat = this.requireChat(id);
    const summaryText = typeof summary.content === "string" ? summary.content.trim() : "";
    if (!summaryText) throw new ChatStoreError("The summary is empty.", 400);
    if (summaryText.length > MAX_ASSISTANT_MESSAGE_CHARS) throw new ChatStoreError("The summary is too long to save.", 400);
    if (summaryText.includes("\u0000")) throw new ChatStoreError("The summary contains an invalid character.", 400);

    const eligibleIndexes = chat.messages
      .map((message, index) => ({ message, index }))
      .filter((item) => item.message.error !== true && item.message.content.trim().length > 0)
      .map((item) => item.index);
    const keepCount = Math.max(0, Math.min(Math.floor(keepRecent), eligibleIndexes.length));
    const removeCount = eligibleIndexes.length - keepCount;
    if (removeCount < 1) {
      throw new ChatStoreError("Not enough messages to compact. Send more messages first.", 400);
    }

    const now = new Date().toISOString();
    const summaryMessage: ChatMessage = {
      id: randomUUID(),
      role: "assistant",
      content: summaryText,
      createdAt: now,
      provider: summary.provider,
      model: summary.model,
      summary: true,
    };
    const cutoff = keepCount > 0 ? eligibleIndexes[eligibleIndexes.length - keepCount]! : chat.messages.length;
    const kept = keepCount > 0 ? chat.messages.slice(cutoff) : [];
    chat.messages = [summaryMessage, ...kept];
    chat.updatedAt = now;
    this.persist();
    return { chat: clone(chat), removed: removeCount, summaryMessage: clone(summaryMessage) };
  }

  /** Replace every chat with the given list (backup restore). Returns how many loaded. */
  replaceAll(chatsRaw: unknown): number {
    const next = new Map<string, Chat>();
    if (Array.isArray(chatsRaw)) {
      for (const item of chatsRaw) {
        const chat = loadChat(item);
        if (chat && !next.has(chat.id)) next.set(chat.id, chat);
      }
    }
    this.chats.clear();
    for (const [id, chat] of next) this.chats.set(id, chat);
    this.persist();
    return this.chats.size;
  }
}

let cached: { dir: string; store: ChatStore } | null = null;

export function getChatStore(): ChatStore {
  const dir = getDataDir();
  if (!cached || cached.dir !== dir) cached = { dir, store: new ChatStore(dir) };
  return cached.store;
}

/** Test helper: forget the loaded chats so the next call reads from disk again. */
export function resetChatStoreForTests(): void {
  cached = null;
}
