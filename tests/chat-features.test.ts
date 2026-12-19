import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { buildBackendTurns } from "../src/routes/chat.ts";
import { estimateChatTokens, estimateTokens } from "../src/chat/tokens.ts";
import {
  DEFAULT_CHAT_SETTINGS,
  applyChatSettingsPatch,
  getChatStore,
  resetChatStoreForTests,
} from "../src/chat/store.ts";
import {
  executeWorkspaceTool,
  isWorkspaceFolder,
  isPathInside,
  listWorkspace,
  readWorkspaceFile,
  writeWorkspaceFile,
} from "../src/chat/workspace.ts";
import { ollamaOptionsFromSettings, openAiParamsFromSettings } from "../src/chat/backends.ts";
import { getConfig, resetConfigCache } from "../src/core/config.ts";

const originalEnv = {
  HYDRA_DATA_DIR: process.env.HYDRA_DATA_DIR,
  HYDRA_IN_DOCKER: process.env.HYDRA_IN_DOCKER,
  HYDRA_OLLAMA_URL: process.env.HYDRA_OLLAMA_URL,
  HYDRA_LLAMACPP_URL: process.env.HYDRA_LLAMACPP_URL,
  HYDRA_HOST_OS: process.env.HYDRA_HOST_OS,
};

let tempDir = "";
let workspaceDir = "";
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
        return Response.json({ models: [{ name: "qwen3:8b", size: 1234 }, { name: "tools-model", size: 10 }] });
      }
      if (url.pathname === "/api/chat" && req.method === "POST") {
        const body = (await req.json()) as any;
        ollamaRequests.push(body);
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            const send = (event: unknown) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
            const first = body.messages?.[0];
            const last = body.messages?.[body.messages.length - 1];
            const isSummaryPrompt =
              first && first.role === "system" && typeof first.content === "string" && first.content.includes("compact summaries");
            if (isSummaryPrompt) {
              send({ message: { role: "assistant", content: "SUMMARY " }, done: false });
              send({ message: { role: "assistant", content: "TEXT" }, done: false });
              send({ message: { role: "assistant", content: "" }, done: true, done_reason: "stop" });
              controller.close();
              return;
            }
            if (body.model === "empty-length") {
              send({ message: { role: "assistant", content: "", thinking: "long silent thinking" }, done: true, done_reason: "length" });
              controller.close();
              return;
            }
            if (body.model === "slow") {
              send({ message: { role: "assistant", content: "slow start " }, done: false });
              await Bun.sleep(1200);
              try {
                send({ message: { role: "assistant", content: "end" }, done: true });
                controller.close();
              } catch {
                // client stopped
              }
              return;
            }
            if (body.model === "steps") {
              send({
                message: { role: "assistant", content: "", tool_calls: [{ function: { name: "workspace_list", arguments: { path: "" } } }] },
                done: false,
              });
              send({ message: { role: "assistant", content: "" }, done: true, done_reason: "stop" });
              controller.close();
              return;
            }
            if (body.model === "tools-model") {
              if (last && last.role === "tool") {
                send({ message: { role: "assistant", content: "Done " }, done: false });
                send({ message: { role: "assistant", content: "with tools." }, done: false });
                send({ message: { role: "assistant", content: "" }, done: true, done_reason: "stop" });
                controller.close();
                return;
              }
              send({
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    { function: { name: "workspace_write", arguments: { path: "notes/out.txt", content: "hello" } } },
                  ],
                },
                done: false,
              });
              send({ message: { role: "assistant", content: "" }, done: true, done_reason: "stop" });
              controller.close();
              return;
            }
            send({ message: { role: "assistant", content: "Hello" }, done: false });
            send({ message: { role: "assistant", content: " from Ollama" }, done: false });
            send({ message: { role: "assistant", content: "" }, done: true, done_reason: "stop" });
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
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hi from OpenAI" } }] })}\n\n`));
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        });
        return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    },
  });

  tempDir = mkdtempSync(join(tmpdir(), "hydra-chat-features-")).replace(/\\/g, "/");
  workspaceDir = `${tempDir}/workspace`;
  mkdirSync(workspaceDir, { recursive: true });
  process.env.HYDRA_DATA_DIR = tempDir;
  process.env.HYDRA_IN_DOCKER = "0";
  process.env.HYDRA_OLLAMA_URL = `http://127.0.0.1:${ollamaMock.port}`;
  process.env.HYDRA_LLAMACPP_URL = `http://127.0.0.1:${openAiMock.port}`;
  delete process.env.HYDRA_HOST_OS;
  resetConfigCache();
  resetChatStoreForTests();

  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: createApp(), maxRequestBodySize: 1024 * 1024 });
  baseUrl = `http://127.0.0.1:${server.port}`;
});

