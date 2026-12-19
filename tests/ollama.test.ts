import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { resetConfigCache } from "../src/core/config.ts";
import { OllamaPullTracker } from "../src/engine/ollama-pulls.ts";
import { resetSharedRateLimiterForTests } from "../src/engine/limiter.ts";
import { resetDownloadManagerForTests } from "../src/engine/queue.ts";
import {
  OllamaError,
  deleteOllamaModel,
  getOllamaStatus,
  listOllamaModels,
  normalizeOllamaUrl,
  ollamaBaseUrl,
  parsePullLine,
  parseTagsResponse,
  pullOllamaModel,
  validateModelName,
  type OllamaPullEvent,
} from "../src/providers/ollama.ts";
import { resetOllamaPullTrackerForTests } from "../src/engine/ollama-pulls.ts";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function ndjsonStream(lines: string[], options: { delayMs?: number; signal?: AbortSignal } = {}): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const line of lines) {
        if (options.signal?.aborted) break;
        controller.enqueue(encoder.encode(`${line}\n`));
        if (options.delayMs) await Bun.sleep(options.delayMs);
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "application/x-ndjson" } });
}

const deletedNames: string[] = [];
const pullBodies: Array<unknown> = [];
let ollamaServer: ReturnType<typeof Bun.serve>;
let ollamaBase = "";
let appServer: ReturnType<typeof Bun.serve>;
let appBase = "";
let tempDir = "";

const originalEnv = {
  HYDRA_DATA_DIR: process.env.HYDRA_DATA_DIR,
  HYDRA_IN_DOCKER: process.env.HYDRA_IN_DOCKER,
  HYDRA_OLLAMA_URL: process.env.HYDRA_OLLAMA_URL,
};

function restoreEnv(): void {
  for (const key of Object.keys(originalEnv) as Array<keyof typeof originalEnv>) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

async function getJson(path: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`${appBase}${path}`);
  return { status: response.status, body: await response.json() };
}

async function sendJson(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const response = await fetch(`${appBase}${path}`, {
    method,
    ...(body !== undefined
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
  return { status: response.status, body: await response.json() };
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 6000, label = "condition"): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await Bun.sleep(10);
  }
  throw new Error(`waitFor timed out: ${label}`);
}

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "hydra-ollama-test-"));
  ollamaServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/version") return jsonResponse({ version: "0.5.7" });
      if (url.pathname === "/api/tags") {
        return jsonResponse({
          models: [
            {
              name: "qwen3:8b",
              size: 5_000_000_000,
              modified_at: "2026-01-02T03:04:05Z",
              digest: "sha256:abc",
              details: { family: "qwen3", parameter_size: "8.2B", quantization_level: "Q4_K_M" },
            },
            { name: "llama3.2:3b", size: 2_000_000_000, details: {} },
          ],
        });
      }
      if (url.pathname === "/api/delete" && req.method === "DELETE") {
        const body = (await req.json()) as { name?: string };
        deletedNames.push(String(body.name ?? ""));
        if (body.name === "missing:latest") {
          return jsonResponse({ error: "model 'missing:latest' not found" }, 404);
        }
        return jsonResponse({});
      }
      if (url.pathname === "/api/pull" && req.method === "POST") {
        const body = (await req.json()) as { model?: string };
        pullBodies.push(body);
        if (body.model === "missing:1b") {
          return ndjsonStream(['{"status":"pulling manifest"}', '{"error":"pull model manifest: file does not exist"}']);
        }
        if (body.model === "slow:1b") {
          return ndjsonStream(
            [
              '{"status":"pulling manifest"}',
              '{"status":"pulling sha256:aaa","digest":"sha256:aaa","total":1000,"completed":200}',
              '{"status":"pulling sha256:aaa","digest":"sha256:aaa","total":1000,"completed":1000}',
              '{"status":"success"}',
            ],
            { delayMs: 120 },
          );
        }
        if (body.model === "http500:1b") return jsonResponse({ error: "registry down" }, 500);
        return ndjsonStream([
          '{"status":"pulling manifest"}',
          '{"status":"pulling sha256:aaa","digest":"sha256:aaa","total":1000,"completed":400}',
          '{"status":"pulling sha256:bbb","digest":"sha256:bbb","total":500,"completed":100}',
          '{"status":"pulling sha256:bbb","digest":"sha256:bbb","total":500,"completed":500}',
          '{"status":"success"}',
        ]);
      }
      return jsonResponse({ error: "not found" }, 404);
    },
  });
  ollamaBase = `http://127.0.0.1:${ollamaServer.port}`;
});

