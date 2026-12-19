import { statSync } from "node:fs";
import os from "node:os";
import { getConfig, setProviderOption, type AppConfig } from "../core/config.ts";
import { scanModels, type ScannedModel } from "../harness/scan.ts";
import { normalizeOpenAiUrl } from "../chat/backends.ts";

/**
 * Managed llama-server process. The user picks a GGUF model from the local
 * library and Hydra starts llama-server (or the newer `llama serve`) for it
 * with a fixed argument list. One managed server at a time.
 */

export const DEFAULT_LLAMA_SERVER_PORT = 8081;
export const LLAMA_SERVER_POLL_MS = 400;
export const LLAMA_SERVER_READY_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_TAIL = 4000;

export type LlamaBinaryStyle = "llama-server" | "llama";

export interface LlamaServerBinary {
  path: string;
  style: LlamaBinaryStyle;
  source: "env" | "config" | "path" | "known";
}

export type LlamaServerStatus = "stopped" | "starting" | "running" | "error";

export interface LlamaServerState {
  status: LlamaServerStatus;
  pid: number | null;
  modelKey: string | null;
  modelPath: string | null;
  modelName: string | null;
  port: number | null;
  contextSize: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  outputTail: string;
  binary: string | null;
  binaryStyle: LlamaBinaryStyle | null;
  chatUrl: string | null;
  chatUrlFromEnv: boolean;
}

export class LlamaServerError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "LlamaServerError";
    this.status = status;
  }
}

export interface ManagedProcess {
  pid: number;
  stdout: ReadableStream<Uint8Array> | null;
  stderr: ReadableStream<Uint8Array> | null;
  kill: (signal?: number | NodeJS.Signals) => void;
  exited: Promise<number>;
}

export type SpawnProcess = (argv: string[]) => ManagedProcess;

/** Run a fixed argument list with pipes. Never uses a shell. */
export const defaultSpawnProcess: SpawnProcess = (argv) => {
  const proc = Bun.spawn(argv, {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
  });
  return {
    pid: proc.pid,
    stdout: proc.stdout as ReadableStream<Uint8Array> | null,
    stderr: proc.stderr as ReadableStream<Uint8Array> | null,
    kill: (signal?: number | NodeJS.Signals) => {
      try {
        proc.kill(signal as never);
      } catch {
        // process already gone
      }
    },
    exited: proc.exited,
  };
};

function fileExists(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function styleForPath(path: string): LlamaBinaryStyle {
  const base = path.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
  return base.startsWith("llama-server") ? "llama-server" : "llama";
}

function homePath(home: string, suffix: string): string {
  const cleanHome = home.replace(/\\/g, "/").replace(/\/+$/, "");
  return `${cleanHome}/${suffix}`;
}

function localAppDataPath(env: Record<string, string | undefined>, home: string): string {
  const fromEnv = env.LOCALAPPDATA?.trim();
  if (fromEnv) return fromEnv.replace(/\\/g, "/").replace(/\/+$/, "");
  return `${home.replace(/\\/g, "/").replace(/\/+$/, "")}/AppData/Local`;
}

/**
 * Find llama-server or the new `llama` command:
 * HYDRA_LLAMA_SERVER_BIN, saved setting, PATH, then common install folders.
 */
export function resolveLlamaServerBinary(
  config: AppConfig = getConfig(),
  options: {
    env?: Record<string, string | undefined>;
    which?: (name: string) => string | null;
    home?: string;
    platform?: NodeJS.Platform;
  } = {},
): LlamaServerBinary | null {
  const env = options.env ?? process.env;
  const which = options.which ?? ((name: string) => {
    try {
      return Bun.which(name) ?? null;
    } catch {
      return null;
    }
  });
  const home = options.home ?? os.homedir();
  const platform = options.platform ?? process.platform;

  const fromEnv = env.HYDRA_LLAMA_SERVER_BIN?.trim();
  if (fromEnv && fileExists(fromEnv)) {
    return { path: fromEnv, style: styleForPath(fromEnv), source: "env" };
  }

  const optionsRecord = config.providerOptions?.llamacpp;
  const fromConfig =
    optionsRecord && typeof optionsRecord === "object" && !Array.isArray(optionsRecord)
      ? (optionsRecord as Record<string, unknown>).serverBin
      : undefined;
  if (typeof fromConfig === "string" && fromConfig.trim() && fileExists(fromConfig.trim())) {
    const path = fromConfig.trim();
    return { path, style: styleForPath(path), source: "config" };
  }

  for (const name of ["llama-server", "llama"]) {
    const found = which(name);
    if (found && fileExists(found)) return { path: found, style: styleForPath(found), source: "path" };
  }

  const candidates: string[] = [];
  if (platform === "win32") {
    const local = localAppDataPath(env, home);
    candidates.push(
      `${local}/Microsoft/WinGet/Links/llama-server.exe`,
      `${local}/Microsoft/WinGet/Links/llama.exe`,
      homePath(home, ".local/bin/llama-server.exe"),
      homePath(home, ".local/bin/llama.exe"),
      homePath(home, ".llama-app/llama.exe"),
      homePath(home, ".llama-app/llama"),
    );
  } else {
    candidates.push(
      homePath(home, ".local/bin/llama-server"),
      homePath(home, ".local/bin/llama"),
      homePath(home, ".llama-app/llama"),
      "/usr/local/bin/llama-server",
      "/usr/local/bin/llama",
      "/opt/homebrew/bin/llama-server",
      "/opt/homebrew/bin/llama",
      "/usr/bin/llama-server",
    );
  }
  for (const candidate of candidates) {
    if (fileExists(candidate)) return { path: candidate, style: styleForPath(candidate), source: "known" };
  }
  return null;
}

/** Remove ANSI escape sequences so logs read cleanly in the UI. */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\u001b\][^\u0007]*\u0007/g, "");
}