beforeEach(() => {
  ollamaRequests.length = 0;
  openAiRequests.length = 0;
  for (const name of ["chats.json", "config.json"]) rmSync(join(tempDir, name), { force: true });
  rmSync(workspaceDir, { recursive: true, force: true });
  mkdirSync(workspaceDir, { recursive: true });
  resetConfigCache();
  resetChatStoreForTests();
  process.env.HYDRA_OLLAMA_URL = `http://127.0.0.1:${ollamaMock.port}`;
  process.env.HYDRA_LLAMACPP_URL = `http://127.0.0.1:${openAiMock.port}`;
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
    body: JSON.stringify(body),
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
  if (!contentType.includes("ndjson")) return { status, response, events: [] };
  return { status, response, events: parseNdjson(await response.text()) };
}

async function createChat(body: unknown = {}): Promise<any> {
  const created = await sendJson("POST", "/api/chats", body);
  if (created.status !== 201) throw new Error(`createChat failed: ${created.status} ${JSON.stringify(created.body)}`);
  return created.body.chat;
}

describe("token estimates and settings helpers", () => {
  test("estimates tokens with a simple 4 characters per token rule", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("a")).toBe(1);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
    expect(estimateChatTokens([{ content: "abcd" }, { content: "abcdefgh" }])).toBe(3);
    expect(estimateChatTokens([{ content: "abcd", error: true }, { content: "abcdefgh" }])).toBe(2);
  });

  test("merges settings patches, rounds floats and rejects bad values", () => {
    const merged = applyChatSettingsPatch(DEFAULT_CHAT_SETTINGS, {
      temperature: 0.333,
      topP: 0.555,
      contextSize: 4096,
      maxSteps: 3,
      seed: 42,
    });
    expect(merged).toEqual({
      ...DEFAULT_CHAT_SETTINGS,
      temperature: 0.33,
      topP: 0.56,
      contextSize: 4096,
      maxSteps: 3,
      seed: 42,
    });
    expect(applyChatSettingsPatch(merged, { seed: null }).seed).toBeNull();
    const bad: unknown[] = [
      null,
      [],
      "x",
      { nope: 1 },
      { temperature: 2.1 },
      { temperature: Number.NaN },
      { topP: -0.1 },
      { topK: 201 },
      { topK: 4.5 },
      { maxTokens: 131073 },
      { contextSize: 511 },
      { contextSize: 131073 },
      { maxSteps: 0 },
      { maxSteps: 21 },
      { seed: -1 },
      { seed: 2147483648 },
      { systemPrompt: 5 },
      { systemPrompt: "x".repeat(8001) },
    ];
    for (const patch of bad) {
      expect(() => applyChatSettingsPatch(DEFAULT_CHAT_SETTINGS, patch)).toThrow();
    }
  });

  test("maps settings to Ollama and OpenAI request options", () => {
    expect(ollamaOptionsFromSettings(undefined)).toEqual({});
    expect(ollamaOptionsFromSettings({})).toEqual({});
    expect(ollamaOptionsFromSettings({ topK: 0, maxTokens: 0, contextSize: 4096, temperature: 0.2 })).toEqual({
      temperature: 0.2,
      num_ctx: 4096,
    });
    expect(
      ollamaOptionsFromSettings({
        temperature: 0.2,
        topP: 0.5,
        topK: 10,
        maxTokens: 128,
        contextSize: 4096,
        seed: 7,
      }),
    ).toEqual({ temperature: 0.2, top_p: 0.5, top_k: 10, num_predict: 128, num_ctx: 4096, seed: 7 });

    expect(openAiParamsFromSettings(undefined)).toEqual({});
    expect(openAiParamsFromSettings({ temperature: 0.1, topP: 0.8, topK: 5, maxTokens: 64, contextSize: 4096, seed: 9 })).toEqual({
      temperature: 0.1,
      top_p: 0.8,
      max_tokens: 64,
      seed: 9,
    });
    expect(openAiParamsFromSettings({ maxTokens: 0, seed: null })).toEqual({});
  });
});

