import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetConfigCache, updateConfig } from "../src/core/config.ts";
import {
  DownloadManager,
  getDownloadManager,
  resetDownloadManagerForTests,
  type DownloadJob,
  type DownloadsSnapshot,
} from "../src/engine/queue.ts";

interface FileSpec {
  body: Buffer;
  delayMs: number;
}

const files = new Map<string, FileSpec>();
const requests: string[] = [];
let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";

const originalDataDir = process.env.HYDRA_DATA_DIR;
let tempDir = "";
let posixDir = "";
const managers: DownloadManager[] = [];

function payloadFor(size: number, seed: number): Buffer {
  const body = Buffer.alloc(size);
  for (let index = 0; index < size; index++) body[index] = (index * 17 + seed * 11) % 256;
  return body;
}

function posix(path: string): string {
  return path.replace(/\\/g, "/");
}

function targetPath(name: string): string {
  return `${posixDir}/models/${name}`;
}

function jobIn(snapshot: DownloadsSnapshot, id: string): DownloadJob | undefined {
  return snapshot.jobs.find((job) => job.id === id);
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 6000, label = "condition"): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await Bun.sleep(10);
  }
  throw new Error(`waitFor timed out: ${label}`);
}

function track(manager: DownloadManager): DownloadManager {
  managers.push(manager);
  return manager;
}

function writeRunningState(id: string, file: string, bytesTotal: number): void {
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
  writeFileSync(
    `${posixDir}/downloads.json`,
    `${JSON.stringify({ version: 1, savedAt: now, jobs: [job] }, null, 2)}\n`,
    "utf8",
  );
}

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const path = new URL(req.url).pathname;
      requests.push(path);
      const spec = files.get(path);
      if (!spec) return new Response("missing", { status: 404 });

      let offset = 0;
      let status = 200;
      const headers: Record<string, string> = { "content-length": String(spec.body.length) };
      const range = req.headers.get("range");
      if (range) {
        const match = /^bytes=(\d+)-$/.exec(range);
        if (match) {
          offset = Number(match[1]);
          if (offset >= spec.body.length) {
            return new Response(null, { status: 416, headers: { "content-range": `bytes */${spec.body.length}` } });
          }
          status = 206;
          headers["content-range"] = `bytes ${offset}-${spec.body.length - 1}/${spec.body.length}`;
          headers["content-length"] = String(spec.body.length - offset);
        }
      }

      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (offset >= spec.body.length) {
            controller.close();
            return;
          }
          if (spec.delayMs > 0) await Bun.sleep(spec.delayMs);
          const end = Math.min(offset + 16 * 1024, spec.body.length);
          controller.enqueue(new Uint8Array(spec.body.subarray(offset, end)));
          offset = end;
        },
      });
      return new Response(stream, { status, headers });
    },
  });
  baseUrl = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
});

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "hydra-startup-resume-test-"));
  posixDir = posix(tempDir);
  process.env.HYDRA_DATA_DIR = tempDir;
  resetConfigCache();
  resetDownloadManagerForTests();
  files.clear();
  requests.length = 0;
});