function initialState(): LlamaServerState {
  return {
    status: "stopped",
    pid: null,
    modelKey: null,
    modelPath: null,
    modelName: null,
    port: null,
    contextSize: null,
    startedAt: null,
    finishedAt: null,
    error: null,
    outputTail: "",
    binary: null,
    binaryStyle: null,
    chatUrl: null,
    chatUrlFromEnv: false,
  };
}

export interface LlamaServerStartInput {
  /** Scanned model key, for example "llamacpp:/data/llamacpp/qwen.gguf". */
  key: string;
  port?: number;
  contextSize?: number;
}

export interface LlamaServerManagerOptions {
  spawn?: SpawnProcess;
  fetchImpl?: typeof fetch;
  readyTimeoutMs?: number;
  pollIntervalMs?: number;
  scan?: () => ScannedModel[];
  resolveBinary?: () => LlamaServerBinary | null;
}

export class LlamaServerManager {
  private state: LlamaServerState = initialState();
  private process: ManagedProcess | null = null;
  private generation = 0;
  private readonly spawnFn: SpawnProcess;
  private readonly fetchFn: typeof fetch;
  private readonly readyTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly scanFn: () => ScannedModel[];
  private readonly resolveBinaryFn: () => LlamaServerBinary | null;

  constructor(options: LlamaServerManagerOptions = {}) {
    this.spawnFn = options.spawn ?? defaultSpawnProcess;
    this.fetchFn = options.fetchImpl ?? fetch;
    this.readyTimeoutMs = options.readyTimeoutMs ?? LLAMA_SERVER_READY_TIMEOUT_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? LLAMA_SERVER_POLL_MS;
    this.scanFn = options.scan ?? (() => scanModels());
    this.resolveBinaryFn = options.resolveBinary ?? (() => resolveLlamaServerBinary());
  }

  getState(): LlamaServerState {
    return { ...this.state };
  }

  binary(): LlamaServerBinary | null {
    return this.resolveBinaryFn();
  }

  start(input: LlamaServerStartInput): LlamaServerState {
    if (this.state.status === "starting" || this.state.status === "running") {
      throw new LlamaServerError("llama-server is already running from Hydra. Stop it before you start another model.", 409);
    }
    if (typeof input.key !== "string" || !input.key.trim()) {
      throw new LlamaServerError("key is required. Pick a local GGUF model.", 400);
    }
    const model = this.scanFn().find((item) => item.key === input.key);
    if (!model) throw new LlamaServerError("Model not found in the local library. Refresh the library and try again.", 404);
    if (model.isMmproj) throw new LlamaServerError("This is a vision projector file, not a chat model. Pick the main GGUF file.", 400);

    let port = DEFAULT_LLAMA_SERVER_PORT;
    if (input.port !== undefined && input.port !== null) {
      if (typeof input.port !== "number" || !Number.isInteger(input.port) || input.port < 1024 || input.port > 65535) {
        throw new LlamaServerError("port must be a whole number from 1024 to 65535.", 400);
      }
      port = input.port;
    }

    let contextSize = 8192;
    if (input.contextSize !== undefined && input.contextSize !== null) {
      if (typeof input.contextSize !== "number" || !Number.isInteger(input.contextSize) || input.contextSize < 512 || input.contextSize > 1_048_576) {
        throw new LlamaServerError("contextSize must be a whole number from 512 to 1048576.", 400);
      }
      contextSize = input.contextSize;
    }

    const binary = this.resolveBinaryFn();
    if (!binary) {
      throw new LlamaServerError(
        "llama-server was not found. Install llama.cpp in the Install tab, or set the llama-server path in Chat → Server settings.",
        400,
      );
    }

    const args = ["-m", model.path, "--host", "127.0.0.1", "--port", String(port), "-c", String(contextSize)];
    const argv = binary.style === "llama" ? [binary.path, "serve", ...args] : [binary.path, ...args];

    let proc: ManagedProcess;
    try {
      proc = this.spawnFn(argv);
    } catch (error) {
      throw new LlamaServerError(`Could not start llama-server: ${error instanceof Error ? error.message : String(error)}`, 500);
    }

    const generation = ++this.generation;
    let chatUrl: string | null = null;
    try {
      chatUrl = `http://127.0.0.1:${port}`;
      setProviderOption("llamacpp", "url", chatUrl);
    } catch {
      // The server still starts if saving the chat URL fails.
    }

    this.process = proc;
    this.state = {
      status: "starting",
      pid: proc.pid,
      modelKey: model.key,
      modelPath: model.path,
      modelName: model.name,
      port,
      contextSize,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      outputTail: "",
      binary: binary.path,
      binaryStyle: binary.style,
      chatUrl,
      chatUrlFromEnv: Boolean(normalizeOpenAiUrl(process.env.HYDRA_LLAMACPP_URL)),
    };

    void this.readOutput(proc.stdout, generation);
    void this.readOutput(proc.stderr, generation);

    void proc.exited
      .then((code) => {
        if (generation !== this.generation) return;
        if (this.state.status === "starting" || this.state.status === "running") {
          this.process = null;
          this.state.pid = null;
          this.state.finishedAt = new Date().toISOString();
          if (code === 0) {
            this.state.status = "stopped";
            this.state.error = null;
          } else {
            this.state.status = "error";
            this.state.error = `llama-server stopped with exit code ${code}.`;
          }
        }
      })
      .catch((error: unknown) => {
        if (generation !== this.generation) return;
        if (this.state.status === "starting" || this.state.status === "running") {
          this.process = null;
          this.state.pid = null;
          this.state.status = "error";
          this.state.error = error instanceof Error ? error.message : String(error);
          this.state.finishedAt = new Date().toISOString();
        }
      });

    void this.waitUntilReady(generation, port);
    return this.getState();
  }