describe("workspace tools", () => {
  test("writes, reads and lists files inside the workspace", () => {
    const root = workspaceDir;
    const write = executeWorkspaceTool(root, "workspace_write", { path: "notes/todo.txt", content: "line one\nline two" });
    expect(write.ok).toBe(true);
    expect(write.summary).toContain("write notes/todo.txt");
    expect(readFileSync(join(root, "notes/todo.txt"), "utf8")).toBe("line one\nline two");

    const read = executeWorkspaceTool(root, "workspace_read", JSON.stringify({ path: "notes\\todo.txt" }));
    expect(read.ok).toBe(true);
    expect(read.content).toBe("line one\nline two");
    expect(read.summary).toContain("read notes/todo.txt");

    const list = executeWorkspaceTool(root, "workspace_list", { path: "" });
    expect(list.ok).toBe(true);
    expect(list.content).toContain("dir   notes/");
    const inner = listWorkspace(root, "notes");
    expect(inner.path).toBe("notes");
    expect(inner.entries[0]).toMatchObject({ name: "todo.txt", type: "file", sizeBytes: 17 });

    const overwrite = writeWorkspaceFile(root, "notes/todo.txt", "new");
    expect(overwrite.bytes).toBe(3);
    expect(readWorkspaceFile(root, "notes/todo.txt").text).toBe("new");
    expect(isWorkspaceFolder(root)).toBe(true);
    expect(isWorkspaceFolder(join(root, "notes/todo.txt"))).toBe(false);
    expect(isWorkspaceFolder(join(root, "missing"))).toBe(false);
  });

  test("keeps every path inside the workspace", () => {
    const root = workspaceDir;
    const outside = `${tempDir}/outside.txt`;
    writeFileSync(outside, "secret outside file");
    const attempts: Array<[string, unknown]> = [
      ["workspace_read", { path: "../outside.txt" }],
      ["workspace_read", { path: "/etc/passwd" }],
      ["workspace_read", { path: root + "/../outside.txt" }],
      ["workspace_read", { path: "C:\\Windows\\win.ini" }],
      ["workspace_write", { path: "../escape.txt", content: "nope" }],
      ["workspace_write", { path: "/tmp/escape.txt", content: "nope" }],
      ["workspace_list", { path: ".." }],
      ["workspace_list", { path: "../" }],
      ["workspace_read", { path: "missing.txt" }],
      ["workspace_read", {}],
      ["workspace_read", { path: 42 }],
      ["workspace_write", { path: "a.txt", content: 5 }],
      ["workspace_write", { path: "a.txt", content: "x".repeat(128_001) }],
      ["workspace_write", { path: "a.txt", content: "bad\u0000byte" }],
    ];
    for (const [tool, args] of attempts) {
      const result = executeWorkspaceTool(root, tool, args);
      expect(result.ok).toBe(false);
      expect(result.content.startsWith("Error: ")).toBe(true);
    }
    expect(existsSync(`${tempDir}/escape.txt`)).toBe(false);
    expect(existsSync(outside)).toBe(true);

    expect(executeWorkspaceTool(root, "nope_tool", {}).ok).toBe(false);
    expect(executeWorkspaceTool(root, "workspace_read", "not json").ok).toBe(false);
    expect(executeWorkspaceTool(root, "workspace_read", "[1,2]").ok).toBe(false);

    writeFileSync(join(root, "binary.bin"), Buffer.from([0, 1, 2, 3]));
    const binary = executeWorkspaceTool(root, "workspace_read", { path: "binary.bin" });
    expect(binary.ok).toBe(false);
    expect(binary.content).toContain("binary");

    writeFileSync(join(root, "too-big.txt"), "x".repeat(64_001));
    const tooBig = executeWorkspaceTool(root, "workspace_read", { path: "too-big.txt" });
    expect(tooBig.ok).toBe(false);
    expect(tooBig.content).toContain("too large");

    // Symlinks that point outside must not be followed (when the OS allows making one).
    let linked = false;
    try {
      symlinkSync(outside, join(root, "link.txt"));
      linked = true;
    } catch {
      // Windows without symlink rights
    }
    if (linked) {
      const viaLink = executeWorkspaceTool(root, "workspace_read", { path: "link.txt" });
      expect(viaLink.ok).toBe(false);
      expect(viaLink.content).toContain("leaves the workspace");
      const writeViaLink = executeWorkspaceTool(root, "workspace_write", { path: "link.txt", content: "changed" });
      expect(writeViaLink.ok).toBe(false);
      expect(readFileSync(outside, "utf8")).toBe("secret outside file");
    }
  });

  test("isPathInside handles roots, siblings and parent paths", () => {
    expect(isPathInside("/a/b", "/a/b")).toBe(true);
    expect(isPathInside("/a/b", "/a/b/c/d.txt")).toBe(true);
    expect(isPathInside("/a/b", "/a/bc")).toBe(false);
    expect(isPathInside("/a/b", "/a")).toBe(false);
    expect(isPathInside("/a/b", "/a/b/../c")).toBe(false);
    const real = realpathSync(workspaceDir);
    expect(isPathInside(real, join(real, "x", "y"))).toBe(true);
  });
});

