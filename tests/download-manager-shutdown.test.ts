import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetConfigCache } from "../src/core/config.ts";
import {
  getDownloadManager,
  resetDownloadManagerForTests,
  shutdownDownloadManagerIfStarted,
  type DownloadJob,
  type DownloadsSnapshot,
} from "../src/engine/queue.ts";

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
const requests: string[] = [];
const originalDataDir = process.env.HYDRA_DATA_DIR;
let tempDir = "";
let posixDir = "";

function posix(path: string): string {
  return path.replace(/\\/g, "/");
}

function targetPath(name: string): string {
  return `${posixDir}/models/${name}`;
}

function jobIn(snapshot: DownloadsSnapshot, id: string): DownloadJob | undefined {
  return snapshot.jobs.find((job) => job.id === id);
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 5000, label = "condition"): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await Bun.sleep(10);
  }
  throw new Error(`waitFor timed out: ${label}`);
}

function writeRunningState(id: string, file: string, bytesTotal: number): string {
  const now = new Date().toISOString();
  const job = {
    id,
    provider: "huggingface",
    model: "org/demo",
    file,
    url: `${baseUrl}/${file}`,
    priority: false,
    status: "running",
    bytesDone: 0,
    bytesTotal,
    speedBps: 0,
    error: null,
    targetPath: targetPath(file),
    sha256: null,
    verified: null,
    phase: "downloading",
    checkBytesDone: 0,
    createdAt: now,
    updatedAt: now,
    finishedAt: null,
  };
  const statePath = `${posixDir}/downloads.json`;
  writeFileSync(statePath, `${JSON.stringify({ version: 1, savedAt: now, jobs: [job] }, null, 2)}\n`, "utf8");
  return statePath;
}

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const path = new URL(req.url).pathname;
      requests.push(path);
      return new Response(new Uint8Array(48 * 1024).fill(7), {
        status: 200,
        headers: { "content-length": String(48 * 1024) },
      });
    },
  });
  baseUrl = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
});

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "hydra-shutdown-test-"));
  posixDir = posix(tempDir);
  process.env.HYDRA_DATA_DIR = tempDir;
  resetConfigCache();
  resetDownloadManagerForTests();
  requests.length = 0;
});

afterEach(() => {
  shutdownDownloadManagerIfStarted();
  resetDownloadManagerForTests();
  resetConfigCache();
  if (originalDataDir === undefined) delete process.env.HYDRA_DATA_DIR;
  else process.env.HYDRA_DATA_DIR = originalDataDir;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("shutdownDownloadManagerIfStarted", () => {
  test("does not create or load a manager when none was started", async () => {
    const statePath = writeRunningState("idle-job", "idle.gguf", 48 * 1024);
    const before = readFileSync(statePath, "utf8");

    expect(shutdownDownloadManagerIfStarted()).toBe(false);
    await Bun.sleep(80);

    expect(requests).toEqual([]);
    expect(existsSync(`${posixDir}/models/idle.gguf.part`)).toBe(false);
    expect(readFileSync(statePath, "utf8")).toBe(before);
  });

  test("shuts down an already started manager and returns true once", async () => {
    writeRunningState("active-job", "active.gguf", 48 * 1024);
    const manager = getDownloadManager();
    await waitFor(() => jobIn(manager.snapshot(), "active-job")?.status === "done", 5000, "resumed job done");
    expect(requests).toContain("/active.gguf");

    expect(shutdownDownloadManagerIfStarted()).toBe(true);
    expect(shutdownDownloadManagerIfStarted()).toBe(false);
  });
});
