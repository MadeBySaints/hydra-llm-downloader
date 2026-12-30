import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetConfigCache, updateConfig } from "../src/core/config.ts";
import { partPathFor } from "../src/engine/file.ts";
import {
  DownloadManager,
  JobActionError,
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
let active = 0;
let maxActive = 0;
let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";

const originalDataDir = process.env.HYDRA_DATA_DIR;
let tempDir = "";
let posixDir = "";
let manager: DownloadManager | null = null;

function payloadFor(size: number, seed: number): Buffer {
  const body = Buffer.alloc(size);
  for (let index = 0; index < size; index++) body[index] = (index * 13 + seed * 7) % 256;
  return body;
}

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function posix(path: string): string {
  return path.replace(/\\/g, "/");
}

function resetServer(): void {
  files.clear();
  requests.length = 0;
  active = 0;
  maxActive = 0;
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 6000, label = "condition"): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await Bun.sleep(10);
  }
  throw new Error(`waitFor timed out: ${label}`);
}

function jobIn(snapshot: DownloadsSnapshot, id: string): DownloadJob | undefined {
  return snapshot.jobs.find((job) => job.id === id);
}

function targetPath(name: string): string {
  return `${posixDir}/models/${name}`;
}

function addJob(
  name: string,
  body: Buffer,
  options: { priority?: boolean; delayMs?: number; meta?: boolean } = {},
): { job: DownloadJob; target: string; sha: string } {
  return enqueueJob(`/${name}`, targetPath(name), body, options);
}

function enqueueJob(
  path: string,
  target: string,
  body: Buffer,
  options: { priority?: boolean; delayMs?: number; meta?: boolean } = {},
): { job: DownloadJob; target: string; sha: string } {
  files.set(path, { body, delayMs: options.delayMs ?? 0 });
  const digest = sha256(body);
  const job = manager!.enqueue({
    provider: "huggingface",
    model: "org/demo",
    file: target.split("/").pop() ?? "file.gguf",
    url: `${baseUrl}${path}`,
    targetPath: target,
    priority: options.priority ?? false,
    sha256: digest,
    size: body.length,
    ...(options.meta === false ? {} : { meta: { repo: "org/demo", revision: "main", license: "mit", gated: false } }),
  });
  return { job, target, sha: digest };
}

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;
      requests.push(path);
      const spec = files.get(path);
      if (!spec) return new Response("missing", { status: 404 });

      active++;
      if (active > maxActive) maxActive = active;

      let offset = 0;
      let status = 200;
      const headers: Record<string, string> = { "content-length": String(spec.body.length) };
      const range = req.headers.get("range");
      if (range) {
        const match = /^bytes=(\d+)-$/.exec(range);
        if (match) {
          offset = Number(match[1]);
          if (offset >= spec.body.length) {
            active--;
            return new Response(null, { status: 416, headers: { "content-range": `bytes */${spec.body.length}` } });
          }
          status = 206;
          headers["content-range"] = `bytes ${offset}-${spec.body.length - 1}/${spec.body.length}`;
          headers["content-length"] = String(spec.body.length - offset);
        }
      }

      let finished = false;
      const finish = () => {
        if (!finished) {
          finished = true;
          active--;
        }
      };
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (offset >= spec.body.length) {
            finish();
            controller.close();
            return;
          }
          if (spec.delayMs > 0) await Bun.sleep(spec.delayMs);
          const end = Math.min(offset + 16 * 1024, spec.body.length);
          controller.enqueue(new Uint8Array(spec.body.subarray(offset, end)));
          offset = end;
        },
        cancel() {
          finish();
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
  tempDir = mkdtempSync(join(tmpdir(), "hydra-queue-test-"));
  posixDir = posix(tempDir);
  process.env.HYDRA_DATA_DIR = tempDir;
  resetConfigCache();
  resetServer();
  resetDownloadManagerForTests();
  manager = new DownloadManager({ dataDir: posixDir, fetchImpl: fetch });
});

