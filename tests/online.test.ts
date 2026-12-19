import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatBackendError, listChatBackends, streamChatRound, type ChatRoundEvent } from "../src/chat/backends.ts";
import { getConfig, getConfigPath, removeProviderOption, resetConfigCache, setProviderOption } from "../src/core/config.ts";
import {
  detectLocalApis,
  maskOnlineKey,
  parseAnthropicModels,
  parseFreeLlmApiModels,
  parseOpenAiModels,
  parseOpenRouterModels,
} from "../src/providers/online.ts";
import { handleRoute } from "../src/router.ts";
import { publicConfig } from "../src/routes/config.ts";
import { onlineRoutes } from "../src/routes/online.ts";

const OR_KEY = "sk-or-v1-test-1234567890";
const ANTHROPIC_KEY = "sk-ant-test-1234567890";
const OPENAI_KEY = "sk-openai-test-1234567890";
const FREE_KEY = "free-test-1234567890";

const originalEnv = {
  HYDRA_DATA_DIR: process.env.HYDRA_DATA_DIR,
  HYDRA_IN_DOCKER: process.env.HYDRA_IN_DOCKER,
  HYDRA_HOST_OS: process.env.HYDRA_HOST_OS,
  HYDRA_OLLAMA_URL: process.env.HYDRA_OLLAMA_URL,
  HYDRA_LLAMACPP_URL: process.env.HYDRA_LLAMACPP_URL,
  HYDRA_OPENROUTER_URL: process.env.HYDRA_OPENROUTER_URL,
  HYDRA_FREELLMAPI_URL: process.env.HYDRA_FREELLMAPI_URL,
  HYDRA_ANTHROPIC_URL: process.env.HYDRA_ANTHROPIC_URL,
  HYDRA_OPENAI_URL: process.env.HYDRA_OPENAI_URL,
};

interface RecordedRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: any;
}

let tempDir = "";
let mock: ReturnType<typeof Bun.serve>;
let mockBase = "";
const requests: RecordedRequest[] = [];
let lastAnthropicBody: any = null;

function restoreEnv(): void {
  for (const key of Object.keys(originalEnv) as Array<keyof typeof originalEnv>) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function sseResponse(events: unknown[], done = false): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      if (done) controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
}

function openAiChunks(parts: string[]): unknown[] {
  const chunks: unknown[] = parts.map((text) => ({
    choices: [{ delta: { content: text }, finish_reason: null }],
  }));
  chunks.push({ choices: [{ delta: {}, finish_reason: "stop" }] });
  return chunks;
}

function anthropicTextEvents(textParts: string[]): unknown[] {
  return [
    { type: "message_start", message: { id: "msg_test", role: "assistant" } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    ...textParts.map((text) => ({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    })),
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" } },
    { type: "message_stop" },
  ];
}

function anthropicToolEvents(): unknown[] {
  return [
    { type: "message_start", message: { id: "msg_tool", role: "assistant" } },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "toolu_1", name: "workspace_list", input: {} },
    },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{\"path\":" } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "\"\"}" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "tool_use" } },
    { type: "message_stop" },
  ];
}