afterEach(() => {
  for (const manager of managers.splice(0)) {
    try {
      manager.shutdown();
    } catch {
      // ignore
    }
  }
  resetDownloadManagerForTests();
  resetConfigCache();
  if (originalDataDir === undefined) delete process.env.HYDRA_DATA_DIR;
  else process.env.HYDRA_DATA_DIR = originalDataDir;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("resume interrupted downloads on launch", () => {
  test("a clean shutdown marks running jobs and the next launch resumes them", async () => {
    updateConfig({ maxParallel: 1 });
    const body = payloadFor(192 * 1024, 1);
    files.set("/clean.gguf", { body, delayMs: 18 });

    const first = track(new DownloadManager({ dataDir: posixDir, fetchImpl: fetch }));
    const job = first.enqueue({
      provider: "huggingface",
      model: "org/demo",
      file: "clean.gguf",
      url: `${baseUrl}/clean.gguf`,
      targetPath: targetPath("clean.gguf"),
      size: body.length,
    });
    await waitFor(() => {
      const current = jobIn(first.snapshot(), job.id);
      return current?.status === "running" && current.bytesDone >= 16 * 1024;
    }, 4000, "first manager running with progress");

    first.shutdown();
    const saved = JSON.parse(readFileSync(`${posixDir}/downloads.json`, "utf8"));
    const stored = saved.jobs.find((entry: { id: string }) => entry.id === job.id);
    expect(stored.status).toBe("paused");
    expect(stored.autoResume).toBe(true);

    const restarted = track(new DownloadManager({ dataDir: posixDir, fetchImpl: fetch }));
    const afterLoad = jobIn(restarted.snapshot(), job.id)!;
    expect(afterLoad.status === "queued" || afterLoad.status === "running").toBe(true);
    expect(afterLoad.autoResume).toBeUndefined();

    await waitFor(() => jobIn(restarted.snapshot(), job.id)?.status === "done", 5000, "resumed job done");
    expect(readFileSync(targetPath("clean.gguf")).equals(body)).toBe(true);
  });

  test("a job saved as running by a crash resumes on launch", async () => {
    updateConfig({ maxParallel: 1 });
    const body = payloadFor(64 * 1024, 2);
    files.set("/crash.gguf", { body, delayMs: 0 });
    writeRunningState("crash-job", "crash.gguf", body.length);

    const manager = track(new DownloadManager({ dataDir: posixDir, fetchImpl: fetch }));
    const initial = jobIn(manager.snapshot(), "crash-job")!;
    expect(initial.status === "queued" || initial.status === "running").toBe(true);

    await waitFor(() => jobIn(manager.snapshot(), "crash-job")?.status === "done", 5000, "crash job done");
    expect(readFileSync(targetPath("crash.gguf")).equals(body)).toBe(true);
  });

  test("jobs paused by hand stay paused after a restart", async () => {
    updateConfig({ maxParallel: 1 });
    const body = payloadFor(192 * 1024, 3);
    files.set("/manual.gguf", { body, delayMs: 18 });

    const first = track(new DownloadManager({ dataDir: posixDir, fetchImpl: fetch }));
    const job = first.enqueue({
      provider: "huggingface",
      model: "org/demo",
      file: "manual.gguf",
      url: `${baseUrl}/manual.gguf`,
      targetPath: targetPath("manual.gguf"),
      size: body.length,
    });
    await waitFor(() => {
      const current = jobIn(first.snapshot(), job.id);
      return current?.status === "running" && current.bytesDone >= 16 * 1024;
    }, 4000, "manual test job running");
    first.action(job.id, "pause");
    first.shutdown();

    const saved = JSON.parse(readFileSync(`${posixDir}/downloads.json`, "utf8"));
    const stored = saved.jobs.find((entry: { id: string }) => entry.id === job.id);
    expect(stored.status).toBe("paused");
    expect(stored.autoResume).toBeUndefined();

    const restarted = track(new DownloadManager({ dataDir: posixDir, fetchImpl: fetch }));
    expect(jobIn(restarted.snapshot(), job.id)?.status).toBe("paused");
    restarted.action(job.id, "resume");
    await waitFor(() => jobIn(restarted.snapshot(), job.id)?.status === "done", 5000, "manual job resumed");
    expect(readFileSync(targetPath("manual.gguf")).equals(body)).toBe(true);
  });

  test("resumeOnLaunch false leaves interrupted jobs paused until resumed by hand", async () => {
    updateConfig({ maxParallel: 1, resumeOnLaunch: false });
    const body = payloadFor(48 * 1024, 4);
    files.set("/hold.gguf", { body, delayMs: 0 });
    writeRunningState("hold-job", "hold.gguf", body.length);

    const manager = track(new DownloadManager({ dataDir: posixDir, fetchImpl: fetch }));
    expect(jobIn(manager.snapshot(), "hold-job")?.status).toBe("paused");
    await Bun.sleep(120);
    expect(requests).not.toContain("/hold.gguf");

    manager.action("hold-job", "resume");
    await waitFor(() => jobIn(manager.snapshot(), "hold-job")?.status === "done", 5000, "held job resumed");
    expect(readFileSync(targetPath("hold.gguf")).equals(body)).toBe(true);
  });

  test("getDownloadManager loads state and resumes at startup without an API call", async () => {
    updateConfig({ maxParallel: 1 });
    const body = payloadFor(40 * 1024, 5);
    files.set("/boot.gguf", { body, delayMs: 0 });
    writeRunningState("boot-job", "boot.gguf", body.length);

    const manager = getDownloadManager();
    await waitFor(() => jobIn(manager.snapshot(), "boot-job")?.status === "done", 5000, "boot job done");
    expect(readFileSync(targetPath("boot.gguf")).equals(body)).toBe(true);
  });
});