afterEach(() => {
  manager?.shutdown();
  manager = null;
  resetDownloadManagerForTests();
  resetConfigCache();
  if (originalDataDir === undefined) delete process.env.HYDRA_DATA_DIR;
  else process.env.HYDRA_DATA_DIR = originalDataDir;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("DownloadManager", () => {
  test("downloads a file, verifies SHA-256 and writes the model sidecar", async () => {
    const body = payloadFor(64 * 1024, 1);
    const { job, target } = addJob("basic.gguf", body);
    expect(job.status === "running" || job.status === "queued").toBe(true);

    await waitFor(() => jobIn(manager!.snapshot(), job.id)?.status === "done", 4000, "job done");
    const done = jobIn(manager!.snapshot(), job.id)!;
    expect(done.verified).toBe(true);
    expect(done.bytesDone).toBe(body.length);
    expect(done.bytesTotal).toBe(body.length);
    expect(done.speedBps).toBe(0);
    expect(readFileSync(target).equals(body)).toBe(true);
    expect(existsSync(partPathFor(target))).toBe(false);

    const snapshot = manager!.snapshot();
    expect(snapshot.counts.done).toBe(1);
    expect(snapshot.activeCount).toBe(0);

    const sidecar = JSON.parse(readFileSync(`${posixDir}/models/hydra-model.json`, "utf8"));
    expect(sidecar.provider).toBe("huggingface");
    expect(sidecar.repo).toBe("org/demo");
    expect(sidecar.revision).toBe("main");
    expect(sidecar.license).toBe("mit");
    expect(sidecar.files).toHaveLength(1);
    expect(sidecar.files[0]).toMatchObject({ path: "basic.gguf", size: body.length, sha256: sha256(body), verified: true });
  });

  test("runs at most maxParallel jobs at once", async () => {
    updateConfig({ maxParallel: 2 });
    const bodies = [1, 2, 3, 4].map((seed) => payloadFor(32 * 1024, seed));
    const ids = ["a", "b", "c", "d"].map((name, index) => addJob(`${name}.gguf`, bodies[index]!, { delayMs: 25 }).job.id);

    await waitFor(() => ids.every((id) => jobIn(manager!.snapshot(), id)?.status === "done"), 5000, "all done");
    expect(maxActive).toBe(2);
    expect(requests.slice(0, 2)).toEqual(["/a.gguf", "/b.gguf"]);
    expect(requests).toHaveLength(4);
  });

  test("priority jobs start before normal jobs in the queue", async () => {
    updateConfig({ maxParallel: 1 });
    const body = payloadFor(32 * 1024, 9);
    addJob("p1.gguf", body, { delayMs: 15 });
    addJob("p2.gguf", body, { delayMs: 15 });
    addJob("p3.gguf", body, { priority: true, delayMs: 15 });
    addJob("p4.gguf", body, { priority: true, delayMs: 15 });

    await waitFor(() => manager!.snapshot().counts.done === 4, 6000, "priority queue done");
    expect(requests).toEqual(["/p1.gguf", "/p3.gguf", "/p4.gguf", "/p2.gguf"]);
  });

  test("pause, resume, cancel, retry and remove", async () => {
    const body = payloadFor(160 * 1024, 3);
    const { job, target } = addJob("slow.gguf", body, { delayMs: 20 });

    await waitFor(() => {
      const current = jobIn(manager!.snapshot(), job.id);
      return current?.status === "running" && current.bytesDone >= 16 * 1024;
    }, 3000, "job running with progress");
    const paused = manager!.action(job.id, "pause");
    expect(paused.status).toBe("paused");
    const bytesAtPause = jobIn(manager!.snapshot(), job.id)!.bytesDone;
    await Bun.sleep(80);
    const stillPaused = jobIn(manager!.snapshot(), job.id)!;
    expect(stillPaused.status).toBe("paused");
    expect(stillPaused.bytesDone).toBe(bytesAtPause);
    expect(existsSync(partPathFor(target))).toBe(true);
    expect(existsSync(target)).toBe(false);

    manager!.action(job.id, "resume");
    await waitFor(() => jobIn(manager!.snapshot(), job.id)?.status === "done", 5000, "resumed job done");
    expect(readFileSync(target).equals(body)).toBe(true);
    expect(jobIn(manager!.snapshot(), job.id)!.verified).toBe(true);

    // Cancel a running job, then retry it from scratch.
    const second = addJob("cancel.gguf", body, { delayMs: 20 });
    await waitFor(() => {
      const current = jobIn(manager!.snapshot(), second.job.id);
      return current?.status === "running" && current.bytesDone >= 16 * 1024;
    }, 3000, "second job running");
    const cancelResult = manager!.removeOrCancel(second.job.id);
    expect(cancelResult.removed).toBe(false);
    expect(cancelResult.job?.status).toBe("cancelled");
    await waitFor(() => !existsSync(partPathFor(second.target)), 1500, "part removed after cancel");
    expect(existsSync(second.target)).toBe(false);

    manager!.action(second.job.id, "retry");
    await waitFor(() => jobIn(manager!.snapshot(), second.job.id)?.status === "done", 5000, "retried job done");
    expect(readFileSync(second.target).equals(body)).toBe(true);

    // Remove the finished job: it leaves the list, the file stays.
    const removeResult = manager!.removeOrCancel(second.job.id);
    expect(removeResult.removed).toBe(true);
    expect(removeResult.job?.status).toBe("done");
    expect(jobIn(manager!.snapshot(), second.job.id)).toBeUndefined();
    expect(existsSync(second.target)).toBe(true);
  }, 15000);

  test("clearFinished removes finished jobs but keeps paused ones", async () => {
    updateConfig({ maxParallel: 1 });
    const slowBody = payloadFor(96 * 1024, 4);
    const paused = addJob("hold.gguf", slowBody, { delayMs: 25 });
    await waitFor(() => (jobIn(manager!.snapshot(), paused.job.id)?.bytesDone ?? 0) >= 16 * 1024, 3000, "hold running");

    const fastBody = payloadFor(16 * 1024, 5);
    const fast = addJob("next.gguf", fastBody);
    manager!.action(paused.job.id, "pause");
    await waitFor(() => jobIn(manager!.snapshot(), fast.job.id)?.status === "done", 3000, "next done");

    expect(manager!.clearFinished()).toBe(1);
    const remaining = manager!.snapshot();
    expect(remaining.jobs.map((job) => job.id)).toEqual([paused.job.id]);
    expect(remaining.jobs[0]!.status).toBe("paused");

    manager!.removeOrCancel(paused.job.id);
    expect(manager!.snapshot().jobs[0]!.status).toBe("cancelled");
    expect(manager!.clearFinished()).toBe(1);
    expect(manager!.snapshot().jobs).toHaveLength(0);
  }, 10000);

  test("rejects invalid actions with clear status codes", async () => {
    const body = payloadFor(16 * 1024, 6);
    const { job } = addJob("actions.gguf", body);
    await waitFor(() => jobIn(manager!.snapshot(), job.id)?.status === "done", 3000, "job done");

    const expectError = (fn: () => unknown, status: number) => {
      try {
        fn();
        throw new Error("expected JobActionError");
      } catch (error) {
        expect(error).toBeInstanceOf(JobActionError);
        expect((error as JobActionError).status).toBe(status);
      }
    };

    expectError(() => manager!.action(job.id, "pause"), 409);
    expectError(() => manager!.action(job.id, "resume"), 409);
    expectError(() => manager!.action(job.id, "retry"), 409);
    expectError(() => manager!.setPriority(job.id, true), 409);
    expectError(() => manager!.action("missing-id", "pause"), 404);
    expectError(() => manager!.setPriority("missing-id", true), 404);
    expectError(() => manager!.removeOrCancel("missing-id"), 404);
    expectError(() => manager!.action(job.id, "bogus"), 400);
  });

  test("saves state, turns running jobs into paused on restart and resumes queued jobs", async () => {
    updateConfig({ maxParallel: 1, resumeOnLaunch: false });
    const slowBody = payloadFor(96 * 1024, 7);
    const slow = addJob("restart-slow.gguf", slowBody, { delayMs: 25 });
    await waitFor(() => {
      const current = jobIn(manager!.snapshot(), slow.job.id);
      return current?.status === "running" && current.bytesDone >= 16 * 1024;
    }, 3000, "slow job running");

    const fastBody = payloadFor(16 * 1024, 8);
    const fast = addJob("restart-fast.gguf", fastBody);
    expect(jobIn(manager!.snapshot(), fast.job.id)?.status).toBe("queued");

    const partSize = statSync(partPathFor(slow.target)).size;
    expect(partSize).toBeGreaterThan(0);
    manager!.shutdown();
    manager = null;
    expect(existsSync(`${posixDir}/downloads.json`)).toBe(true);

    const restarted = new DownloadManager({ dataDir: posixDir, fetchImpl: fetch });
    manager = restarted;
    const snapshot = restarted.snapshot();
    expect(snapshot.jobs).toHaveLength(2);
    const slowAfter = jobIn(snapshot, slow.job.id)!;
    expect(slowAfter.status).toBe("paused");
    expect(slowAfter.bytesDone).toBe(partSize);
    expect(existsSync(partPathFor(slow.target))).toBe(true);
    expect(existsSync(slow.target)).toBe(false);

    // The queued job starts again by itself.
    await waitFor(() => jobIn(restarted.snapshot(), fast.job.id)?.status === "done", 4000, "queued job done after restart");
    expect(readFileSync(fast.target).equals(fastBody)).toBe(true);
    expect(jobIn(restarted.snapshot(), slow.job.id)?.status).toBe("paused");

    // Resuming the paused job continues from its .part and completes.
    restarted.action(slow.job.id, "resume");
    await waitFor(() => jobIn(restarted.snapshot(), slow.job.id)?.status === "done", 6000, "paused job resumed");
    expect(readFileSync(slow.target).equals(slowBody)).toBe(true);
  }, 15000);

  test("enforces total, per-download and priority rates, and priority gets bandwidth first", async () => {
    updateConfig({
      maxParallel: 3,
      limits: { unlimited: false, totalMBps: 1, perDownloadMBps: 0.5, priorityMBps: 1 },
    });
    const body = payloadFor(400 * 1024, 11);

    const startedAt = Date.now();
    const normal = addJob("rate-normal.gguf", body, { delayMs: 0 });
    const priority = addJob("rate-priority.gguf", body, { priority: true, delayMs: 0 });

    await waitFor(() => {
      const snapshot = manager!.snapshot();
      return jobIn(snapshot, normal.job.id)?.status === "done" && jobIn(snapshot, priority.job.id)?.status === "done";
    }, 9000, "rate-limited jobs done");
    const elapsedMs = Date.now() - startedAt;

    const snapshot = manager!.snapshot();
    const normalDone = jobIn(snapshot, normal.job.id)!;
    const priorityDone = jobIn(snapshot, priority.job.id)!;
    expect(normalDone.verified).toBe(true);
    expect(priorityDone.verified).toBe(true);

    const normalStarted = Date.parse(normalDone.createdAt);
    const normalFinished = Date.parse(normalDone.finishedAt!);
    const priorityStarted = Date.parse(priorityDone.createdAt);
    const priorityFinished = Date.parse(priorityDone.finishedAt!);

    // Priority finishes first even though it was queued second.
    expect(priorityFinished).toBeLessThan(normalFinished);
    // Priority runs at its own rate (1 MB/s -> about 0.3-0.4 s for 400 KB), not the 0.5 MB/s normal rate.
    expect(priorityFinished - priorityStarted).toBeGreaterThanOrEqual(180);
    expect(priorityFinished - priorityStarted).toBeLessThan(normalFinished - normalStarted);
    // Normal job is capped at 0.5 MB/s, so it needs at least ~0.5 s for the rest.
    expect(normalFinished - normalStarted).toBeGreaterThanOrEqual(450);
    // Combined throughput never exceeds the 1 MB/s total (allow burst + timer slack).
    const combinedBytes = normalDone.bytesDone + priorityDone.bytesDone;
    expect(combinedBytes / (elapsedMs / 1000)).toBeLessThanOrEqual(1.7 * 1_000_000);
    expect(elapsedMs).toBeLessThan(4000);
  }, 15000);
});