afterAll(() => {
  ollamaServer.stop(true);
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  restoreEnv();
});

beforeEach(() => {
  process.env.HYDRA_DATA_DIR = tempDir;
  process.env.HYDRA_IN_DOCKER = "0";
  process.env.HYDRA_OLLAMA_URL = ollamaBase;
  resetConfigCache();
  resetOllamaPullTrackerForTests();
  resetDownloadManagerForTests();
  resetSharedRateLimiterForTests();
  deletedNames.length = 0;
  pullBodies.length = 0;
});

afterEach(() => {
  resetOllamaPullTrackerForTests();
});

describe("Ollama helper functions", () => {
  test("normalizeOllamaUrl accepts http(s) base URLs only", () => {
    expect(normalizeOllamaUrl("http://127.0.0.1:11434/")).toBe("http://127.0.0.1:11434");
    expect(normalizeOllamaUrl(" https://ollama.example.com/base/ ")).toBe("https://ollama.example.com/base");
    expect(normalizeOllamaUrl("http://user:pass@host:11434")).toBeNull();
    expect(normalizeOllamaUrl("http://host:11434?x=1")).toBeNull();
    expect(normalizeOllamaUrl("http://host:11434#x")).toBeNull();
    expect(normalizeOllamaUrl("ftp://host:11434")).toBeNull();
    expect(normalizeOllamaUrl("not a url")).toBeNull();
    expect(normalizeOllamaUrl(42)).toBeNull();
    expect(normalizeOllamaUrl(undefined)).toBeNull();
  });

  test("ollamaBaseUrl prefers HYDRA_OLLAMA_URL, then config, then localhost", () => {
    expect(ollamaBaseUrl()).toBe(ollamaBase);
    delete process.env.HYDRA_OLLAMA_URL;
    expect(ollamaBaseUrl()).toBe("http://127.0.0.1:11434");
    const config = { providerOptions: { ollama: { url: "http://config-host:11434/" } } } as any;
    expect(ollamaBaseUrl(config)).toBe("http://config-host:11434");
  });

  test("validateModelName accepts common references and rejects junk", () => {
    expect(validateModelName("qwen3:8b")).toBe("qwen3:8b");
    expect(validateModelName(" library/qwen3:latest ")).toBe("library/qwen3:latest");
    expect(validateModelName("my-model_1.0")).toBe("my-model_1.0");
    expect(() => validateModelName("")).toThrow(OllamaError);
    expect(() => validateModelName("bad name")).toThrow(OllamaError);
    expect(() => validateModelName("../../etc/passwd")).toThrow(OllamaError);
    expect(() => validateModelName("http://evil/model")).toThrow(OllamaError);
    expect(() => validateModelName("dir/")).toThrow(OllamaError);
    expect(() => validateModelName("a//b")).toThrow(OllamaError);
    expect(() => validateModelName("a".repeat(200))).toThrow(OllamaError);
    expect(() => validateModelName(123)).toThrow(OllamaError);
  });

  test("parseTagsResponse sorts, skips junk and keeps details", () => {
    const models = parseTagsResponse({
      models: [
        { name: "b:1b", size: 10, details: { family: "llama", parameter_size: "1B", quantization_level: "Q8_0" } },
        { model: "a:1b", size: -5 },
        { size: 3 },
        null,
      ],
    });
    expect(models.map((model) => model.name)).toEqual(["a:1b", "b:1b"]);
    expect(models[0]!.sizeBytes).toBe(0);
    expect(models[1]!.sizeBytes).toBe(10);
    expect(models[1]!.details.parameterSize).toBe("1B");
  });

  test("parsePullLine parses progress, errors and malformed lines", () => {
    expect(parsePullLine("")).toBeNull();
    expect(parsePullLine("not json")).toBeNull();
    expect(parsePullLine('{"status":"pulling","digest":"sha256:x","total":10,"completed":4}')).toEqual({
      status: "pulling",
      digest: "sha256:x",
      total: 10,
      completed: 4,
    });
    expect(parsePullLine('{"error":"file does not exist"}')).toEqual({ status: "", error: "file does not exist" });
    expect(parsePullLine('{"status":"success"}')).toEqual({ status: "success" });
  });
});

