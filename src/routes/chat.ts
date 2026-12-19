import {
  ChatBackendError,
  listChatBackends,
  llamacppUrlSource,
  normalizeOpenAiUrl,
  openChatStream,
  resolveLlamacppUrl,
  type ChatTurn,
} from "../chat/backends.ts";
import {
  ChatStoreError,
  assertChatProvider,
  getChatStore,
  summarizeChat,
  validateChatModel,
  validateUserContent,
  type ChatProvider,
} from "../chat/store.ts";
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

const HISTORY_LIMIT = 40;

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
      const record = await readObjectBody(req, ["llamacppUrl"]);
      if (!("llamacppUrl" in record)) throw new HttpError("llamacppUrl is required. Send an empty string to reset it.", 400);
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
      return json({
        ok: true,
        llamacppUrl: raw ? normalizeOpenAiUrl(raw) : null,
        effectiveLlamacppUrl: resolveLlamacppUrl(getConfig()),
        llamacppUrlSource: llamacppUrlSource(),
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
      const record = await readObjectBody(req, ["title", "provider", "model"]);
      try {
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
      const record = await readObjectBody(req, ["title", "provider", "model"]);
      try {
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
        getChatStore().remove(params.id ?? "");
        return json({ ok: true, id: params.id });
      } catch (error) {
        toHttpError(error);
      }
    },
  },
  {
    method: "POST",
    path: "/api/chats/:id/messages",
    handler: async ({ req, params }) => {
      const store = getChatStore();
      const chatId = params.id ?? "";
      if (!store.get(chatId)) throw new HttpError("Chat not found.", 404);
      const record = await readObjectBody(req, ["content", "provider", "model"]);

      let content: string;
      let provider: ChatProvider | null;
      let model: string | null;
      try {
        content = validateUserContent(record.content);
        provider = record.provider !== undefined ? assertChatProvider(record.provider) : store.get(chatId)!.provider;
        model = record.model !== undefined ? validateChatModel(record.model) : store.get(chatId)!.model;
      } catch (error) {
        toHttpError(error);
      }
      if (!provider || !model) {
        throw new HttpError("Pick a model before you send a message.", 400);
      }

      let history: ChatTurn[];
      try {
        store.appendMessage(chatId, { role: "user", content });
        store.setLastModel(chatId, provider, model);
        const current = store.get(chatId)!;
        history = current.messages
          .filter((message) => !message.error && message.content.trim().length > 0)
          .slice(-HISTORY_LIMIT)
          .map((message) => ({ role: message.role, content: message.content }));
      } catch (error) {
        toHttpError(error);
      }

      const controller = new AbortController();
      const outerSignal = req.signal;
      const onOuterAbort = () => controller.abort();
      if (outerSignal) {
        if (outerSignal.aborted) controller.abort();
        else outerSignal.addEventListener("abort", onOuterAbort, { once: true });
      }

      let deltas: AsyncIterable<string>;
      try {
        deltas = await openChatStream(provider, model, history, { signal: controller.signal });
      } catch (error) {
        outerSignal?.removeEventListener("abort", onOuterAbort);
        if (error instanceof ChatBackendError && error.status !== 400 && error.status !== 499) {
          try {
            store.appendMessage(chatId, { role: "assistant", content: error.message, provider, model, error: true });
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
      const replyProvider = provider;

      const saveAssistant = (error?: boolean, fallback = "") => {
        if (saved) return null;
        saved = true;
        try {
          return store.appendMessage(chatId, {
            role: "assistant",
            content: full || fallback,
            provider: replyProvider,
            model,
            error: error === true,
          });
        } catch {
          return null;
        }
      };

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
            for await (const delta of deltas) {
              if (closed) break;
              full += delta;
              send({ type: "delta", content: delta });
            }
            if (!closed) {
              const result = saveAssistant(false, full ? "" : "(The model returned an empty reply.)");
              send({
                type: "done",
                message: result?.message ?? null,
                chat: result ? summarizeChat(result.chat) : null,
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