describe("per-chat settings and workspace over HTTP", () => {
  test("stores settings and a workspace per chat and validates input", async () => {
    const chat = await createChat({
      settings: { temperature: 0.2, topP: 0.5, topK: 10, contextSize: 4096, maxSteps: 3, seed: 42, systemPrompt: " Be brief. " },
      workspace: workspaceDir,
    });
    expect(chat.settings).toEqual({
      systemPrompt: "Be brief.",
      temperature: 0.2,
      topP: 0.5,
      topK: 10,
      maxTokens: 0,
      contextSize: 4096,
      seed: 42,
      maxSteps: 3,
    });
    expect(chat.workspace).toBe(workspaceDir);

    const fresh = await createChat({});
    expect(fresh.settings).toEqual(DEFAULT_CHAT_SETTINGS);
    expect(fresh.workspace).toBeNull();

    // Per-chat isolation: updating one chat leaves the other alone.
    const patched = await sendJson("PATCH", `/api/chats/${fresh.id}`, {
      settings: { contextSize: 2048, maxSteps: 5 },
      workspace: workspaceDir,
    });
    expect(patched.status).toBe(200);
    expect(patched.body.chat.settings.contextSize).toBe(2048);
    expect(patched.body.chat.settings.maxSteps).toBe(5);
    expect(patched.body.chat.settings.temperature).toBe(0.7);
    expect(patched.body.chat.workspace).toBe(workspaceDir);
    expect((await getJson(`/api/chats/${chat.id}`)).body.chat.settings.contextSize).toBe(4096);

    const cleared = await sendJson("PATCH", `/api/chats/${fresh.id}`, { workspace: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.chat.workspace).toBeNull();

    const listed = (await getJson("/api/chats")).body.chats;
    expect(listed.find((item: any) => item.id === chat.id).workspace).toBe(workspaceDir);
    expect(listed.find((item: any) => item.id === fresh.id).workspace).toBeNull();

    const badCreates: unknown[] = [
      { settings: "x" },
      { settings: { temperature: 3 } },
      { settings: { contextSize: 100 } },
      { settings: { maxSteps: 0 } },
      { settings: { maxSteps: 21 } },
      { settings: { topP: 2 } },
      { settings: { topK: -1 } },
      { settings: { seed: -5 } },
      { settings: { unknown: 1 } },
      { workspace: "relative/folder" },
      { workspace: `${workspaceDir}/does-not-exist` },
      { workspace: `${workspaceDir}/../workspace` },
      { workspace: 42 },
    ];
    for (const body of badCreates) {
      const response = await sendJson("POST", "/api/chats", body);
      expect(response.status).toBe(400);
    }

    const filePath = `${workspaceDir}/file.txt`;
    writeFileSync(filePath, "x");
    expect((await sendJson("PATCH", `/api/chats/${chat.id}`, { workspace: filePath })).status).toBe(400);
    expect((await sendJson("PATCH", `/api/chats/${chat.id}`, { settings: { maxSteps: 0 } })).status).toBe(400);
    expect((await sendJson("PATCH", `/api/chats/${chat.id}`, { settings: { nope: 1 } })).status).toBe(400);

    // Settings survive a reload from disk.
    resetChatStoreForTests();
    const reloaded = (await getJson(`/api/chats/${chat.id}`)).body.chat;
    expect(reloaded.settings).toEqual(chat.settings);
    expect(reloaded.workspace).toBe(workspaceDir);
  });

  test("validates the llamaServerBin server setting", async () => {
    expect((await sendJson("PUT", "/api/chat/settings", {})).status).toBe(400);
    expect((await sendJson("PUT", "/api/chat/settings", { llamaServerBin: 42 })).status).toBe(400);
    expect((await sendJson("PUT", "/api/chat/settings", { llamaServerBin: "llama-server" })).status).toBe(400);
    expect((await sendJson("PUT", "/api/chat/settings", { llamaServerBin: "relative/llama-server" })).status).toBe(400);

    const binPath = `${tempDir}/bin/llama-server`;
    const saved = await sendJson("PUT", "/api/chat/settings", { llamaServerBin: binPath });
    expect(saved.status).toBe(200);
    expect(saved.body.llamaServerBin).toBe(binPath);
    expect(getConfig().providerOptions.llamacpp).toMatchObject({ serverBin: binPath });

    const urlAndBin = await sendJson("PUT", "/api/chat/settings", {
      llamacppUrl: "http://127.0.0.1:9999",
      llamaServerBin: binPath,
    });
    expect(urlAndBin.status).toBe(200);
    expect(urlAndBin.body.llamacppUrl).toBe("http://127.0.0.1:9999");

    const reset = await sendJson("PUT", "/api/chat/settings", { llamaServerBin: "" });
    expect(reset.status).toBe(200);
    expect(reset.body.llamaServerBin).toBeNull();
  });
});

describe("chat requests use the chat's settings", () => {
  test("sends Ollama options and the system prompt", async () => {
    const chat = await createChat({
      settings: {
        systemPrompt: "Answer in one line.",
        temperature: 0.2,
        topP: 0.5,
        topK: 10,
        maxTokens: 128,
        contextSize: 4096,
        seed: 7,
      },
    });
    const sent = await sendChatMessage(chat.id, { content: "Hello", provider: "ollama", model: "qwen3:8b" });
    expect(sent.status).toBe(200);
    expect(ollamaRequests).toHaveLength(1);
    const body = ollamaRequests[0];
    expect(body.model).toBe("qwen3:8b");
    expect(body.options).toEqual({ temperature: 0.2, top_p: 0.5, top_k: 10, num_predict: 128, num_ctx: 4096, seed: 7 });
    expect(body.messages).toEqual([
      { role: "system", content: "Answer in one line." },
      { role: "user", content: "Hello" },
    ]);
    expect(body.tools).toBeUndefined();
  });

  test("sends OpenAI-compatible fields and the system prompt", async () => {
    const chat = await createChat({
      settings: {
        systemPrompt: "Only JSON.",
        temperature: 0.1,
        topP: 0.8,
        topK: 10,
        maxTokens: 64,
        contextSize: 4096,
        seed: 99,
      },
    });
    const sent = await sendChatMessage(chat.id, { content: "Hello", provider: "llamacpp", model: "local-gguf" });
    expect(sent.status).toBe(200);
    expect(openAiRequests).toHaveLength(1);
    const body = openAiRequests[0];
    expect(body).toMatchObject({ model: "local-gguf", stream: true, temperature: 0.1, top_p: 0.8, max_tokens: 64, seed: 99 });
    expect(body.num_ctx).toBeUndefined();
    expect(body.top_k).toBeUndefined();
    expect(body.messages).toEqual([
      { role: "system", content: "Only JSON." },
      { role: "user", content: "Hello" },
    ]);
  });
});

describe("workspace tools in a chat", () => {
  test("offers tools only with a workspace, runs them and logs the result", async () => {
    const plain = await createChat({});
    await sendChatMessage(plain.id, { content: "No tools here", provider: "ollama", model: "qwen3:8b" });
    expect(ollamaRequests[0].tools).toBeUndefined();

    const chat = await createChat({ workspace: workspaceDir });
    const sent = await sendChatMessage(chat.id, { content: "Write a note", provider: "ollama", model: "tools-model" });
    expect(sent.status).toBe(200);
    expect(ollamaRequests).toHaveLength(3);
    const firstBody = ollamaRequests[1];
    expect(firstBody.tools.map((tool: any) => tool.function.name)).toEqual(["workspace_list", "workspace_read", "workspace_write"]);
    expect(firstBody.messages[0].role).toBe("system");
    expect(firstBody.messages[0].content).toContain("workspace folder");
    expect(firstBody.messages[0].content).toContain(workspaceDir);

    const toolEvents = sent.events.filter((event) => event.type === "tool");
    expect(toolEvents).toHaveLength(1);
    expect(toolEvents[0]).toMatchObject({ name: "workspace_write", ok: true });
    expect(toolEvents[0].summary).toContain("write notes/out.txt");

    const deltas = sent.events.filter((event) => event.type === "delta").map((event) => event.content).join("");
    expect(deltas).toBe("Done with tools.");
    const done = sent.events.find((event) => event.type === "done");
    expect(done.finishReason).toBe("stop");
    expect(done.message.toolsUsed).toEqual(["write notes/out.txt (5 bytes)"]);
    expect(done.message.finishReason).toBe("stop");
    expect(readFileSync(`${workspaceDir}/notes/out.txt`, "utf8")).toBe("hello");

    // The second round sends the tool result back to the model.
    const roundTwo = ollamaRequests[2];
    const toolTurn = roundTwo.messages[roundTwo.messages.length - 1];
    expect(toolTurn.role).toBe("tool");
    expect(toolTurn.tool_name).toBe("workspace_write");
    expect(toolTurn.content).toContain("Wrote 5 bytes to notes/out.txt");
    const assistantTurn = roundTwo.messages[roundTwo.messages.length - 2];
    expect(assistantTurn.role).toBe("assistant");
    expect(assistantTurn.tool_calls[0].function.name).toBe("workspace_write");

    // A chat without a workspace does not send tool definitions.
    const noTools = await createChat({});
    await sendChatMessage(noTools.id, { content: "Plain again", provider: "ollama", model: "qwen3:8b" });
    expect(ollamaRequests[ollamaRequests.length - 1].tools).toBeUndefined();
  });

  test("stops the tool loop at maxSteps and sends a notice", async () => {
    const chat = await createChat({ workspace: workspaceDir, settings: { maxSteps: 2 } });
    const sent = await sendChatMessage(chat.id, { content: "Loop please", provider: "ollama", model: "steps" });
    expect(sent.status).toBe(200);
    expect(ollamaRequests).toHaveLength(3);
    const toolEvents = sent.events.filter((event) => event.type === "tool");
    expect(toolEvents).toHaveLength(2);
    const notice = sent.events.find((event) => event.type === "notice");
    expect(notice).toBeTruthy();
    expect(notice.message).toContain("Stopped after 2 workspace tool steps");
    const stored = (await getJson(`/api/chats/${chat.id}`)).body.chat;
    const assistant = stored.messages[stored.messages.length - 1];
    expect(assistant.toolsUsed).toEqual(["list . (0 entries)", "list . (0 entries)"]);
  });

  test("saves an empty reply as empty and never sends it back as history", async () => {
    const chat = await createChat({ provider: "ollama", model: "empty-length" });
    const sent = await sendChatMessage(chat.id, { content: "Think hard" });
    expect(sent.status).toBe(200);
    const doneEvent = sent.events.find((event) => event.type === "done");
    expect(doneEvent.finishReason).toBe("length");
    expect(doneEvent.message.content).toBe("");
    expect(sent.events.some((event) => event.type === "notice" && String(event.message).includes("token limit"))).toBe(true);

    const stored = (await getJson(`/api/chats/${chat.id}`)).body.chat;
    expect(stored.messages).toHaveLength(2);
    expect(stored.messages[1]).toMatchObject({ role: "assistant", content: "", finishReason: "length" });
    expect(buildBackendTurns(stored, stored.settings, null).map((turn) => turn.content)).toEqual(["Think hard"]);

    ollamaRequests.length = 0;
    await sendChatMessage(chat.id, { content: "Try again" });
    const nextBody = ollamaRequests[ollamaRequests.length - 1];
    expect(nextBody.messages.map((message: any) => message.role)).toEqual(["user", "user"]);
    expect(JSON.stringify(nextBody.messages)).not.toContain("The model returned an empty reply");
  });
});

describe("chat compaction", () => {
  test("replaces older messages with a model summary and keeps the recent ones", async () => {
    const chat = await createChat({ provider: "ollama", model: "qwen3:8b" });
    await sendChatMessage(chat.id, { content: "first message" });
    await sendChatMessage(chat.id, { content: "second message" });
    await sendChatMessage(chat.id, { content: "third message" });
    expect((await getJson(`/api/chats/${chat.id}`)).body.chat.messages).toHaveLength(6);
    ollamaRequests.length = 0;

    const compacted = await sendJson("POST", `/api/chats/${chat.id}/compact`, { keepRecent: 2 });
    expect(compacted.status).toBe(200);
    expect(compacted.body.removed).toBe(4);
    expect(compacted.body.summaryMessage).toMatchObject({
      role: "assistant",
      summary: true,
      content: "SUMMARY TEXT",
      provider: "ollama",
      model: "qwen3:8b",
    });
    const messages = compacted.body.chat.messages;
    expect(messages).toHaveLength(3);
    expect(messages[0]).toMatchObject({ summary: true, content: "SUMMARY TEXT" });
    expect(messages[1]).toMatchObject({ role: "user", content: "third message" });
    expect(messages[2]).toMatchObject({ role: "assistant", content: "Hello from Ollama" });

    // The summarizing request got the older transcript, not the kept recent messages.
    expect(ollamaRequests).toHaveLength(1);
    expect(ollamaRequests[0].messages[0].role).toBe("system");
    expect(ollamaRequests[0].messages[0].content).toContain("compact summaries");
    const transcript = ollamaRequests[0].messages[1].content;
    expect(transcript).toContain("first message");
    expect(transcript).toContain("second message");
    expect(transcript).not.toContain("third message");

    // The next turn sends the summary as a user turn, then the kept messages.
    const followUp = await sendChatMessage(chat.id, { content: "fourth message" });
    expect(followUp.status).toBe(200);
    const nextBody = ollamaRequests[ollamaRequests.length - 1];
    expect(nextBody.messages).toEqual([
      { role: "user", content: "Summary of the earlier conversation in this chat:\nSUMMARY TEXT" },
      { role: "user", content: "third message" },
      { role: "assistant", content: "Hello from Ollama" },
      { role: "user", content: "fourth message" },
    ]);
    expect(JSON.parse(readFileSync(join(tempDir, "chats.json"), "utf8")).chats[0].messages[0].summary).toBe(true);
  });

  test("validates compaction requests", async () => {
    const short = await createChat({ provider: "ollama", model: "qwen3:8b" });
    await sendChatMessage(short.id, { content: "only one" });
    expect((await sendJson("POST", `/api/chats/${short.id}/compact`, {})).status).toBe(400);
    expect((await sendJson("POST", `/api/chats/${short.id}/compact`, { keepRecent: 2, nope: 1 })).status).toBe(400);
    expect((await sendJson("POST", `/api/chats/${short.id}/compact`, { keepRecent: "2" })).status).toBe(400);
    expect((await sendJson("POST", `/api/chats/${short.id}/compact`, { keepRecent: -1 })).status).toBe(400);
    expect((await sendJson("POST", `/api/chats/${short.id}/compact`, { keepRecent: 51 })).status).toBe(400);
    expect((await sendJson("POST", `/api/chats/${short.id}/compact`, { keepRecent: 2.5 })).status).toBe(400);
    expect((await sendJson("POST", "/api/chats/missing/compact", {})).status).toBe(404);

    // keepRecent 1 with two messages is allowed and removes one message.
    const ok = await sendJson("POST", `/api/chats/${short.id}/compact`, { keepRecent: 1 });
    expect(ok.status).toBe(200);
    expect(ok.body.removed).toBe(1);
    expect(ok.body.chat.messages).toHaveLength(2);
    expect(ok.body.chat.messages[0].summary).toBe(true);
    expect(ok.body.chat.messages[1].content).toBe("Hello from Ollama");

    // A chat without a model cannot be compacted.
    const empty = await createChat({});
    getChatStore().appendMessage(empty.id, { role: "user", content: "hi" });
    const noModel = await sendJson("POST", `/api/chats/${empty.id}/compact`, {});
    expect(noModel.status).toBe(400);
    expect(noModel.body.error).toContain("Pick a model");
  });
});

describe("one reply at a time per chat", () => {
  test("locks a chat while a reply is streaming", async () => {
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

    const blocked = await sendChatMessage(chat.id, { content: "Another one", provider: "ollama", model: "qwen3:8b" });
    expect(blocked.status).toBe(409);
    expect((await blocked.response.json()).error).toContain("already getting a reply");

    await reader.cancel();

    let stored: any = null;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      stored = (await getJson(`/api/chats/${chat.id}`)).body.chat;
      if (stored.messages.length >= 2) break;
      await Bun.sleep(25);
    }
    expect(stored.messages).toHaveLength(2);
    expect(stored.messages[1]).toMatchObject({ role: "assistant", content: "slow start " });

    // The lock is released after the stop, so the next message works.
    const after = await sendChatMessage(chat.id, { content: "After stop", provider: "ollama", model: "qwen3:8b" });
    expect(after.status).toBe(200);
  });
});