describe("Ollama provider against a mock server", () => {
  test("getOllamaStatus reports reachable and version", async () => {
    const status = await getOllamaStatus();
    expect(status.reachable).toBe(true);
    expect(status.version).toBe("0.5.7");
    expect(status.url).toBe(ollamaBase);
    expect(status.inDocker).toBe(false);
  });

  test("getOllamaStatus reports unreachable with a hint", async () => {
    process.env.HYDRA_OLLAMA_URL = "http://127.0.0.1:1";
    const status = await getOllamaStatus();
    expect(status.reachable).toBe(false);
    expect(status.version).toBeNull();
    expect(status.hint).toContain("Could not reach Ollama");
  });

  test("listOllamaModels and deleteOllamaModel call the mock", async () => {
    const models = await listOllamaModels();
    expect(models.map((model) => model.name)).toEqual(["llama3.2:3b", "qwen3:8b"]);
    expect(models[1]!.details.quantizationLevel).toBe("Q4_K_M");

    expect(await deleteOllamaModel("qwen3:8b")).toEqual({ ok: true, name: "qwen3:8b" });
    expect(deletedNames).toEqual(["qwen3:8b"]);
    await expect(deleteOllamaModel("missing:latest")).rejects.toThrow(/not found/);
  });

  test("pullOllamaModel streams progress and resolves on success", async () => {
    const events: OllamaPullEvent[] = [];
    await pullOllamaModel("demo:1b", { onEvent: (event) => events.push(event) });
    expect(events[0]!.status).toBe("pulling manifest");
    expect(events.some((event) => event.status === "success")).toBe(true);
    expect(pullBodies[0]).toEqual({ model: "demo:1b", stream: true });
  });

  test("pullOllamaModel maps stream errors and HTTP errors", async () => {
    await expect(pullOllamaModel("missing:1b")).rejects.toMatchObject({ status: 404 });
    await expect(pullOllamaModel("http500:1b")).rejects.toMatchObject({ status: 502 });
  });
});

describe("OllamaPullTracker", () => {
  test("tracks progress, speed, reuse and completion", async () => {
    let clock = 1000;
    let emit: ((event: OllamaPullEvent) => void) | null = null;
    let release: (() => void) | null = null;
    let runnerSignal: AbortSignal | null = null;
    const tracker = new OllamaPullTracker({
      clock: () => clock,
      runner: async (model, options) => {
        emit = options.onEvent;
        runnerSignal = options.signal;
        options.onEvent({ status: "pulling manifest" });
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        if (options.signal.aborted) throw new Error("aborted");
      },
    });

    const { pull, reused } = tracker.start("qwen3:8b");
    expect(reused).toBe(false);
    expect(pull.status).toBe("running");
    expect(runnerSignal).not.toBeNull();
    const second = tracker.start("qwen3:8b");
    expect(second.reused).toBe(true);
    expect(second.pull.id).toBe(pull.id);

    clock = 2000;
    emit!({ status: "pulling sha256:aaa", digest: "sha256:aaa", total: 1000, completed: 400 });
    clock = 3000;
    emit!({ status: "pulling sha256:bbb", digest: "sha256:bbb", total: 1000, completed: 1000 });
    const mid = tracker.get(pull.id)!;
    expect(mid.bytesDone).toBe(1400);
    expect(mid.bytesTotal).toBe(2000);
    expect(mid.percent).toBe(70);
    // First sample (t=1000, 0 bytes) to last (t=3000, 1400 bytes) = 700 B/s.
    expect(mid.speedBps).toBe(700);

    release!();
    await waitFor(() => tracker.get(pull.id)?.status === "done", 2000, "pull done");
    const done = tracker.get(pull.id)!;
    expect(done.percent).toBe(100);
    expect(done.bytesDone).toBe(2000);
    expect(done.speedBps).toBe(0);
    expect(done.finishedAt).not.toBeNull();

    const snap = tracker.snapshot();
    expect(snap.activeCount).toBe(0);
    expect(snap.pulls).toHaveLength(1);
    tracker.shutdown();
  });

  test("records runner errors and supports abort", async () => {
    const failing = new OllamaPullTracker({
      runner: async () => {
        throw new OllamaError("boom", 502);
      },
    });
    const { pull } = failing.start("bad:1b");
    await waitFor(() => failing.get(pull.id)?.status === "error", 2000, "pull error");
    expect(failing.get(pull.id)!.error).toContain("boom");

    let aborted = false;
    const hanging = new OllamaPullTracker({
      runner: (model, options) =>
        new Promise<void>((resolve, reject) => {
          options.signal.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        }),
    });
    const { pull: slow } = hanging.start("slow:1b");
    const stopped = hanging.abort(slow.id);
    expect(stopped.status).toBe("aborted");
    await waitFor(() => aborted, 1000, "runner aborted");
    expect(() => hanging.abort("missing-id")).toThrow(OllamaError);
    hanging.shutdown();
  });
});