  private async readOutput(stream: ReadableStream<Uint8Array> | null, generation: number): Promise<void> {
    if (!stream) return;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (generation !== this.generation) return;
        if (value && value.length > 0) this.appendOutput(decoder.decode(value, { stream: true }));
      }
    } catch {
      // stream closed
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }
  }

  private appendOutput(chunk: string): void {
    const clean = stripAnsi(chunk);
    if (!clean) return;
    const next = this.state.outputTail + clean;
    this.state.outputTail = next.length > MAX_OUTPUT_TAIL ? next.slice(-MAX_OUTPUT_TAIL) : next;
  }

  private async waitUntilReady(generation: number, port: number): Promise<void> {
    const deadline = Date.now() + this.readyTimeoutMs;
    while (Date.now() < deadline) {
      if (generation !== this.generation) return;
      if (this.state.status !== "starting") return;
      try {
        const response = await this.fetchFn(`http://127.0.0.1:${port}/v1/models`, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(1500),
        });
        if (response.ok) {
          await response.body?.cancel().catch(() => {});
          if (generation === this.generation && this.state.status === "starting") {
            this.state.status = "running";
          }
          return;
        }
        await response.body?.cancel().catch(() => {});
      } catch {
        // not ready yet
      }
      await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
    }
    if (generation === this.generation && this.state.status === "starting") {
      this.state.status = "error";
      this.state.error = "llama-server did not answer in time. Read its output below.";
      this.state.finishedAt = new Date().toISOString();
      this.state.pid = null;
      try {
        this.process?.kill();
      } catch {
        // ignore
      }
      this.process = null;
    }
  }

  async stop(): Promise<LlamaServerState> {
    const proc = this.process;
    this.generation += 1;
    this.process = null;
    if (proc) {
      try {
        proc.kill();
      } catch {
        // ignore
      }
      const exited = await Promise.race([
        proc.exited.then(() => true).catch(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000)),
      ]);
      if (!exited) {
        try {
          proc.kill(9);
        } catch {
          // ignore
        }
      }
    }
    const hadRun = this.state.status !== "stopped";
    this.state = {
      ...this.state,
      status: "stopped",
      pid: null,
      error: null,
      finishedAt: hadRun ? new Date().toISOString() : this.state.finishedAt,
    };
    return this.getState();
  }

  /** Stop the process without waiting (server shutdown). */
  shutdown(): void {
    this.generation += 1;
    const proc = this.process;
    this.process = null;
    if (proc) {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }
    this.state = { ...this.state, status: "stopped", pid: null };
  }
}

let manager: LlamaServerManager | null = null;

export function getLlamaServerManager(): LlamaServerManager {
  if (!manager) manager = new LlamaServerManager();
  return manager;
}

/** Test helper: replace the shared manager (with fake spawn/fetch) or reset it. */
export function resetLlamaServerManagerForTests(options?: LlamaServerManagerOptions | LlamaServerManager): LlamaServerManager {
  manager?.shutdown();
  manager = options instanceof LlamaServerManager ? options : new LlamaServerManager(options ?? {});
  return manager;
}

/** Called on server shutdown; does nothing when the manager was never created. */
export function shutdownManagedLlamaServer(): void {
  if (manager) {
    manager.shutdown();
    manager = null;
  }
}
