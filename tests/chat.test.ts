import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { isEmbeddingModel, listChatBackends, normalizeOpenAiUrl, openAiEndpoint } from "../src/chat/backends.ts";
import { resetChatStoreForTests } from "../src/chat/store.ts";
import { getConfig, resetConfigCache } from "../src/core/config.ts";

const originalEnv = {
  HYDRA_DATA_DIR: process.env.HYDRA_DATA_DIR,
  HYDRA_IN_DOCKER: process.env.HYDRA_IN_DOCKER,
  HYDRA_OLLAMA_URL: process.env.HYDRA_OLLAMA_URL,
  HYDRA_LLAMACPP_URL: process.env.HYDRA_LLAMACPP_URL,
  HYDRA_OPENROUTER_URL: process.env.HYDRA_OPENROUTER_URL,
  HYDRA_FREELLMAPI_URL: process.env.HYDRA_FREELLMAPI_URL,
  HYDRA_ANTHROPIC_URL: process.env.HYDRA_ANTHROPIC_URL,
  HYDRA_OPENAI_URL: process.env.HYDRA_OPENAI_URL,
  HYDRA_HOST_OS: process.env.HYDRA_HOST_OS,
};

let tempDir = "";
let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
let ollamaMock: ReturnType<typeof Bun.serve>;
let openAiMock: ReturnType<typeof Bun.serve>;
const ollamaRequests: any[] = [];
const openAiRequests: any[] = [];

function restoreEnv(): void {
  for (const key of Object.keys(originalEnv) as Array<keyof typeof originalEnv>) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

beforeAll(() => {
  ollamaMock = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/tags") {
        return Response.json({
          models: [
            { name: "qwen3:8b", size: 1234, details: { parameter_size: "8.2B", quantization_level: "Q4_K_M" } },
            { name: "llama3.2:3b", size: 999 },
            { name: "embeddinggemma:latest", size: 500 },
            { name: "nomic-embed-text:latest", size: 400 },
            { name: "bge-m3:latest", size: 450 },
          ],
        });
      }
      if (url.pathname === "/api/chat" && req.method === "POST") {
        const body = (await req.json()) as any;
        ollamaRequests.push(body);
        if (body.model === "missing") return Response.json({ error: "model 'missing' not found" }, { status: 404 });
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            const send = (event: unknown) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
            if (body.model === "boom") {
              send({ message: { role: "assistant", content: "partial" }, done: false });
              send({ error: "kaboom" });
              controller.close();
              return;
            }
            if (body.model === "slow") {
              send({ message: { role: "assistant", content: "slow start " }, done: false });
              await Bun.sleep(1500);
              try {
                send({ message: { role: "assistant", content: "end" }, done: true });
                controller.close();
              } catch {
                // client stopped
              }
              return;
            }
            send({ message: { role: "assistant", content: "Hello" }, done: false });
            send({ message: { role: "assistant", content: " from Ollama" }, done: false });
            send({ message: { role: "assistant", content: "" }, done: true });
            controller.close();
          },
        });
        return new Response(stream, { headers: { "Content-Type": "application/x-ndjson" } });
      }
      return new Response("not found", { status: 404 });
    },
  });

  openAiMock = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") {
        return Response.json({ object: "list", data: [{ id: "local-gguf", object: "model" }] });
      }
      if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
        const body = (await req.json()) as any;
        openAiRequests.push(body);
        if (body.model === "missing") return Response.json({ error: { message: "model not loaded" } }, { status: 404 });
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const send = (text: string) => controller.enqueue(encoder.encode(text));
            send(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hi " } }] })}\n\n`);
            send(`data: ${JSON.stringify({ choices: [{ delta: { content: "from llama.cpp" } }] })}\n\n`);
            send("data: [DONE]\n\n");
            controller.close();
          },
        });
        return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    },
  });

  tempDir = mkdtempSync(join(tmpdir(), "hydra-chat-test-"));
  process.env.HYDRA_DATA_DIR = tempDir;
  process.env.HYDRA_IN_DOCKER = "0";
  process.env.HYDRA_OLLAMA_URL = `http://127.0.0.1:${ollamaMock.port}`;
  process.env.HYDRA_LLAMACPP_URL = `http://127.0.0.1:${openAiMock.port}`;
  // Keep online provider probes on the local mock server (no internet access in tests).
  process.env.HYDRA_OPENROUTER_URL = `http://127.0.0.1:${ollamaMock.port}/openrouter/v1`;
  process.env.HYDRA_FREELLMAPI_URL = `http://127.0.0.1:${ollamaMock.port}/freellmapi`;
  process.env.HYDRA_ANTHROPIC_URL = `http://127.0.0.1:${ollamaMock.port}/anthropic/v1`;
  process.env.HYDRA_OPENAI_URL = `http://127.0.0.1:${ollamaMock.port}/openai/v1`;
  delete process.env.HYDRA_HOST_OS;
  resetConfigCache();
  resetChatStoreForTests();

  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: createApp(),
    maxRequestBodySize: 1024 * 1024,
  });
  baseUrl = `http://127.0.0.1:${server.port}`;
});