describe("Ollama API routes", () => {
  beforeAll(() => {
    appServer = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: createApp() });
    appBase = `http://127.0.0.1:${appServer.port}`;
  });

  afterAll(() => {
    appServer.stop(true);
  });

  test("status and models routes", async () => {
    const status = await getJson("/api/ollama/status");
    expect(status.status).toBe(200);
    expect(status.body.reachable).toBe(true);
    expect(status.body.version).toBe("0.5.7");

    const models = await getJson("/api/ollama/models");
    expect(models.status).toBe(200);
    expect(models.body.models).toHaveLength(2);
  });

  test("delete route validates input and maps 404", async () => {
    expect((await sendJson("DELETE", "/api/ollama/models", { name: "qwen3:8b" })).status).toBe(200);
    const missing = await sendJson("DELETE", "/api/ollama/models", { name: "missing:latest" });
    expect(missing.status).toBe(404);
    expect(missing.body.error).toContain("not found");
    expect((await sendJson("DELETE", "/api/ollama/models", { name: "" })).status).toBe(400);
    expect((await sendJson("DELETE", "/api/ollama/models", { name: "qwen3:8b", extra: 1 })).status).toBe(400);
    expect((await sendJson("DELETE", "/api/ollama/models", { name: "bad name" })).status).toBe(400);
    expect((await sendJson("DELETE", "/api/ollama/models", {})).status).toBe(400);
  });

  test("pull route starts a pull, reports progress and reuses a running pull", async () => {
    const started = await sendJson("POST", "/api/ollama/pulls", { model: "slow:1b" });
    expect(started.status).toBe(200);
    expect(started.body.reused).toBe(false);
    expect(started.body.pull.status).toBe("running");

    const again = await sendJson("POST", "/api/ollama/pulls", { model: "slow:1b" });
    expect(again.status).toBe(200);
    expect(again.body.reused).toBe(true);
    expect(again.body.pull.id).toBe(started.body.pull.id);

    await waitFor(async () => {
      const snapshot = await getJson("/api/ollama/pulls");
      const pull = snapshot.body.pulls.find((item: any) => item.id === started.body.pull.id);
      return pull && pull.status === "done";
    }, 4000, "pull done");

    const result = await sendJson("POST", "/api/ollama/pulls", { model: "demo:1b" });
    expect(result.status).toBe(200);
  });

  test("pull route maps missing models and validates input", async () => {
    const missing = await sendJson("POST", "/api/ollama/pulls", { model: "missing:1b" });
    expect(missing.status).toBe(200);
    const id = missing.body.pull.id;
    await waitFor(async () => {
      const snapshot = await getJson("/api/ollama/pulls");
      const pull = snapshot.body.pulls.find((item: any) => item.id === id);
      return pull && pull.status === "error";
    }, 4000, "missing pull error");
    const snapshot = await getJson("/api/ollama/pulls");
    const failed = snapshot.body.pulls.find((item: any) => item.id === id);
    expect(failed.error).toContain("not found");

    expect((await sendJson("POST", "/api/ollama/pulls", { model: "" })).status).toBe(400);
    expect((await sendJson("POST", "/api/ollama/pulls", { model: "bad name" })).status).toBe(400);
    expect((await sendJson("POST", "/api/ollama/pulls", { model: "qwen3:8b", extra: true })).status).toBe(400);
    expect((await sendJson("POST", "/api/ollama/pulls", {})).status).toBe(400);
    expect((await sendJson("POST", `/api/ollama/pulls/${id}/abort`)).status).toBe(200);
    expect((await sendJson("POST", "/api/ollama/pulls/does-not-exist/abort")).status).toBe(404);
  });
});
