import { isAbsolute } from "node:path";
import {
  ChatBackendError,
  listChatBackends,
  llamacppUrlSource,
  normalizeOpenAiUrl,
  resolveLlamacppUrl,
  streamChatRound,
  type BackendTurn,
  type ChatRoundEvent,
  type ChatToolCall,
} from "../chat/backends.ts";
import {
  ChatStoreError,
  CONTEXT_MIN,
  assertChatProvider,
  getChatStore,
  summarizeChat,
  validateChatModel,
  validateUserContent,
  validateWorkspace,
  type Chat,
  type ChatMessage,
  type ChatProvider,
  type ChatSettings,
} from "../chat/store.ts";
import { estimateTokens } from "../chat/tokens.ts";
import {
  WORKSPACE_TOOL_SPECS,
  executeWorkspaceTool,
  isWorkspaceFolder,
  workspaceSystemNote,
} from "../chat/workspace.ts";
import { getConfig, removeProviderOption, setProviderOption } from "../core/config.ts";
import { HttpError, json, readJsonBody, type Route } from "./base.ts";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

async function readObjectBody(req: Request, allowedKeys: string[]): Promise<Record<string, unknown>> {
  const record = asRecord(await readJsonBody(req));
  if (!record) throw new HttpError("Request body must be a JSON object.", 400);
  for (const key of Object.keys(record)) {
    if (!allowedKeys.includes(key)) throw new HttpError(`Unknown field: ${key}`, 400);
  }
  return record;
}

function toHttpError(error: unknown): never {
  if (error instanceof ChatStoreError) throw new HttpError(error.message, error.status);
  if (error instanceof ChatBackendError) throw new HttpError(error.message, error.status);
  throw error;
}

function requireChat(id: string | undefined) {
  const store = getChatStore();
  const chat = store.get(id ?? "");
  if (!chat) throw new HttpError("Chat not found.", 404);
  return { store, chat };
}

/** Validate a workspace value and make sure the folder exists. */
function checkWorkspace(value: unknown): string | null {
  try {
    const workspace = validateWorkspace(value);
    if (workspace !== null && !isWorkspaceFolder(workspace)) {
      throw new HttpError(`Workspace folder not found or not a folder: ${workspace}`, 400);
    }
    return workspace;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    toHttpError(error);
  }
}

const HISTORY_LIMIT = 40;
const CHAT_UPDATE_KEYS = ["title", "provider", "model", "workspace", "settings"];
/** Chats with a reply (or compaction) in progress. One turn at a time per chat. */
const activeChats = new Set<string>();

function beginChatTurn(chatId: string): () => void {
  if (activeChats.has(chatId)) {
    throw new HttpError("This chat is already getting a reply. Wait for it to finish or press Stop.", 409);
  }
  activeChats.add(chatId);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeChats.delete(chatId);
  };
}

/**
 * Build the model history: optional system prompt and workspace note, stored
 * messages without error notices, then trim old messages to fit the context
 * budget. The newest message is always kept.
 */
export function buildBackendTurns(chat: Chat, settings: ChatSettings, workspace: string | null): BackendTurn[] {
  const systemParts: string[] = [];
  const systemPrompt = settings.systemPrompt.trim();
  if (systemPrompt) systemParts.push(systemPrompt);
  if (workspace) systemParts.push(workspaceSystemNote(workspace));

  const systemTokens = systemParts.reduce((sum, part) => sum + estimateTokens(part), 0);
  const contextSize = Math.max(CONTEXT_MIN, settings.contextSize || 8192);
  const reserve = Math.max(256, Math.min(settings.maxTokens > 0 ? settings.maxTokens : 1024, Math.floor(contextSize / 4)));
  let remaining = Math.max(0, contextSize - reserve - systemTokens);

  const candidates = chat.messages
    .filter((message) => message.error !== true && message.content.trim().length > 0)
    .slice(-HISTORY_LIMIT);

  const mapMessage = (message: ChatMessage): BackendTurn =>
    message.summary
      ? { role: "user", content: `Summary of the earlier conversation in this chat:\n${message.content}` }
      : { role: message.role, content: message.content };

  const kept: BackendTurn[] = [];
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const turn = mapMessage(candidates[index]!);
    const cost = estimateTokens(turn.content);
    if (kept.length > 0 && cost > remaining) break;
    remaining -= cost;
    kept.unshift(turn);
  }

  const turns: BackendTurn[] = [];
  if (systemParts.length > 0) turns.push({ role: "system", content: systemParts.join("\n\n") });
  turns.push(...kept);
  return turns;
}