beforeEach(() => {
  ollamaRequests.length = 0;
  openAiRequests.length = 0;
  for (const name of ["chats.json", "config.json"]) rmSync(join(tempDir, name), { force: true });
  resetConfigCache();
  resetChatStoreForTests();
  process.env.HYDRA_OLLAMA_URL = `http://127.0.0.1:${ollamaMock.port}`;
  process.env.HYDRA_LLAMACPP_URL = `http://127.0.0.1:${openAiMock.port}`;
  process.env.HYDRA_OPENROUTER_URL = `http://127.0.0.1:${ollamaMock.port}/openrouter/v1`;
  process.env.HYDRA_FREELLMAPI_URL = `http://127.0.0.1:${ollamaMock.port}/freellmapi`;
  process.env.HYDRA_ANTHROPIC_URL = `http://127.0.0.1:${ollamaMock.port}/anthropic/v1`;
  process.env.HYDRA_OPENAI_URL = `http://127.0.0.1:${ollamaMock.port}/openai/v1`;
});

afterAll(() => {
  server.stop(true);
  ollamaMock.stop(true);
  openAiMock.stop(true);
  resetChatStoreForTests();
  resetConfigCache();
  restoreEnv();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

async function getJson(path: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${path}`);
  return { status: response.status, body: await response.json() };
}

async function sendJson(method: string, path: string, body: unknown): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

function parseNdjson(text: string): any[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function sendChatMessage(chatId: string, body: unknown): Promise<{ status: number; response: Response; events: any[] }> {
  const response = await fetch(`${baseUrl}/api/chats/${chatId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const status = response.status;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("ndjson")) {
    return { status, response, events: [] };
  }
  return { status, response, events: parseNdjson(await response.text()) };
}

async function createChat(body: unknown = {}): Promise<any> {
  const created = await sendJson("POST", "/api/chats", body);
  expect(created.status).toBe(201);
  return created.body.chat;
}

describe("chat backend helpers", () => {
  test("URL normalization and OpenAI endpoint building", () => {
    expect(normalizeOpenAiUrl("http://127.0.0.1:8081/")).toBe("http://127.0.0.1:8081");
    expect(normalizeOpenAiUrl(" http://127.0.0.1:1234/v1/ ")).toBe("http://127.0.0.1:1234/v1");
    expect(normalizeOpenAiUrl("https://host.local:9443/prefix/")).toBe("https://host.local:9443/prefix");
    expect(normalizeOpenAiUrl("ftp://127.0.0.1")).toBeNull();
    expect(normalizeOpenAiUrl("http://user:pass@127.0.0.1:8081")).toBeNull();
    expect(normalizeOpenAiUrl("http://127.0.0.1:8081/?x=1")).toBeNull();
    expect(normalizeOpenAiUrl("http://127.0.0.1:8081/#frag")).toBeNull();
    expect(normalizeOpenAiUrl("not a url")).toBeNull();
    expect(normalizeOpenAiUrl("")).toBeNull();
    expect(normalizeOpenAiUrl(42)).toBeNull();
    expect(openAiEndpoint("http://127.0.0.1:1234/v1", "chat/completions")).toBe("http://127.0.0.1:1234/v1/chat/completions");
    expect(openAiEndpoint("http://127.0.0.1:8081", "models")).toBe("http://127.0.0.1:8081/v1/models");
    expect(openAiEndpoint("http://127.0.0.1:8081/custom/", "models")).toBe("http://127.0.0.1:8081/custom/v1/models");
    expect(isEmbeddingModel("embeddinggemma:latest")).toBe(true);
    expect(isEmbeddingModel("nomic-embed-text:latest")).toBe(true);
    expect(isEmbeddingModel("library/bge-m3:latest")).toBe(true);
    expect(isEmbeddingModel("mxbai-embed-large")).toBe(true);
    expect(isEmbeddingModel("qwen3:8b")).toBe(false);
    expect(isEmbeddingModel("llama3.2:3b")).toBe(false);
    expect(isEmbeddingModel("gemma4:12b")).toBe(false);
  });

  test("lists models from Ollama and an OpenAI-compatible server", async () => {
    const { status, body } = await getJson("/api/chat/models");
    expect(status).toBe(200);
    expect(body.ollamaUrl).toBe(`http://127.0.0.1:${ollamaMock.port}`);
    expect(body.llamacppUrl).toBe(`http://127.0.0.1:${openAiMock.port}`);
    expect(body.backends.map((item: any) => item.id)).toEqual([
      "ollama",
      "llamacpp",
      "openrouter",
      "freellmapi",
      "anthropic",
      "openai",
    ]);
    for (const id of ["anthropic", "openai"]) {
      const online = body.backends.find((item: any) => item.id === id);
      expect(online.reachable).toBe(false);
      expect(online.error).toContain("in Online");
    }
    const ollama = body.backends.find((item: any) => item.id === "ollama");
    expect(ollama.reachable).toBe(true);
    expect(ollama.error).toBeNull();
    // Embedding-only models are left out of the chat picker.
    expect(ollama.models).toEqual([
      { id: "llama3.2:3b", label: "llama3.2:3b", sizeBytes: 999, meta: null },
      { id: "qwen3:8b", label: "qwen3:8b", sizeBytes: 1234, meta: "8.2B · Q4_K_M" },
    ]);
    const llamacpp = body.backends.find((item: any) => item.id === "llamacpp");
    expect(llamacpp.reachable).toBe(true);
    expect(llamacpp.models).toEqual([{ id: "local-gguf", label: "local-gguf", sizeBytes: null, meta: null }]);
  });

  test("reports unreachable backends without throwing", async () => {
    const failingFetch = (async () => {
      throw new TypeError("connect failed");
    }) as unknown as typeof fetch;
    const down = await listChatBackends(getConfig(), { fetchImpl: failingFetch, timeoutMs: 100 });
    for (const backend of down.backends) {
      expect(backend.reachable).toBe(false);
      expect(backend.models).toEqual([]);
      if (backend.id === "anthropic" || backend.id === "openai") expect(backend.error).toContain("in Online");
      else expect(backend.error).toContain("Could not reach");
    }

    const errorFetch = (async () => new Response("bad gateway", { status: 502 })) as unknown as typeof fetch;
    const broken = await listChatBackends(getConfig(), { fetchImpl: errorFetch, timeoutMs: 100 });
    for (const backend of broken.backends) {
      expect(backend.reachable).toBe(false);
      if (backend.id === "anthropic" || backend.id === "openai") expect(backend.error).toContain("in Online");
      else expect(backend.error).toContain("HTTP 502");
    }
  });
});

describe("chat CRUD", () => {
  test("creates, renames, lists and deletes chats", async () => {
    const first = await createChat({});
    expect(first.title).toBe("New chat");
    expect(first.provider).toBeNull();
    expect(first.model).toBeNull();
    expect(first.messages).toEqual([]);
    expect(typeof first.id).toBe("string");

    const second = await createChat({ title: "Work chat", provider: "ollama", model: "qwen3:8b" });
    expect(second.title).toBe("Work chat");
    expect(second.provider).toBe("ollama");
    expect(second.model).toBe("qwen3:8b");

    const renamed = await sendJson("PATCH", `/api/chats/${first.id}`, { title: "  My   notes  " });
    expect(renamed.status).toBe(200);
    expect(renamed.body.chat.title).toBe("My notes");

    const listed = await getJson("/api/chats");
    expect(listed.status).toBe(200);
    expect(listed.body.chats).toHaveLength(2);
    const ids = listed.body.chats.map((chat: any) => chat.id);
    expect(ids).toContain(first.id);
    expect(ids).toContain(second.id);
    const summary = listed.body.chats.find((chat: any) => chat.id === second.id);
    expect(summary.model).toBe("qwen3:8b");
    expect(summary.messageCount).toBe(0);

    const removed = await sendJson("DELETE", `/api/chats/${first.id}`, {});
    expect(removed.status).toBe(200);
    expect(removed.body.ok).toBe(true);
    expect((await getJson(`/api/chats/${first.id}`)).status).toBe(404);
    expect((await javaDelete(`/api/chats/${first.id}`)).status).toBe(404);
    expect((await getJson("/api/chats")).body.chats).toHaveLength(1);
    expect(existsSync(join(tempDir, "chats.json"))).toBe(true);
  });

  test("rejects bad chat input", async () => {
    const chat = await createChat({});
    expect((await sendJson("POST", "/api/chats", { provider: "unknown" })).status).toBe(400);
    expect((await sendJson("POST", "/api/chats", { model: "" })).status).toBe(400);
    expect((await sendJson("POST", "/api/chats", { title: "   " })).status).toBe(400);
    expect((await sendJson("POST", "/api/chats", { extra: 1 })).status).toBe(400);
    expect((await sendJson("POST", "/api/chats", "not json")).status).toBe(400);
    expect((await sendJson("PATCH", `/api/chats/${chat.id}`, { title: "" })).status).toBe(400);
    expect((await sendJson("PATCH", `/api/chats/${chat.id}`, { title: "x".repeat(81) })).status).toBe(400);
    expect((await sendJson("PATCH", `/api/chats/${chat.id}`, { provider: "bogus" })).status).toBe(400);
    expect((await sendJson("PATCH", `/api/chats/${chat.id}`, { model: "bad\nmodel" })).status).toBe(400);
    expect((await sendJson("PATCH", `/api/chats/${chat.id}`, {})).status).toBe(400);
    expect((await sendJson("PATCH", `/api/chats/${chat.id}`, { nope: true })).status).toBe(400);
    expect((await getJson("/api/chats/does-not-exist")).status).toBe(404);
    expect((await sendJson("PATCH", "/api/chats/does-not-exist", { title: "x" })).status).toBe(404);
  });
});

async function javaDelete(path: string): Promise<Response> {
  return fetch(`${baseUrl}${path}`, { method: "DELETE" });
}

describe("per-chat model memory and streaming", () => {
  test("each chat remembers its last model and reloads history", async () => {
    const chatA = await createChat({});
    const chatB = await createChat({});

    const first = await sendChatMessage(chatA.id, {
      content: "  What is Hydra?  ",
      provider: "ollama",
      model: "qwen3:8b",
    });
    expect(first.status).toBe(200);
    expect(first.response.headers.get("content-type")).toContain("application/x-ndjson");
    expect(first.events.filter((event) => event.type === "delta").map((event) => event.content)).toEqual(["Hello", " from Ollama"]);
    const doneA = first.events.find((event) => event.type === "done");
    expect(doneA).toBeTruthy();
    expect(doneA.message.role).toBe("assistant");
    expect(doneA.message.content).toBe("Hello from Ollama");
    expect(doneA.chat.title).toBe("What is Hydra?");
    expect(doneA.chat.model).toBe("qwen3:8b");

    expect(ollamaRequests).toHaveLength(1);
    expect(ollamaRequests[0].model).toBe("qwen3:8b");
    expect(ollamaRequests[0].stream).toBe(true);
    expect(ollamaRequests[0].messages).toEqual([{ role: "user", content: "What is Hydra?" }]);

    const afterA = (await getJson(`/api/chats/${chatA.id}`)).body.chat;
    expect(afterA.title).toBe("What is Hydra?");
    expect(afterA.provider).toBe("ollama");
    expect(afterA.model).toBe("qwen3:8b");
    expect(afterA.messages).toHaveLength(2);
    expect(afterA.messages[0]).toMatchObject({ role: "user", content: "What is Hydra?" });
    expect(afterA.messages[1]).toMatchObject({
      role: "assistant",
      content: "Hello from Ollama",
      provider: "ollama",
      model: "qwen3:8b",
    });

    const firstB = await sendChatMessage(chatB.id, {
      content: "Hi local",
      provider: "llamacpp",
      model: "local-gguf",
    });
    expect(firstB.status).toBe(200);
    expect(firstB.events.filter((event) => event.type === "delta").map((event) => event.content)).toEqual(["Hi ", "from llama.cpp"]);
    expect(firstB.events.some((event) => event.type === "done")).toBe(true);
    expect(openAiRequests).toHaveLength(1);
    expect(openAiRequests[0]).toMatchObject({
      model: "local-gguf",
      stream: true,
      messages: [{ role: "user", content: "Hi local" }],
    });
    const afterB = (await getJson(`/api/chats/${chatB.id}`)).body.chat;
    expect(afterB.provider).toBe("llamacpp");
    expect(afterB.model).toBe("local-gguf");
    expect(afterB.messages[1].content).toBe("Hi from llama.cpp");

    // Second message in chat A uses chat A's remembered model and full history.
    const secondA = await sendChatMessage(chatA.id, { content: "Tell me more." });
    expect(secondA.status).toBe(200);
    expect(ollamaRequests).toHaveLength(2);
    expect(ollamaRequests[1].model).toBe("qwen3:8b");
    expect(ollamaRequests[1].messages).toEqual([
      { role: "user", content: "What is Hydra?" },
      { role: "assistant", content: "Hello from Ollama" },
      { role: "user", content: "Tell me more." },
    ]);

    // Chat B still has its own model.
    expect((await getJson(`/api/chats/${chatB.id}`)).body.chat.model).toBe("local-gguf");
    expect((await getJson(`/api/chats/${chatA.id}`)).body.chat.messages).toHaveLength(4);

    const listed = (await getJson("/api/chats")).body.chats;
    expect(listed[0].id).toBe(chatA.id);
    expect(listed.find((chat: any) => chat.id === chatB.id).model).toBe("local-gguf");

    // Chats survive a reload from disk.
    expect(existsSync(join(tempDir, "chats.json"))).toBe(true);
    const raw = JSON.parse(readFileSync(join(tempDir, "chats.json"), "utf8"));
    expect(raw.chats).toHaveLength(2);
    resetChatStoreForTests();
    const reloaded = (await getJson(`/api/chats/${chatA.id}`)).body.chat;
    expect(reloaded.messages).toHaveLength(4);
    expect(reloaded.model).toBe("qwen3:8b");
    expect((await getJson(`/api/chats/${chatB.id}`)).body.chat.model).toBe("local-gguf");

    // Pick another model for chat B without sending a message yet.
    const switched = await sendJson("PATCH", `/api/chats/${chatB.id}`, { provider: "ollama", model: "llama3.2:3b" });
    expect(switched.status).toBe(200);
    expect(switched.body.chat.model).toBe("llama3.2:3b");
    const thirdB = await sendChatMessage(chatB.id, { content: "Now on Ollama" });
    expect(thirdB.status).toBe(200);
    expect(ollamaRequests).toHaveLength(3);
    expect(ollamaRequests[2].model).toBe("llama3.2:3b");
    expect(ollamaRequests[2].messages).toEqual([
      { role: "user", content: "Hi local" },
      { role: "assistant", content: "Hi from llama.cpp" },
      { role: "user", content: "Now on Ollama" },
    ]);
  });

  test("sending with a new provider and model updates the chat's last model", async () => {
    const chat = await createChat({});
    const sent = await sendChatMessage(chat.id, { content: "Switch it up", provider: "llamacpp", model: "local-gguf" });
    expect(sent.status).toBe(200);
    expect((await getJson(`/api/chats/${chat.id}`)).body.chat).toMatchObject({ provider: "llamacpp", model: "local-gguf" });
  });

  test("auto-title is short and clean", async () => {
    const chat = await createChat({});
    const long = "Please explain how local language models work on my computer in great detail";
    await sendChatMessage(chat.id, { content: long, provider: "ollama", model: "qwen3:8b" });
    const stored = (await getJson(`/api/chats/${chat.id}`)).body.chat;
    expect(stored.title.length).toBeLessThanOrEqual(48);
    expect(stored.title.endsWith("…")).toBe(true);
    expect(stored.title.startsWith("Please explain how local")).toBe(true);

    // A user title is kept when the first message is sent.
    const titled = await createChat({ title: "Keep me" });
    await sendChatMessage(titled.id, { content: "Hello", provider: "ollama", model: "qwen3:8b" });
    expect((await getJson(`/api/chats/${titled.id}`)).body.chat.title).toBe("Keep me");
  });

  test("rejects bad message input before saving anything", async () => {
    const chat = await createChat({});
    expect((await sendChatMessage(chat.id, { content: "   " })).status).toBe(400);
    const noModel = await sendChatMessage(chat.id, { content: "Hello" });
    expect(noModel.status).toBe(400);
    expect((await noModel.response.json()).error).toContain("Pick a model");
    expect((await getJson(`/api/chats/${chat.id}`)).body.chat.messages).toHaveLength(0);

    expect((await sendChatMessage(chat.id, { content: "Hi", provider: "bogus", model: "x" })).status).toBe(400);
    expect((await sendChatMessage(chat.id, { content: "Hi", provider: "ollama", model: "" })).status).toBe(400);
    expect((await sendChatMessage(chat.id, { content: "Hi", provider: "ollama", model: "x", extra: 1 })).status).toBe(400);
    expect((await sendChatMessage(chat.id, { content: "x".repeat(32_001), provider: "ollama", model: "x" })).status).toBe(400);
    expect((await sendChatMessage("nope", { content: "Hi", provider: "ollama", model: "x" })).status).toBe(404);
    expect((await getJson(`/api/chats/${chat.id}`)).body.chat.messages).toHaveLength(0);
  });

  test("backend errors are saved as error notices and left out of model history", async () => {
    const chat = await createChat({});
    const missing = await sendChatMessage(chat.id, { content: "Hello", provider: "ollama", model: "missing" });
    expect(missing.status).toBe(404);
    const errorBody = await missing.response.json();
    expect(errorBody.error).toContain("not found in Ollama");

    const afterError = (await getJson(`/api/chats/${chat.id}`)).body.chat;
    expect(afterError.messages).toHaveLength(2);
    expect(afterError.messages[0]).toMatchObject({ role: "user", content: "Hello" });
    expect(afterError.messages[1]).toMatchObject({ role: "assistant", error: true, provider: "ollama", model: "missing" });
    expect(afterError.messages[1].content).toContain("not found in Ollama");

    const missingOpenAi = await sendChatMessage(chat.id, { content: "Try local", provider: "llamacpp", model: "missing" });
    expect(missingOpenAi.status).toBe(404);
    expect((await missingOpenAi.response.json()).error).toContain("was not found");

    expect((await getJson(`/api/chats/${chat.id}`)).body.chat.messages).toHaveLength(4);

    // Error notices must not be sent back to the model.
    const retry = await sendChatMessage(chat.id, { content: "Try again", provider: "ollama", model: "qwen3:8b" });
    expect(retry.status).toBe(200);
    expect(ollamaRequests).toHaveLength(2);
    expect(ollamaRequests[1].messages).toEqual([
      { role: "user", content: "Hello" },
      { role: "user", content: "Try local" },
      { role: "user", content: "Try again" },
    ]);
    const final = (await getJson(`/api/chats/${chat.id}`)).body.chat;
    expect(final.messages).toHaveLength(6);
    expect(final.messages[5]).toMatchObject({ role: "assistant", content: "Hello from Ollama" });
    expect(final.messages[5].error).toBeUndefined();
  });

  test("mid-stream backend error reports an error event and saves a notice", async () => {
    const chat = await createChat({});
    const boom = await sendChatMessage(chat.id, { content: "Go", provider: "ollama", model: "boom" });
    expect(boom.status).toBe(200);
    expect(boom.events.filter((event) => event.type === "delta").map((event) => event.content)).toEqual(["partial"]);
    const errorEvent = boom.events.find((event) => event.type === "error");
    expect(errorEvent).toBeTruthy();
    expect(errorEvent.error).toContain("kaboom");
    expect(boom.events.some((event) => event.type === "done")).toBe(false);

    const stored = (await getJson(`/api/chats/${chat.id}`)).body.chat;
    expect(stored.messages).toHaveLength(2);
    expect(stored.messages[1]).toMatchObject({ role: "assistant", error: true, content: "partial" });
  });

  test("stop keeps the partial reply", async () => {
    const chat = await createChat({});
    const response = await fetch(`${baseUrl}/api/chats/${chat.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Slow please", provider: "ollama", model: "slow" }),
    });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("slow start")) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    expect(text).toContain("slow start");
    await reader.cancel();

    let stored: any = null;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      stored = (await getJson(`/api/chats/${chat.id}`)).body.chat;
      if (stored.messages.length >= 2) break;
      await Bun.sleep(25);
    }
    expect(stored.messages).toHaveLength(2);
    expect(stored.messages[1]).toMatchObject({ role: "assistant", content: "slow start " });
    expect(stored.messages[1].error).toBeUndefined();
  });
});

describe("chat server settings", () => {
  test("saves and resets the llama.cpp server URL", async () => {
    const invalid = await sendJson("PUT", "/api/chat/settings", { llamacppUrl: "ftp://bad" });
    expect(invalid.status).toBe(400);
    expect((await sendJson("PUT", "/api/chat/settings", { other: "x" })).status).toBe(400);
    expect((await sendJson("PUT", "/api/chat/settings", { llamacppUrl: 42 })).status).toBe(400);

    delete process.env.HYDRA_LLAMACPP_URL;
    try {
      const saved = await sendJson("PUT", "/api/chat/settings", { llamacppUrl: "http://127.0.0.1:9999/v1/" });
      expect(saved.status).toBe(200);
      expect(saved.body.llamacppUrl).toBe("http://127.0.0.1:9999/v1");
      expect(saved.body.effectiveLlamacppUrl).toBe("http://127.0.0.1:9999/v1");
      expect(saved.body.llamacppUrlSource).toBe("config");

      const models = await getJson("/api/chat/models");
      expect(models.body.llamacppUrl).toBe("http://127.0.0.1:9999/v1");
      expect(models.body.llamacppUrlSource).toBe("config");

      // The setting is saved in config.json and survives a cache reset.
      const config = JSON.parse(readFileSync(join(tempDir, "config.json"), "utf8"));
      expect(config.providerOptions.llamacpp.url).toBe("http://127.0.0.1:9999/v1");
      resetConfigCache();

      const reset = await sendJson("PUT", "/api/chat/settings", { llamacppUrl: "" });
      expect(reset.status).toBe(200);
      expect(reset.body.llamacppUrl).toBeNull();
      expect(reset.body.effectiveLlamacppUrl).toBe("http://127.0.0.1:8081");
      expect(reset.body.llamacppUrlSource).toBe("default");
    } finally {
      process.env.HYDRA_LLAMACPP_URL = `http://127.0.0.1:${openAiMock.port}`;
    }
  });
});
