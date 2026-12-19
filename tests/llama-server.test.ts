import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { defaultConfig, getConfig, resetConfigCache } from "../src/core/config.ts";
import {
  LlamaServerError,
  LlamaServerManager,
  resetLlamaServerManagerForTests,
  resolveLlamaServerBinary,
  stripAnsi,
  type LlamaServerBinary,
  type ManagedProcess,
  type SpawnProcess,
} from "../src/engine/llama-server.ts";
import type { ScannedModel } from "../src/harness/scan.ts";
import { buildLibrary, deleteLibraryFile } from "../src/library/local.ts";

const originalEnv = {
  HYDRA_DATA_DIR: process.env.HYDRA_DATA_DIR,
  HYDRA_LLAMACPP_URL: process.env.HYDRA_LLAMACPP_URL,
  HYDRA_LLAMA_SERVER_BIN: process.env.HYDRA_LLAMA_SERVER_BIN,
};

const tempRoots: string[] = [];
let dataDir = "";

function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix)).replace(/\\/g, "/");
  tempRoots.push(dir);
  return dir;
}

const MODEL_PATH = "/data/models/qwen3-q4.gguf";

function scanned(): ScannedModel[] {
  return [
    {
      key: `llamacpp:${MODEL_PATH}`,
      name: "qwen3-q4",
      file: "qwen3-q4.gguf",
      provider: "llamacpp",
      quant: "Q4_K_M",
      sizeBytes: 4096,
      path: MODEL_PATH,
      hostPath: null,
      persistent: true,
      isMmproj: false,
      sourceRepo: null,
      revision: null,
      license: null,
      sha256: null,
      verified: null,
      modifiedAt: null,
    },
    {
      key: "llamacpp:/data/models/mmproj-f16.gguf",
      name: "mmproj",
      file: "mmproj-f16.gguf",
      provider: "llamacpp",
      quant: "F16",
      sizeBytes: 1024,
      path: "/data/models/mmproj-f16.gguf",
      hostPath: null,
      persistent: true,
      isMmproj: true,
      sourceRepo: null,
      revision: null,
      license: null,
      sha256: null,
      verified: null,
      modifiedAt: null,
    },
  ];
}

interface FakeProc {
  proc: ManagedProcess;
  killCount: () => number;
  pushOut: (text: string) => void;
  exit: (code: number) => void;
  closed: () => boolean;
}

function makeFakeProc(pid = 4242): FakeProc {
  let resolveExit!: (code: number) => void;
  const exited = new Promise<number>((resolve) => {
    resolveExit = resolve;
  });
  let killed = 0;
  let isClosed = false;
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stdout = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const close = () => {
    if (isClosed) return;
    isClosed = true;
    try {
      controller.close();
    } catch {
      // already closed
    }
  };
  const proc: ManagedProcess = {
    pid,
    stdout,
    stderr: null,
    kill(signal?: number | NodeJS.Signals) {
      killed += 1;
      close();
      resolveExit(signal === 9 ? 137 : 0);
    },
    exited,
  };
  return {
    proc,
    killCount: () => killed,
    pushOut: (text: string) => controller.enqueue(new TextEncoder().encode(text)),
    exit: (code: number) => {
      close();
      resolveExit(code);
    },
    closed: () => isClosed,
  };
}

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("Timed out waiting for condition");
    await Bun.sleep(5);
  }
}

function binary(style: "llama-server" | "llama" = "llama-server"): LlamaServerBinary {
  return { path: style === "llama" ? "/opt/llama" : "/opt/llama-server", style, source: "path" };
}

beforeEach(() => {
  dataDir = makeTemp("hydra-llama-");
  process.env.HYDRA_DATA_DIR = dataDir;
  delete process.env.HYDRA_LLAMACPP_URL;
  resetConfigCache();
});