function summarizePrompt(transcript: string): BackendTurn[] {
  return [
    {
      role: "system",
      content:
        "You write compact summaries of chat conversations. Keep facts, decisions, names, file paths, code details and open tasks. Be concise and factual. Write in the language of the conversation. Output only the summary — do not continue the conversation.",
    },
    {
      role: "user",
      content: `Summarize the older part of this conversation so the chat can continue with less history. Keep what matters for later messages.\n\n${transcript}`,
    },
  ];
}

/** Build a compact transcript of the messages that compaction will replace. */
function buildCompactionTranscript(messages: ChatMessage[], keepRecent: number): { transcript: string; count: number } {
  const eligible = messages.filter((message) => message.error !== true && message.content.trim().length > 0);
  const keep = Math.max(0, Math.min(keepRecent, eligible.length));
  const older = eligible.slice(0, eligible.length - keep);
  if (older.length === 0) return { transcript: "", count: 0 };

  const maxChars = 60_000;
  const lines: string[] = [];
  let total = 0;
  for (let index = older.length - 1; index >= 0; index -= 1) {
    const message = older[index]!;
    const who = message.summary ? "Earlier summary" : message.role === "user" ? "You" : "Model";
    const text = message.content.length > 4000 ? `${message.content.slice(0, 4000)}…` : message.content;
    const line = `${who}: ${text}`;
    if (total + line.length > maxChars && lines.length > 0) break;
    lines.unshift(line);
    total += line.length + 2;
  }
  return { transcript: lines.join("\n\n"), count: older.length };
}