beforeAll(() => {
  mock = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const headers: Record<string, string> = {};
      req.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      let body: any = null;
      if (req.method !== "GET" && req.method !== "HEAD") {
        const text = await req.text();
        if (text) {
          try {
            body = JSON.parse(text);
          } catch {
            body = text;
          }
        }
      }
      requests.push({ method: req.method, path: url.pathname, headers, body });

      if (url.pathname === "/openrouter/v1/models" && req.method === "GET") {
        return Response.json({
          data: [
            {
              id: "google/gemma-3-27b-it:free",
              name: "Gemma 3 27B",
              context_length: 131072,
              pricing: { prompt: "0", completion: "0" },
              architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
              supported_parameters: ["tools", "reasoning"],
            },
            {
              id: "openai/gpt-4o",
              name: "GPT-4o",
              context_length: 128000,
              pricing: { prompt: "0.0000025", completion: "0.00001" },
              architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
              supported_parameters: ["tools"],
            },
            { id: "text-embedding-3-small", pricing: { prompt: "0", completion: "0" } },
          ],
        });
      }
      if (url.pathname === "/openrouter/v1/key" && req.method === "GET") {
        if (headers.authorization !== `Bearer ${OR_KEY}`) {
          return Response.json({ error: { message: "User not found." } }, { status: 401 });
        }
        return Response.json({ data: { label: "test key", limit: null, usage: 0 } });
      }
      if (url.pathname === "/openrouter/v1/chat/completions" && req.method === "POST") {
        if (headers.authorization !== `Bearer ${OR_KEY}`) {
          return Response.json({ error: { message: "invalid key" } }, { status: 401 });
        }
        return sseResponse(openAiChunks(["Hi ", "from OpenRouter"]), true);
      }
      if (url.pathname === "/openai/v1/models" && req.method === "GET") {
        if (headers.authorization !== `Bearer ${OPENAI_KEY}`) {
          return Response.json({ error: { message: "invalid api key" } }, { status: 401 });
        }
        return Response.json({
          data: [
            { id: "gpt-4o-mini" },
            { id: "o3-mini" },
            { id: "text-embedding-3-large" },
            { id: "whisper-1" },
          ],
        });
      }
      if (url.pathname === "/openai/v1/chat/completions" && req.method === "POST") {
        if (headers.authorization !== `Bearer ${OPENAI_KEY}`) {
          return Response.json({ error: { message: "invalid api key" } }, { status: 401 });
        }
        return sseResponse(openAiChunks(["Hi ", "from OpenAI"]), true);
      }
      if (url.pathname === "/anthropic/v1/models" && req.method === "GET") {
        if (headers["x-api-key"] !== ANTHROPIC_KEY) {
          return Response.json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, { status: 401 });
        }
        return Response.json({
          data: [{ id: "claude-sonnet-4-5", display_name: "Claude Sonnet 4.5", type: "model" }],
        });
      }
      if (url.pathname === "/anthropic/v1/messages" && req.method === "POST") {
        if (headers["x-api-key"] !== ANTHROPIC_KEY) {
          return Response.json({ type: "error", error: { message: "invalid x-api-key" } }, { status: 401 });
        }
        lastAnthropicBody = body;
        if (body && body.model === "claude-tools") return sseResponse(anthropicToolEvents());
        return sseResponse(anthropicTextEvents(["Hello ", "Claude"]));
      }
      if (url.pathname === "/freellmapi/v1/models" && req.method === "GET") {
        if (headers.authorization !== `Bearer ${FREE_KEY}`) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        return Response.json({ data: [{ id: "auto" }, { id: "deepseek-r1:free" }] });
      }
      if (url.pathname === "/freellmapi/v1/chat/completions" && req.method === "POST") {
        if (headers.authorization !== `Bearer ${FREE_KEY}`) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        return sseResponse(openAiChunks(["Hi ", "from FreeLLMAPI"]), true);
      }
      if (url.pathname === "/ollama/api/tags" && req.method === "GET") {
        return Response.json({ models: [{ name: "qwen3:8b", size: 1234 }] });
      }
      if (url.pathname === "/llamacpp/v1/models" && req.method === "GET") {
        return Response.json({ data: [{ id: "local-gguf" }] });
      }
      return new Response("not found", { status: 404 });
    },
  });
  mockBase = `http://127.0.0.1:${mock.port}`;

  tempDir = mkdtempSync(join(tmpdir(), "hydra-online-test-"));
  process.env.HYDRA_DATA_DIR = tempDir;
  process.env.HYDRA_IN_DOCKER = "0";
  delete process.env.HYDRA_HOST_OS;
  process.env.HYDRA_OLLAMA_URL = `${mockBase}/ollama`;
  process.env.HYDRA_LLAMACPP_URL = `${mockBase}/llamacpp`;
  process.env.HYDRA_OPENROUTER_URL = `${mockBase}/openrouter/v1`;
  process.env.HYDRA_FREELLMAPI_URL = `${mockBase}/freellmapi`;
  process.env.HYDRA_ANTHROPIC_URL = `${mockBase}/anthropic/v1`;
  process.env.HYDRA_OPENAI_URL = `${mockBase}/openai/v1`;
  resetConfigCache();
});

