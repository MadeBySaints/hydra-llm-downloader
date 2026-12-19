import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { getDataDir, joinPosix } from "../core/config.ts";

/**
 * Chat storage: separate chats saved in `chats.json` in the data folder.
 * Each chat remembers the provider and model it used last.
 */

export const DEFAULT_CHAT_TITLE = "New chat";
export const MAX_TITLE_CHARS = 80;
export const MAX_USER_MESSAGE_CHARS = 32_000;
export const MAX_ASSISTANT_MESSAGE_CHARS = 500_000;
export const AUTO_TITLE_CHARS = 48;

export const CHAT_PROVIDERS = ["ollama", "llamacpp"] as const;
export type ChatProvider = (typeof CHAT_PROVIDERS)[number];

export class ChatStoreError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "ChatStoreError";
    this.status = status;
  }
}

export function isChatProvider(value: unknown): value is ChatProvider {
  return typeof value === "string" && (CHAT_PROVIDERS as readonly string[]).includes(value);
}

export function assertChatProvider(value: unknown): ChatProvider {
  if (!isChatProvider(value)) {
    throw new ChatStoreError('provider must be "ollama" or "llamacpp".', 400);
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
  messages: ChatMessage[];
}

export interface ChatSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  provider: ChatProvider | null;
  model: string | null;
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
  return message;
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
    messages,
  };
}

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
      // A broken chats file must not stop the app. Start with no chats.
      this.chats.clear();
    }
  }

  private persist(): void {
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, chats: [...this.chats.values()] }, null, 2)}\n`, "utf8");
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

  create(input: { title?: unknown; provider?: unknown; model?: unknown } = {}): Chat {
    let title = DEFAULT_CHAT_TITLE;
    if (input.title !== undefined && input.title !== null) title = validateChatTitle(input.title);
    let provider: ChatProvider | null = null;
    let model: string | null = null;
    if (input.provider !== undefined && input.provider !== null) provider = assertChatProvider(input.provider);
    if (input.model !== undefined && input.model !== null) model = validateChatModel(input.model);
    const now = new Date().toISOString();
    const chat: Chat = {
      id: randomUUID(),
      title,
      createdAt: now,
      updatedAt: now,
      provider,
      model,
      messages: [],
    };
    this.chats.set(chat.id, chat);
    this.persist();
    return clone(chat);
  }

  /** Update title, provider or model. Model and provider changes make the chat remember another choice. */
  update(id: string, patch: { title?: unknown; provider?: unknown; model?: unknown }): Chat {
    const chat = this.requireChat(id);
    const allowed = new Set(["title", "provider", "model"]);
    for (const key of Object.keys(patch)) {
      if (!allowed.has(key)) throw new ChatStoreError(`Unknown field: ${key}`, 400);
    }
    if (Object.keys(patch).length === 0) throw new ChatStoreError("Nothing to update. Send title, provider or model.", 400);

    let title = chat.title;
    let provider = chat.provider;
    let model = chat.model;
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
    if (changed) {
      chat.title = title;
      chat.provider = provider;
      chat.model = model;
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
    } else if (content.length > MAX_ASSISTANT_MESSAGE_CHARS) {
      throw new ChatStoreError("The model reply is too long to save.", 400);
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

    const firstUserMessage = input.role === "user" && !chat.messages.some((item) => item.role === "user");
    chat.messages.push(message);
    if (firstUserMessage && (chat.title === DEFAULT_CHAT_TITLE || !chat.title.trim())) {
      chat.title = autoTitle(content);
    }
    chat.updatedAt = now;
    this.persist();
    return { chat: clone(chat), message: clone(message) };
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