export const chatRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/chat/models",
    handler: async () => json(await listChatBackends()),
  },
  {
    method: "PUT",
    path: "/api/chat/settings",
    handler: async ({ req }) => {
      const record = await readObjectBody(req, ["llamacppUrl", "llamaServerBin"]);
      if (!("llamacppUrl" in record) && !("llamaServerBin" in record)) {
        throw new HttpError("Send llamacppUrl and/or llamaServerBin. Send an empty string to reset a value.", 400);
      }
      if ("llamacppUrl" in record) {
        if (typeof record.llamacppUrl !== "string") throw new HttpError("llamacppUrl must be a string.", 400);
        const raw = record.llamacppUrl.trim();
        if (!raw) {
          removeProviderOption("llamacpp", "url");
        } else {
          const normalized = normalizeOpenAiUrl(raw);
          if (!normalized) {
            throw new HttpError(
              "llamacppUrl must be an http:// or https:// URL without a user name, password, query or # part (for example http://127.0.0.1:8081).",
              400,
            );
          }
          setProviderOption("llamacpp", "url", normalized);
        }
      }
      if ("llamaServerBin" in record) {
        if (typeof record.llamaServerBin !== "string") throw new HttpError("llamaServerBin must be a string.", 400);
        const raw = record.llamaServerBin.trim();
        if (!raw) {
          removeProviderOption("llamacpp", "serverBin");
        } else {
          if (raw.length > 500 || /[\u0000-\u001f\u007f]/.test(raw)) {
            throw new HttpError("llamaServerBin must be a plain path of 500 characters or fewer.", 400);
          }
          if (!isAbsolute(raw) && !/^[A-Za-z]:[\\/]/.test(raw)) {
            throw new HttpError("llamaServerBin must be an absolute path to llama-server or llama.", 400);
          }
          setProviderOption("llamacpp", "serverBin", raw);
        }
      }
      const config = getConfig();
      const options = asRecord(config.providerOptions?.llamacpp);
      const urlOption = asRecord(config.providerOptions?.llamacpp)?.url;
      return json({
        ok: true,
        llamacppUrl: normalizeOpenAiUrl(urlOption),
        effectiveLlamacppUrl: resolveLlamacppUrl(config),
        llamacppUrlSource: llamacppUrlSource(config),
        llamaServerBin: options && typeof options.serverBin === "string" ? options.serverBin : null,
      });
    },
  },
  {
    method: "GET",
    path: "/api/chats",
    handler: () => json({ chats: getChatStore().list() }),
  },
  {
    method: "POST",
    path: "/api/chats",
    handler: async ({ req }) => {
      const record = await readObjectBody(req, CHAT_UPDATE_KEYS);
      try {
        if ("workspace" in record) checkWorkspace(record.workspace);
        const chat = getChatStore().create(record);
        return json({ chat }, 201);
      } catch (error) {
        toHttpError(error);
      }
    },
  },
  {
    method: "GET",
    path: "/api/chats/:id",
    handler: ({ params }) => {
      const { chat } = requireChat(params.id);
      return json({ chat });
    },
  },
  {
    method: "PATCH",
    path: "/api/chats/:id",
    handler: async ({ req, params }) => {
      const record = await readObjectBody(req, CHAT_UPDATE_KEYS);
      try {
        requireChat(params.id);
        if ("workspace" in record) checkWorkspace(record.workspace);
        const chat = getChatStore().update(params.id ?? "", record);
        return json({ chat });
      } catch (error) {
        toHttpError(error);
      }
    },
  },
  {
    method: "DELETE",
    path: "/api/chats/:id",
    handler: ({ params }) => {
      try {
        const chatId = params.id ?? "";
        if (activeChats.has(chatId)) {
          throw new HttpError("Press Stop before you delete a chat that is getting a reply.", 409);
        }
        getChatStore().remove(chatId);
        return json({ ok: true, id: chatId });
      } catch (error) {
        toHttpError(error);
      }
    },
  },
  {
    method: "POST",
    path: "/api/chats/:id/compact",
    handler: async ({ req, params }) => {
      const store = getChatStore();
      const chatId = params.id ?? "";
      const chat = store.get(chatId);
      if (!chat) throw new HttpError("Chat not found.", 404);
      const record = await readObjectBody(req, ["keepRecent", "provider", "model"]);

      let keepRecent = 2;
      if ("keepRecent" in record) {
        if (typeof record.keepRecent !== "number" || !Number.isInteger(record.keepRecent) || record.keepRecent < 0 || record.keepRecent > 50) {
          throw new HttpError("keepRecent must be a whole number from 0 to 50.", 400);
        }
        keepRecent = record.keepRecent;
      }
      let provider: ChatProvider | null;
      let model: string | null;
      try {
        provider = record.provider !== undefined ? assertChatProvider(record.provider) : chat.provider;
        model = record.model !== undefined ? validateChatModel(record.model) : chat.model;
      } catch (error) {
        toHttpError(error);
      }
      if (!provider || !model) throw new HttpError("Pick a model before you compact this chat.", 400);

      const { transcript, count } = buildCompactionTranscript(chat.messages, keepRecent);
      if (count === 0) throw new HttpError("Not enough messages to compact. Send more messages first.", 400);

      const release = beginChatTurn(chatId);
      const controller = new AbortController();
      const outerSignal = req.signal;
      const onOuterAbort = () => controller.abort();
      if (outerSignal) {
        if (outerSignal.aborted) controller.abort();
        else outerSignal.addEventListener("abort", onOuterAbort, { once: true });
      }

      try {
        const events = await streamChatRound(provider, model, summarizePrompt(transcript), {
          signal: controller.signal,
          settings: { temperature: 0.3, topP: 0.9 },
        });
        let summary = "";
        for await (const event of events) {
          if (event.type === "delta") {
            summary += event.content;
            if (summary.length > 40_000) break;
          }
        }
        const clean = summary.trim();
        if (!clean) throw new HttpError("The model returned an empty summary. Try again.", 502);
        const result = store.applyCompaction(chatId, { content: clean, provider, model }, keepRecent);
        return json({ chat: result.chat, removed: result.removed, summaryMessage: result.summaryMessage });
      } catch (error) {
        if (controller.signal.aborted) throw new HttpError("Compaction stopped.", 499);
        toHttpError(error);
      } finally {
        outerSignal?.removeEventListener("abort", onOuterAbort);
        release();
      }
    },
  },
  {
    method: "POST",
    path: "/api/chats/:id/messages",
    handler: async ({ req, params }) => {
      const store = getChatStore();
      const chatId = params.id ?? "";
      const chatBefore = store.get(chatId);
      if (!chatBefore) throw new HttpError("Chat not found.", 404);
      const record = await readObjectBody(req, ["content", "provider", "model"]);

      let content: string;
      let provider: ChatProvider | null;
      let model: string | null;
      try {
        content = validateUserContent(record.content);
        provider = record.provider !== undefined ? assertChatProvider(record.provider) : chatBefore.provider;
        model = record.model !== undefined ? validateChatModel(record.model) : chatBefore.model;
      } catch (error) {
        toHttpError(error);
      }
      if (!provider || !model) {
        throw new HttpError("Pick a model before you send a message.", 400);
      }

      const turnProvider: ChatProvider = provider;
      const turnModel: string = model;
      const release = beginChatTurn(chatId);
      const controller = new AbortController();
      const onOuterAbort = () => controller.abort();
      const outerSignal: AbortSignal | undefined = req.signal;

      let history: BackendTurn[];
      let settings: ChatSettings;
      let workspace: string | null;
      try {
        store.appendMessage(chatId, { role: "user", content });
        store.setLastModel(chatId, provider, model);
        const current = store.get(chatId)!;
        settings = current.settings;
        workspace = current.workspace && isWorkspaceFolder(current.workspace) ? current.workspace : null;
        history = buildBackendTurns(current, settings, workspace);
      } catch (error) {
        release();
        toHttpError(error);
      }

      if (outerSignal) {
        if (outerSignal.aborted) controller.abort();
        else outerSignal.addEventListener("abort", onOuterAbort, { once: true });
      }

      const tools = workspace ? WORKSPACE_TOOL_SPECS : undefined;
      const roundOptions = { signal: controller.signal, settings, tools };

      let firstEvents: AsyncIterable<ChatRoundEvent>;
      try {
        firstEvents = await streamChatRound(turnProvider, turnModel, history, roundOptions);
      } catch (error) {
        outerSignal?.removeEventListener("abort", onOuterAbort);
        release();
        if (error instanceof ChatBackendError && error.status !== 400 && error.status !== 499) {
          try {
            store.appendMessage(chatId, { role: "assistant", content: error.message, provider: turnProvider, model: turnModel, error: true });
          } catch {
            // Chat may have been deleted while the backend was connecting. Report the backend error.
          }
        }
        toHttpError(error);
      }

      const encoder = new TextEncoder();
      let full = "";
      let saved = false;
      let closed = false;
      const replyProvider = turnProvider;
      const toolsUsed: string[] = [];
      let finishReason: string | null = null;

      const saveAssistant = (error?: boolean, fallback = "", finalFinishReason: string | null = finishReason) => {
        if (saved) return null;
        saved = true;
        try {
          return store.appendMessage(chatId, {
            role: "assistant",
            content: full || fallback,
            provider: replyProvider,
            model: turnModel,
            error: error === true,
            toolsUsed: error === true ? undefined : toolsUsed,
            finishReason: error === true ? undefined : finalFinishReason,
          });
        } catch {
          return null;
        }
      };

      const turns = history;
      const readable = new ReadableStream<Uint8Array>({
        async start(streamController) {
          const send = (event: Record<string, unknown>): void => {
            if (closed) return;
            try {
              streamController.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
            } catch {
              closed = true;
            }
          };
          try {
            let events = firstEvents;
            for (let step = 0; ; step += 1) {
              let calls: ChatToolCall[] = [];
              let roundText = "";
              let roundFinish: string | null = null;
              for await (const event of events) {
                if (closed) break;
                if (event.type === "delta") {
                  if (roundText === "" && full && !/\s$/.test(full)) full += "\n";
                  full += event.content;
                  roundText += event.content;
                  send({ type: "delta", content: event.content });
                } else if (event.type === "tool_calls") {
                  calls = event.calls;
                } else if (event.type === "done") {
                  roundFinish = event.finishReason;
                }
              }
              finishReason = roundFinish;
              if (closed) break;

              if (calls.length > 0 && workspace && tools) {
                if (step >= settings.maxSteps) {
                  send({
                    type: "notice",
                    message: `Stopped after ${settings.maxSteps} workspace tool steps. Send another message to continue.`,
                  });
                  break;
                }
                const toolTurns: BackendTurn[] = [];
                for (const call of calls) {
                  const result = executeWorkspaceTool(workspace, call.name, call.arguments);
                  toolsUsed.push(result.summary);
                  send({ type: "tool", name: call.name, summary: result.summary, ok: result.ok });
                  toolTurns.push({ role: "tool", content: result.content, toolCallId: call.id, toolName: call.name });
                }
                turns.push({ role: "assistant", content: roundText, toolCalls: calls }, ...toolTurns);
                events = await streamChatRound(turnProvider, turnModel, turns, roundOptions);
                continue;
              }
              break;
            }

            if (!closed) {
              const result = saveAssistant(false);
              if (finishReason === "length" || finishReason === "max_tokens") {
                send({
                  type: "notice",
                  message: "The reply stopped at the token limit. Raise Max tokens in Chat settings or ask the model to continue.",
                });
              }
              send({
                type: "done",
                message: result?.message ?? null,
                chat: result ? summarizeChat(result.chat) : null,
                finishReason,
              });
            } else if (full) {
              saveAssistant();
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (controller.signal.aborted) {
              // The user pressed Stop: keep the partial reply that arrived.
              if (full) saveAssistant();
            } else if (!closed) {
              saveAssistant(true, message);
              send({ type: "error", error: message });
            } else if (full) {
              saveAssistant();
            }
          } finally {
            closed = true;
            outerSignal?.removeEventListener("abort", onOuterAbort);
            release();
            try {
              streamController.close();
            } catch {
              // already closed
            }
          }
        },
        cancel() {
          closed = true;
          controller.abort();
          release();
        },
      });

      return new Response(readable, {
        status: 200,
        headers: {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Accel-Buffering": "no",
          "X-Content-Type-Options": "nosniff",
        },
      });
    },
  },
];