beforeEach(() => {
  requests.length = 0;
  lastAnthropicBody = null;
  rmSync(getConfigPath(), { force: true });
  resetConfigCache();
});

afterAll(() => {
  mock.stop(true);
  restoreEnv();
  resetConfigCache();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

async function api(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const url = new URL(path, "http://127.0.0.1");
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const req = new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const response = await handleRoute(onlineRoutes, req, url);
  return { status: response.status, body: await response.json() };
}

async function collect(provider: string, model: string, turns: any[], options: any = {}): Promise<ChatRoundEvent[]> {
  const out: ChatRoundEvent[] = [];
  const events = await streamChatRound(provider, model, turns, {
    config: getConfig(),
    timeoutMs: 5000,
    ...options,
  });
  for await (const event of events) out.push(event);
  return out;
}

function deltaText(events: ChatRoundEvent[]): string {
  return events
    .filter((event): event is { type: "delta"; content: string } => event.type === "delta")
    .map((event) => event.content)
    .join("");
}

function findRequest(path: string): RecordedRequest {
  const found = requests.find((item) => item.path === path);
  expect(found).toBeTruthy();
  return found!;
}

describe("online provider parsers", () => {
  test("parses free flags, features, pages and filters non-chat models", () => {
    const openrouter = parseOpenRouterModels({
      data: [
        {
          id: "google/gemma-3-27b-it:free",
          name: "Gemma 3 27B",
          context_length: 131072,
          pricing: { prompt: "0", completion: "0" },
          architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
          supported_parameters: ["tools", "reasoning"],
        },
        {
          id: "openai/gpt-4o",
          name: "GPT-4o",
          pricing: { prompt: "0.0000025", completion: "0.00001" },
          architecture: { input_modalities: ["text", "image"] },
          supported_parameters: ["tools"],
        },
        { id: "text-embedding-3-small", pricing: { prompt: "0", completion: "0" } },
        {
          id: "google/lyria-3-clip-preview",
          name: "Lyria 3 Clip Preview",
          pricing: { prompt: "0", completion: "0" },
          architecture: { input_modalities: ["text"], output_modalities: ["audio"] },
        },
      ],
    });
    expect(openrouter.map((model) => model.id)).toEqual(["google/gemma-3-27b-it:free", "openai/gpt-4o"]);
    const free = openrouter[0]!;
    expect(free.free).toBe(true);
    expect(free.contextLength).toBe(131072);
    expect(free.features).toContain("tools");
    expect(free.features).toContain("vision");
    expect(free.features).toContain("reasoning");
    expect(free.pageUrl).toBe("https://openrouter.ai/google/gemma-3-27b-it:free");
    expect(openrouter[1]!.free).toBe(false);

    const anthropic = parseAnthropicModels({
      data: [
        { id: "claude-sonnet-4-5", display_name: "Claude Sonnet 4.5" },
        { id: "claude-3-5-haiku-latest", display_name: "Claude Haiku" },
      ],
    });
    expect(anthropic[0]!.name).toBe("Claude Sonnet 4.5");
    expect(anthropic[0]!.features).toContain("tools");
    expect(anthropic[0]!.features).toContain("vision");
    expect(anthropic[0]!.features).toContain("reasoning");

    const openai = parseOpenAiModels({
      data: [{ id: "gpt-4o-mini" }, { id: "o3-mini" }, { id: "text-embedding-3-large" }, { id: "whisper-1" }],
    });
    expect(openai.map((model) => model.id)).toEqual(["gpt-4o-mini", "o3-mini"]);
    expect(openai.find((model) => model.id === "o3-mini")!.features).toContain("reasoning");
    expect(openai.find((model) => model.id === "gpt-4o-mini")!.features).toContain("vision");

    const freeLlm = parseFreeLlmApiModels({
      data: [{ id: "auto" }, { id: "deepseek-r1:free", supported_parameters: ["tools"] }],
    });
    expect(freeLlm.every((model) => model.free)).toBe(true);
    const reasoner = freeLlm.find((model) => model.id === "deepseek-r1:free")!;
    expect(reasoner.features).toContain("tools");
    expect(reasoner.features).toContain("reasoning");
    expect(maskOnlineKey("sk-ant-secret-12345")).toBe("sk-…2345");
    expect(maskOnlineKey(null)).toBeNull();
  });
});

describe("online API", () => {
  test("snapshot lists public OpenRouter models without a key and asks for keys", async () => {
    const { status, body } = await api("GET", "/api/online");
    expect(status).toBe(200);
    expect(body.providers.map((provider: any) => provider.id)).toEqual([
      "openrouter",
      "freellmapi",
      "anthropic",
      "openai",
    ]);
    const openrouter = body.providers.find((provider: any) => provider.id === "openrouter");
    expect(openrouter.keyConfigured).toBe(false);
    expect(openrouter.keyMasked).toBeNull();
    expect(openrouter.status.state).toBe("key-needed");
    expect(openrouter.urlEditable).toBe(false);
    expect(openrouter.models.map((model: any) => model.id)).toEqual([
      "google/gemma-3-27b-it:free",
      "openai/gpt-4o",
    ]);
    expect(openrouter.models[0].free).toBe(true);
    expect(openrouter.models[0].features).toContain("tools");

    const anthropic = body.providers.find((provider: any) => provider.id === "anthropic");
    expect(anthropic.status.state).toBe("key-needed");
    expect(anthropic.models).toEqual([]);
    expect(anthropic.status.message).toContain("Anthropic API key");

    const openai = body.providers.find((provider: any) => provider.id === "openai");
    expect(openai.status.state).toBe("key-needed");
    expect(openai.models).toEqual([]);

    const freeLlm = body.providers.find((provider: any) => provider.id === "freellmapi");
    expect(freeLlm.status.state).toBe("key-needed");
    expect(freeLlm.urlEditable).toBe(true);
    expect(freeLlm.status.message).toContain("FreeLLMAPI is running");
    expect(JSON.stringify(body)).not.toContain("sk-");
  });

  test("an invalid OpenRouter key is an error, not connected", async () => {
    resetConfigCache();
    setProviderOption("openrouter", "key", "sk-or-bad-key-12345");
    try {
      const { status, body } = await api("GET", "/api/online");
      expect(status).toBe(200);
      const openrouter = body.providers.find((provider: any) => provider.id === "openrouter");
      expect(openrouter.keyConfigured).toBe(true);
      expect(openrouter.status.state).toBe("error");
      expect(openrouter.error).toContain("refused the API key");
      expect(openrouter.models.length).toBeGreaterThan(0);
      expect(findRequest("/openrouter/v1/key").headers.authorization).toBe("Bearer sk-or-bad-key-12345");
    } finally {
      removeProviderOption("openrouter", "key");
    }
  });

  test("saves, masks and removes API keys and validates provider input", async () => {
    expect((await api("PUT", "/api/online/openrouter", { key: "x", extra: 1 })).status).toBe(400);
    expect((await api("PUT", "/api/online/openrouter", {})).status).toBe(400);
    expect((await api("PUT", "/api/online/nope", { key: "x" })).status).toBe(404);
    expect((await api("PUT", "/api/online/openrouter", { url: "http://127.0.0.1:9" })).status).toBe(400);
    expect((await api("PUT", "/api/online/openrouter", { key: "bad key" })).status).toBe(400);
    expect((await api("PUT", "/api/online/openrouter", { key: "x".repeat(600) })).status).toBe(400);

    const saved = await api("PUT", "/api/online/openrouter", { key: OR_KEY });
    expect(saved.status).toBe(200);
    expect(saved.body.ok).toBe(true);
    expect(saved.body.keyConfigured).toBe(true);
    expect(saved.body.keyMasked).toBe("sk-…7890");
    expect(JSON.stringify(saved.body)).not.toContain(OR_KEY);
    const stored = JSON.parse(readFileSync(getConfigPath(), "utf8"));
    expect(stored.providerOptions.openrouter.key).toBe(OR_KEY);
    const redactedConfig = publicConfig(getConfig());
    expect((redactedConfig.providerOptions.openrouter as Record<string, unknown>).key).toBe("set");
    expect(JSON.stringify(redactedConfig)).not.toContain(OR_KEY);

    const snapshot = await api("GET", "/api/online");
    const openrouter = snapshot.body.providers.find((provider: any) => provider.id === "openrouter");
    expect(openrouter.keyConfigured).toBe(true);
    expect(openrouter.status.state).toBe("connected");
    expect(openrouter.status.modelCount).toBe(2);
    expect(JSON.stringify(snapshot.body)).not.toContain(OR_KEY);
    expect(findRequest("/openrouter/v1/models").headers.authorization).toBe(`Bearer ${OR_KEY}`);

    expect((await api("PUT", "/api/online/freellmapi", { url: "ftp://bad" })).status).toBe(400);
    expect((await api("PUT", "/api/online/freellmapi", { url: "http://127.0.0.1:3001/?x=1" })).status).toBe(400);

    // Config URL is used when no env override is set.
    const previousFreeUrl = process.env.HYDRA_FREELLMAPI_URL;
    delete process.env.HYDRA_FREELLMAPI_URL;
    try {
      const savedUrl = await api("PUT", "/api/online/freellmapi", { url: "http://127.0.0.1:3999/" });
      expect(savedUrl.status).toBe(200);
      expect(savedUrl.body.url).toBe("http://127.0.0.1:3999");
      const resetUrl = await api("PUT", "/api/online/freellmapi", { url: "", key: FREE_KEY });
      expect(resetUrl.status).toBe(200);
      expect(resetUrl.body.url).toBe("http://127.0.0.1:3001");
      expect(resetUrl.body.keyConfigured).toBe(true);
    } finally {
      process.env.HYDRA_FREELLMAPI_URL = previousFreeUrl;
    }

    await api("PUT", "/api/online/anthropic", { key: ANTHROPIC_KEY });
    await api("PUT", "/api/online/openai", { key: OPENAI_KEY });
    const connected = await api("GET", "/api/online");
    const byId = (id: string) => connected.body.providers.find((provider: any) => provider.id === id);
    expect(byId("anthropic").status.state).toBe("connected");
    expect(byId("anthropic").models.map((model: any) => model.id)).toEqual(["claude-sonnet-4-5"]);
    expect(byId("openai").status.state).toBe("connected");
    expect(byId("openai").models.map((model: any) => model.id)).toEqual(["gpt-4o-mini", "o3-mini"]);
    expect(byId("freellmapi").status.state).toBe("connected");
    expect(byId("freellmapi").models.map((model: any) => model.id)).toEqual(["auto", "deepseek-r1:free"]);

    const models = await api("GET", "/api/online/openai/models");
    expect(models.status).toBe(200);
    expect(models.body.provider).toBe("openai");
    expect(models.body.models.map((model: any) => model.id)).toEqual(["gpt-4o-mini", "o3-mini"]);

    const removed = await api("DELETE", "/api/online/openai/key");
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ ok: true, keyConfigured: false, keyMasked: null });
    expect(JSON.parse(readFileSync(getConfigPath(), "utf8")).providerOptions.openai).toBeUndefined();
    expect((await api("DELETE", "/api/online/nope/key")).status).toBe(404);
  });
});