afterAll(() => {
  resetLlamaServerManagerForTests();
  resetConfigCache();
  for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("llama-server binary resolution", () => {
  test("prefers env, then config, then PATH, then known folders", () => {
    const dir = makeTemp("hydra-bins-");
    const serverBin = `${dir}/llama-server`;
    const llamaBin = `${dir}/llama`;
    writeFileSync(serverBin, "");
    writeFileSync(llamaBin, "");

    const config = defaultConfig(dir);
    const envHit = resolveLlamaServerBinary(config, {
      env: { HYDRA_LLAMA_SERVER_BIN: serverBin },
      which: () => null,
      home: dir,
      platform: "linux",
    });
    expect(envHit).toEqual({ path: serverBin, style: "llama-server", source: "env" });

    const withConfig = {
      ...config,
      providerOptions: { llamacpp: { serverBin: llamaBin } },
    };
    const configHit = resolveLlamaServerBinary(withConfig, {
      env: {},
      which: () => serverBin,
      home: dir,
      platform: "linux",
    });
    expect(configHit).toEqual({ path: llamaBin, style: "llama", source: "config" });

    const fromPath = resolveLlamaServerBinary(config, {
      env: {},
      which: (name) => (name === "llama" ? llamaBin : null),
      home: dir,
      platform: "linux",
    });
    expect(fromPath).toEqual({ path: llamaBin, style: "llama", source: "path" });

    const none = resolveLlamaServerBinary(config, {
      env: {},
      which: () => null,
      home: makeTemp("hydra-home-empty-"),
      platform: "linux",
    });
    expect(none).toBeNull();
  });

  test("finds known install folders", () => {
    const home = makeTemp("hydra-home-");
    mkdirSync(`${home}/.local/bin`, { recursive: true });
    const known = `${home}/.local/bin/llama.exe`;
    writeFileSync(known, "");
    const config = defaultConfig(home);
    const hit = resolveLlamaServerBinary(config, {
      env: {},
      which: () => null,
      home,
      platform: "win32",
    });
    expect(hit).toEqual({ path: known, style: "llama", source: "known" });
  });

  test("strips ANSI escape codes from output", () => {
    expect(stripAnsi("\u001b[32mready\u001b[0m plain")).toBe("ready plain");
  });
});

describe("LlamaServerManager", () => {
  test("validates input and a missing binary before spawning", () => {
    let spawns = 0;
    const spawn: SpawnProcess = () => {
      spawns += 1;
      return makeFakeProc().proc;
    };
    const empty = new LlamaServerManager({
      scan: () => scanned(),
      resolveBinary: () => null,
      spawn,
      fetchImpl: (async () => new Response("no", { status: 503 })) as unknown as typeof fetch,
    });
    expect(() => empty.start({ key: "" })).toThrow(LlamaServerError);
    expect(() => empty.start({ key: "nope" })).toThrow("Model not found");
    expect(() => empty.start({ key: "llamacpp:/data/models/mmproj-f16.gguf" })).toThrow("vision projector");
    expect(() => empty.start({ key: `llamacpp:${MODEL_PATH}`, port: 80 })).toThrow("port");
    expect(() => empty.start({ key: `llamacpp:${MODEL_PATH}`, port: 1.5 })).toThrow("port");
    expect(() => empty.start({ key: `llamacpp:${MODEL_PATH}`, contextSize: 100 })).toThrow("contextSize");

    let missing: unknown = null;
    try {
      empty.start({ key: `llamacpp:${MODEL_PATH}` });
    } catch (error) {
      missing = error;
    }
    expect(missing).toBeInstanceOf(LlamaServerError);
    expect((missing as LlamaServerError).status).toBe(400);
    if (missing instanceof Error) expect(missing.message).toContain("was not found");
    expect(spawns).toBe(0);
  });

  test("starts llama-server, waits for readiness, logs output, and stops", async () => {
    const calls: string[][] = [];
    const fake = makeFakeProc(5555);
    let fetches = 0;
    const spawn: SpawnProcess = (argv) => {
      calls.push(argv);
      return fake.proc;
    };
    const manager = new LlamaServerManager({
      scan: () => scanned(),
      resolveBinary: () => binary("llama-server"),
      spawn,
      pollIntervalMs: 5,
      readyTimeoutMs: 1500,
      fetchImpl: (async () => {
        fetches += 1;
        if (fetches < 3) throw new TypeError("connect failed");
        return Response.json({ object: "list", data: [] });
      }) as unknown as typeof fetch,
    });

    const started = manager.start({ key: `llamacpp:${MODEL_PATH}`, port: 8081, contextSize: 8192 });
    expect(calls).toEqual([["/opt/llama-server", "-m", MODEL_PATH, "--host", "127.0.0.1", "--port", "8081", "-c", "8192"]]);
    expect(started.status).toBe("starting");
    expect(started.pid).toBe(5555);
    expect(started.modelName).toBe("qwen3-q4");
    expect(started.chatUrl).toBe("http://127.0.0.1:8081");
    expect(started.chatUrlFromEnv).toBe(false);
    expect(getConfig().providerOptions.llamacpp).toEqual({ url: "http://127.0.0.1:8081" });

    let second: unknown = null;
    try {
      manager.start({ key: `llamacpp:${MODEL_PATH}` });
    } catch (error) {
      second = error;
    }
    expect(second).toBeInstanceOf(LlamaServerError);
    expect((second as LlamaServerError).status).toBe(409);

    await waitFor(() => manager.getState().status === "running");
    expect(manager.getState().status).toBe("running");
    expect(fetches).toBeGreaterThanOrEqual(3);

    fake.pushOut("\u001b[32mloading model\u001b[0m\n");
    await waitFor(() => manager.getState().outputTail.includes("loading model"));
    expect(manager.getState().outputTail).not.toContain("\u001b[");

    const stopped = await manager.stop();
    expect(stopped.status).toBe("stopped");
    expect(stopped.pid).toBeNull();
    expect(fake.killCount()).toBeGreaterThanOrEqual(1);
    expect(manager.getState().status).toBe("stopped");
  });

  test("uses `llama serve` for the new command", async () => {
    const calls: string[][] = [];
    const manager = new LlamaServerManager({
      scan: () => scanned(),
      resolveBinary: () => binary("llama"),
      spawn: (argv) => {
        calls.push(argv);
        return makeFakeProc().proc;
      },
      pollIntervalMs: 5,
      readyTimeoutMs: 100,
      fetchImpl: (async () => new Response("not ready", { status: 503 })) as unknown as typeof fetch,
    });
    manager.start({ key: `llamacpp:${MODEL_PATH}`, port: 9931, contextSize: 16384 });
    expect(calls[0]).toEqual(["/opt/llama", "serve", "-m", MODEL_PATH, "--host", "127.0.0.1", "--port", "9931", "-c", "16384"]);
    await manager.stop();
  });

  test("reports a process that exits with an error", async () => {
    const fake = makeFakeProc(777);
    const manager = new LlamaServerManager({
      scan: () => scanned(),
      resolveBinary: () => binary(),
      spawn: () => fake.proc,
      pollIntervalMs: 5,
      readyTimeoutMs: 500,
      fetchImpl: (async () => new Response("no", { status: 503 })) as unknown as typeof fetch,
    });
    manager.start({ key: `llamacpp:${MODEL_PATH}` });
    fake.exit(3);
    await waitFor(() => manager.getState().status === "error");
    expect(manager.getState().error).toContain("exit code 3");
    expect(manager.getState().pid).toBeNull();
  });

  test("a failed start does not lock the model in the library", async () => {
    const dir = makeTemp("hydra-lib-lock-");
    const modelPath = `${dir}/demo.gguf`;
    writeFileSync(modelPath, "GGUF");
    const base = scanned()[0]!;
    const entry: ScannedModel = { ...base, key: `llamacpp:${modelPath}`, path: modelPath, file: "demo.gguf" };
    const fake = makeFakeProc(4321);
    const manager = resetLlamaServerManagerForTests({
      scan: () => [entry],
      resolveBinary: () => binary(),
      spawn: () => fake.proc,
      pollIntervalMs: 5,
      readyTimeoutMs: 500,
      fetchImpl: (async () => new Response("no", { status: 503 })) as unknown as typeof fetch,
    });
    manager.start({ key: entry.key });
    const whileStarting = await buildLibrary({ scan: () => [entry], listOllama: async () => [] });
    expect(whileStarting.files[0]!.inUse).toBe(true);
    fake.exit(1);
    await waitFor(() => manager.getState().status === "error");
    const afterFailure = await buildLibrary({ scan: () => [entry], listOllama: async () => [] });
    expect(afterFailure.files[0]!.inUse).toBe(false);
    const deleted = deleteLibraryFile(entry.key, { scan: () => [entry] });
    expect(deleted.ok).toBe(true);
    expect(existsSync(modelPath)).toBe(false);
    resetLlamaServerManagerForTests();
  });

  test("times out when the server never answers", async () => {
    const fake = makeFakeProc(888);
    const manager = new LlamaServerManager({
      scan: () => scanned(),
      resolveBinary: () => binary(),
      spawn: () => fake.proc,
      pollIntervalMs: 5,
      readyTimeoutMs: 30,
      fetchImpl: (async () => {
        throw new TypeError("connect failed");
      }) as unknown as typeof fetch,
    });
    manager.start({ key: `llamacpp:${MODEL_PATH}` });
    await waitFor(() => manager.getState().status === "error");
    expect(manager.getState().error).toContain("did not answer in time");
    expect(manager.getState().pid).toBeNull();
    expect(fake.killCount()).toBeGreaterThanOrEqual(1);
  });
});

describe("llama-server routes", () => {
  test("GET state, POST start, poll, POST stop", async () => {
    const calls: string[][] = [];
    resetLlamaServerManagerForTests({
      scan: () => scanned(),
      resolveBinary: () => binary("llama-server"),
      spawn: (argv) => {
        calls.push(argv);
        return makeFakeProc(999).proc;
      },
      pollIntervalMs: 5,
      readyTimeoutMs: 1000,
      fetchImpl: (async () => Response.json({ data: [] })) as unknown as typeof fetch,
    });
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: createApp() });
    const base = `http://127.0.0.1:${server.port}`;
    try {
      const initial = await fetch(`${base}/api/llama-server`);
      expect(initial.status).toBe(200);
      const initialBody = (await initial.json()) as any;
      expect(initialBody.server.status).toBe("stopped");
      expect(initialBody.binary).toMatchObject({ path: "/opt/llama-server", style: "llama-server" });
      expect(typeof initialBody.inDocker).toBe("boolean");

      const post = (path: string, body: unknown) =>
        fetch(`${base}${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });

      expect((await post("/api/llama-server/start", {})).status).toBe(400);
      expect((await post("/api/llama-server/start", { key: "x", extra: 1 })).status).toBe(400);
      expect((await post("/api/llama-server/start", { key: "missing-model-key" })).status).toBe(404);

      const start = await post("/api/llama-server/start", {
        key: `llamacpp:${MODEL_PATH}`,
        port: 8081,
        contextSize: 4096,
      });
      expect(start.status).toBe(202);
      const startBody = (await start.json()) as any;
      expect(startBody.server.status).toBe("starting");
      expect(calls).toHaveLength(1);

      let state: any = null;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        state = ((await (await fetch(`${base}/api/llama-server`)).json()) as any).server;
        if (state.status === "running") break;
        await Bun.sleep(10);
      }
      expect(state.status).toBe("running");

      const stop = await post("/api/llama-server/stop", {});
      expect(stop.status).toBe(200);
      expect(((await stop.json()) as any).server.status).toBe("stopped");
    } finally {
      server.stop(true);
      resetLlamaServerManagerForTests();
    }
  });
});