describe("buildBackendTurns", () => {
  test("adds system prompt and workspace note, trims to the context budget and maps summaries", () => {
    const store = getChatStore();
    const chat = store.create({ settings: { systemPrompt: "Be helpful.", contextSize: 512 } });
    store.appendMessage(chat.id, { role: "user", content: "a".repeat(400) });
    store.appendMessage(chat.id, { role: "assistant", content: "b".repeat(400) });
    store.appendMessage(chat.id, { role: "user", content: "c".repeat(400) });
    store.appendMessage(chat.id, { role: "assistant", content: "error notice", error: true });
    const current = store.get(chat.id)!;

    const turns = buildBackendTurns(current, current.settings, null);
    expect(turns[0]).toEqual({ role: "system", content: "Be helpful." });
    // 512 context - 256 reserved - ~4 system tokens = ~252 tokens; each 400 char message is 100 tokens.
    expect(turns.slice(1).map((turn) => turn.content[0])).toEqual(["b", "c"]);

    const withWorkspace = buildBackendTurns(current, current.settings, workspaceDir);
    expect(withWorkspace[0]!.role).toBe("system");
    expect(withWorkspace[0]!.content).toContain("Be helpful.");
    expect(withWorkspace[0]!.content).toContain(workspaceDir);
    expect(withWorkspace.filter((turn) => turn.content === "error notice")).toHaveLength(0);

    const summarised = store.create({ provider: "ollama", model: "qwen3:8b" });
    store.appendMessage(summarised.id, { role: "assistant", content: "Short summary", summary: true, provider: "ollama", model: "qwen3:8b" });
    store.appendMessage(summarised.id, { role: "user", content: "New question" });
    const summaryTurns = buildBackendTurns(store.get(summarised.id)!, store.get(summarised.id)!.settings, null);
    expect(summaryTurns).toEqual([
      { role: "user", content: "Summary of the earlier conversation in this chat:\nShort summary" },
      { role: "user", content: "New question" },
    ]);
  });
});