describe("online chat providers", () => {
  test("chat backends list online models when connected and explain missing keys", async () => {
    const before = await listChatBackends(getConfig(), { timeoutMs: 500 });
    expect(before.backends.find((backend) => backend.id === "anthropic")!.error).toBe("Add an Anthropic API key in Online.");
    expect(before.backends.find((backend) => backend.id === "openai")!.error).toBe("Add an OpenAI API key in Online.");
    expect(before.backends.find((backend) => backend.id === "freellmapi")!.error).toBe("Add the FreeLLMAPI key in Online.");
    expect(before.backends.find((backend) => backend.id === "openrouter")!.error).toBe("Add an OpenRouter API key in Online.");

    setProviderOption("openrouter", "key", OR_KEY);
    setProviderOption("anthropic", "key", ANTHROPIC_KEY);
    setProviderOption("openai", "key", OPENAI_KEY);
    setProviderOption("freellmapi", "key", FREE_KEY);
    const after = await listChatBackends(getConfig(), { timeoutMs: 500 });
    const byId = (id: string) => after.backends.find((backend) => backend.id === id)!;

    expect(byId("openrouter").reachable).toBe(true);
    expect(byId("openrouter").models.map((model) => model.id)).toContain("google/gemma-3-27b-it:free");
    expect(byId("openrouter").models.find((model) => model.id === "google/gemma-3-27b-it:free")!.meta).toContain("free");
    expect(byId("freellmapi").reachable).toBe(true);
    expect(byId("freellmapi").models.map((model) => model.id)).toEqual(["auto", "deepseek-r1:free"]);
    expect(byId("anthropic").models).toEqual([
      { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5", sizeBytes: null, meta: null },
    ]);
    expect(byId("openai").models.map((model) => model.id)).toEqual(["gpt-4o-mini", "o3-mini"]);
    expect(byId("ollama").reachable).toBe(true);
    expect(byId("llamacpp").reachable).toBe(true);
  });

  test("streams chat replies from OpenRouter, OpenAI and FreeLLMAPI", async () => {
    setProviderOption("openrouter", "key", OR_KEY);
    setProviderOption("openai", "key", OPENAI_KEY);
    setProviderOption("freellmapi", "key", FREE_KEY);

    const openrouterEvents = await collect("openrouter", "google/gemma-3-27b-it:free", [{ role: "user", content: "Hi" }], {
      settings: { temperature: 0.2, maxTokens: 50 },
    });
    expect(deltaText(openrouterEvents)).toBe("Hi from OpenRouter");
    expect(openrouterEvents.find((event) => event.type === "done")).toEqual({ type: "done", finishReason: "stop" });
    const openrouterRequest = findRequest("/openrouter/v1/chat/completions");
    expect(openrouterRequest.headers.authorization).toBe(`Bearer ${OR_KEY}`);
    expect(openrouterRequest.body.model).toBe("google/gemma-3-27b-it:free");
    expect(openrouterRequest.body.stream).toBe(true);
    expect(openrouterRequest.body.max_tokens).toBe(50);
    expect(openrouterRequest.body.temperature).toBe(0.2);

    const openaiEvents = await collect("openai", "gpt-4o-mini", [{ role: "user", content: "Hi" }], {
      settings: { maxTokens: 77 },
    });
    expect(deltaText(openaiEvents)).toBe("Hi from OpenAI");
    const openaiRequest = findRequest("/openai/v1/chat/completions");
    expect(openaiRequest.headers.authorization).toBe(`Bearer ${OPENAI_KEY}`);
    expect(openaiRequest.body.max_completion_tokens).toBe(77);
    expect(openaiRequest.body.max_tokens).toBeUndefined();

    // o-series models reject temperature, top_p, seed and max_tokens.
    requests.length = 0;
    const reasoningEvents = await collect("openai", "o3-mini", [{ role: "user", content: "Hi" }], {
      settings: { temperature: 0.7, topP: 0.9, seed: 7, maxTokens: 60 },
    });
    expect(deltaText(reasoningEvents)).toBe("Hi from OpenAI");
    const reasoningRequest = findRequest("/openai/v1/chat/completions");
    expect(reasoningRequest.body.model).toBe("o3-mini");
    expect(reasoningRequest.body.max_completion_tokens).toBe(60);
    expect(reasoningRequest.body.temperature).toBeUndefined();
    expect(reasoningRequest.body.top_p).toBeUndefined();
    expect(reasoningRequest.body.seed).toBeUndefined();
    expect(reasoningRequest.body.max_tokens).toBeUndefined();

    requests.length = 0;
    const openrouterReasoning = await collect("openrouter", "openai/o3-mini", [{ role: "user", content: "Hi" }], {
      settings: { temperature: 0.7, topP: 0.9, maxTokens: 40 },
    });
    expect(deltaText(openrouterReasoning)).toBe("Hi from OpenRouter");
    const openrouterReasoningRequest = findRequest("/openrouter/v1/chat/completions");
    expect(openrouterReasoningRequest.body.temperature).toBeUndefined();
    expect(openrouterReasoningRequest.body.top_p).toBeUndefined();
    expect(openrouterReasoningRequest.body.max_tokens).toBe(40);

    const freeEvents = await collect("freellmapi", "auto", [{ role: "user", content: "Hi" }]);
    expect(deltaText(freeEvents)).toBe("Hi from FreeLLMAPI");
    expect(findRequest("/freellmapi/v1/chat/completions").headers.authorization).toBe(`Bearer ${FREE_KEY}`);

    removeProviderOption("openrouter", "key");
    const missing = streamChatRound("openrouter", "google/gemma-3-27b-it:free", [{ role: "user", content: "Hi" }], {
      config: getConfig(),
    });
    await expect(missing).rejects.toBeInstanceOf(ChatBackendError);
    await expect(missing).rejects.toMatchObject({ status: 401 });
  });

  test("streams Anthropic Claude replies and tool calls", async () => {
    setProviderOption("anthropic", "key", ANTHROPIC_KEY);

    const textEvents = await collect(
      "anthropic",
      "claude-sonnet-4-5",
      [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Hi" },
      ],
      { settings: { maxTokens: 256, temperature: 0.1 } },
    );
    expect(deltaText(textEvents)).toBe("Hello Claude");
    expect(textEvents.find((event) => event.type === "done")).toEqual({ type: "done", finishReason: "stop" });
    const first = findRequest("/anthropic/v1/messages");
    expect(first.headers["x-api-key"]).toBe(ANTHROPIC_KEY);
    expect(first.headers["anthropic-version"]).toBe("2023-06-01");
    expect(first.body.model).toBe("claude-sonnet-4-5");
    expect(first.body.system).toBe("Be brief.");
    expect(first.body.max_tokens).toBe(256);
    expect(first.body.stream).toBe(true);
    expect(first.body.messages).toEqual([{ role: "user", content: [{ type: "text", text: "Hi" }] }]);

    // Anthropic accepts temperature 0..1 and top_p 0..1, even though Hydra allows temperature up to 2.
    const clampedEvents = await collect("anthropic", "claude-sonnet-4-5", [{ role: "user", content: "Hi" }], {
      settings: { temperature: 1.8, topP: 1.2 },
    });
    expect(deltaText(clampedEvents)).toBe("Hello Claude");
    const clampedRequest = requests.filter((item) => item.path === "/anthropic/v1/messages").at(-1)!;
    expect(clampedRequest.body.temperature).toBe(1);
    expect(clampedRequest.body.top_p).toBe(1);

    requests.length = 0;
    const toolEvents = await collect("anthropic", "claude-tools", [{ role: "user", content: "List files" }], {
      tools: [{ name: "workspace_list", description: "List files", parameters: { type: "object", properties: { path: { type: "string" } } } }],
    });
    expect(toolEvents.find((event) => event.type === "tool_calls")).toEqual({
      type: "tool_calls",
      calls: [{ id: "toolu_1", name: "workspace_list", arguments: "{\"path\":\"\"}" }],
    });
    expect(toolEvents.find((event) => event.type === "done")).toEqual({ type: "done", finishReason: "tool_calls" });
    const toolRequest = findRequest("/anthropic/v1/messages");
    expect(toolRequest.body.tools).toEqual([
      {
        name: "workspace_list",
        description: "List files",
        input_schema: { type: "object", properties: { path: { type: "string" } } },
      },
    ]);

    requests.length = 0;
    const followUp = await collect("anthropic", "claude-sonnet-4-5", [
      { role: "user", content: "List files" },
      { role: "assistant", content: "", toolCalls: [{ id: "toolu_1", name: "workspace_list", arguments: "{\"path\":\"\"}" }] },
      { role: "tool", content: "notes.txt", toolCallId: "toolu_1", toolName: "workspace_list" },
    ]);
    expect(deltaText(followUp)).toBe("Hello Claude");
    const followRequest = findRequest("/anthropic/v1/messages");
    expect(followRequest.body.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "List files" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "workspace_list", input: { path: "" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "notes.txt" }] },
    ]);
    void lastAnthropicBody;

    removeProviderOption("anthropic", "key");
    await expect(
      streamChatRound("anthropic", "claude-sonnet-4-5", [{ role: "user", content: "Hi" }], { config: getConfig() }),
    ).rejects.toMatchObject({ status: 401 });
  });
});

describe("local API detection", () => {
  test("finds Ollama, llama.cpp and FreeLLMAPI and maps them to chat providers", async () => {
    const { status, body } = await api("GET", "/api/online/detect");
    expect(status).toBe(200);

    const ollama = body.detected.find((item: any) => item.id === "ollama");
    expect(ollama).toMatchObject({ label: "Ollama", reachable: true, chatProvider: "ollama", url: `${mockBase}/ollama` });
    expect(ollama.models).toContain("qwen3:8b");

    const llamacpp = body.detected.find((item: any) => item.id === "llamacpp" && item.url === `${mockBase}/llamacpp`);
    expect(llamacpp).toBeTruthy();
    expect(llamacpp.chatProvider).toBe("llamacpp");
    expect(llamacpp.chatUrl).toBe(`${mockBase}/llamacpp`);
    expect(llamacpp.models).toContain("local-gguf");

    const freeLlm = body.detected.find((item: any) => item.id === "freellmapi");
    expect(freeLlm).toMatchObject({
      label: "FreeLLMAPI",
      reachable: true,
      chatProvider: "freellmapi",
      chatUrl: `${mockBase}/freellmapi`,
      modelCount: 0,
    });
    expect(freeLlm.hint).toContain("Add its unified key");

    setProviderOption("freellmapi", "key", FREE_KEY);
    const direct = await detectLocalApis({ config: getConfig(), timeoutMs: 500 });
    const freeWithKey = direct.find((item) => item.id === "freellmapi")!;
    expect(freeWithKey.models).toEqual(["auto", "deepseek-r1:free"]);
    expect(freeWithKey.hint).toContain("Its models appear in Chat");
    const freeModelsRequest = requests.filter((item) => item.path === "/freellmapi/v1/models").at(-1)!;
    expect(freeModelsRequest.headers.authorization).toBe(`Bearer ${FREE_KEY}`);
  });
});
