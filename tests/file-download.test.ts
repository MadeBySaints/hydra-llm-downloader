import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DownloadHttpError,
  downloadFile,
  partPathFor,
  type DownloadFileOptions,
  type DownloadProgress,
} from "../src/engine/file.ts";
import { DownloadAbortedError } from "../src/engine/limiter.ts";

const payload = Buffer.alloc(128 * 1024);
for (let index = 0; index < payload.length; index++) payload[index] = (index * 31 + 7) % 256;
const payloadSha = createHash("sha256").update(payload).digest("hex");

interface ServerState {
  hits: Record<string, number>;
  ranges: Record<string, string[]>;
}

let state: ServerState;
let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
let tempDir = "";

function posix(path: string): string {
  return path.replace(/\\/g, "/");
}

function hit(name: string): number {
  state.hits[name] = (state.hits[name] ?? 0) + 1;
  return state.hits[name];
}

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "hydra-file-test-"));
  state = { hits: {}, ranges: {} };
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      const name = url.pathname.slice(1);
      hit(name);
      const range = req.headers.get("range");
      if (range) (state.ranges[name] ??= []).push(range);

      if (name === "missing") return new Response("no", { status: 404 });
      if (name === "gated") return new Response("no", { status: 401 });
      if (name === "boom") return new Response("err", { status: 500 });
      if (name === "flaky") {
        if (state.hits.flaky === 1) return new Response("try again", { status: 500 });
        return new Response(payload, { status: 200, headers: { "content-length": String(payload.length) } });
      }
      if (name === "complete416") {
        return new Response(null, { status: 416, headers: { "content-range": `bytes */${payload.length}` } });
      }
      if (name === "range" || name === "ignore-range") {
        if (name === "range" && range) {
          const match = /^bytes=(\d+)-$/.exec(range);
          if (match) {
            const start = Number(match[1]);
            if (start >= payload.length) {
              return new Response(null, { status: 416, headers: { "content-range": `bytes */${payload.length}` } });
            }
            const slice = payload.subarray(start);
            return new Response(slice, {
              status: 206,
              headers: {
                "content-range": `bytes ${start}-${payload.length - 1}/${payload.length}`,
                "content-length": String(slice.length),
              },
            });
          }
        }
        return new Response(payload, { status: 200, headers: { "content-length": String(payload.length) } });
      }
      if (name === "slow") {
        const chunkSize = 4096;
        let offset = 0;
        const stream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            if (offset >= payload.length) {
              controller.close();
              return;
            }
            await Bun.sleep(15);
            const end = Math.min(offset + chunkSize, payload.length);
            controller.enqueue(new Uint8Array(payload.subarray(offset, end)));
            offset = end;
          },
        });
        return new Response(stream, { status: 200, headers: { "content-length": String(payload.length) } });
      }
      return new Response(payload, { status: 200, headers: { "content-length": String(payload.length) } });
    },
  });
  baseUrl = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

let targetDir = "";

beforeEach(() => {
  targetDir = join(tempDir, `case-${Math.random().toString(36).slice(2, 10)}`);
  mkdirSync(targetDir, { recursive: true });
});

function target(name: string): string {
  return posix(join(targetDir, name));
}

function baseOptions(name: string, overrides: Partial<DownloadFileOptions> = {}): DownloadFileOptions {
  return {
    url: `${baseUrl}/${name}`,
    targetPath: target(`${name}.gguf`),
    signal: new AbortController().signal,
    consume: async () => {},
    retryDelayMs: () => 1,
    ...overrides,
  };
}

describe("downloadFile", () => {
  test("downloads a fresh file, verifies SHA-256 and reports phases", async () => {
    const phases = new Set<string>();
    const result = await downloadFile(
      baseOptions("ok", {
        expectedSha256: payloadSha,
        expectedSize: payload.length,
        onProgress: (progress: DownloadProgress) => phases.add(progress.phase),
      }),
    );
    const file = target("ok.gguf");
    expect(result.skipped).toBe(false);
    expect(result.verified).toBe(true);
    expect(result.bytesDone).toBe(payload.length);
    expect(readFileSync(file).equals(payload)).toBe(true);
    expect(existsSync(partPathFor(file))).toBe(false);
    expect(phases.has("downloading")).toBe(true);
    expect(phases.has("verifying")).toBe(true);
  });

  test("reports SHA-256 check progress up to the file size", async () => {
    const checks: Array<{ done: number; total: number }> = [];
    const result = await downloadFile(
      baseOptions("ok", {
        expectedSha256: payloadSha,
        expectedSize: payload.length,
        onProgress: (progress: DownloadProgress) => {
          if (progress.phase !== "verifying") return;
          expect(typeof progress.checkBytesDone).toBe("number");
          expect(progress.checkBytesTotal).toBe(payload.length);
          checks.push({ done: progress.checkBytesDone as number, total: progress.checkBytesTotal as number });
        },
      }),
    );
    expect(result.verified).toBe(true);
    expect(checks.length).toBeGreaterThanOrEqual(2);
    expect(checks[0]!.done).toBe(0);
    expect(checks[checks.length - 1]!.done).toBe(payload.length);
    for (let index = 1; index < checks.length; index++) {
      expect(checks[index]!.done).toBeGreaterThanOrEqual(checks[index - 1]!.done);
    }
  });

  test("resumes an existing .part with a Range request", async () => {
    const file = target("range.gguf");
    const part = partPathFor(file);
    writeFileSync(part, payload.subarray(0, 50_000));
    const result = await downloadFile(baseOptions("range", { expectedSha256: payloadSha, expectedSize: payload.length }));
    expect(state.ranges.range).toEqual(["bytes=50000-"]);
    expect(result.bytesDone).toBe(payload.length);
    expect(result.verified).toBe(true);
    expect(readFileSync(file).equals(payload)).toBe(true);
    expect(existsSync(part)).toBe(false);
  });

  test("restarts cleanly when the server ignores Range and sends HTTP 200", async () => {
    const file = target("ignore-range.gguf");
    const part = partPathFor(file);
    writeFileSync(part, Buffer.alloc(1000, 1));
    const result = await downloadFile(baseOptions("ignore-range", { expectedSha256: payloadSha }));
    expect(state.ranges["ignore-range"]).toEqual(["bytes=1000-"]);
    expect(result.bytesDone).toBe(payload.length);
    expect(readFileSync(file).equals(payload)).toBe(true);
  });

  test("finishes a complete .part when the server answers 416", async () => {
    const file = target("complete416.gguf");
    const part = partPathFor(file);
    writeFileSync(part, payload);
    const result = await downloadFile(baseOptions("complete416", { expectedSha256: payloadSha, expectedSize: payload.length }));
    expect(result.verified).toBe(true);
    expect(readFileSync(file).equals(payload)).toBe(true);
    expect(existsSync(part)).toBe(false);
  });

  test("skips the download when the final file is already complete", async () => {
    const file = target("skip.gguf");
    writeFileSync(file, payload);
    const before = state.hits.ok ?? 0;
    const result = await downloadFile(
      baseOptions("ok", { targetPath: file, expectedSha256: payloadSha, expectedSize: payload.length }),
    );
    expect(result.skipped).toBe(true);
    expect(result.verified).toBe(true);
    expect(state.hits.ok ?? 0).toBe(before); // no network request
  });

  test("fails on a SHA-256 mismatch and removes the corrupt part", async () => {
    const file = target("corrupt.gguf");
    const wrong = "0".repeat(64);
    let error: unknown;
    try {
      await downloadFile(baseOptions("ok", { expectedSha256: wrong, expectedSize: payload.length }));
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(DownloadHttpError);
    expect((error as Error).message).toContain("SHA-256 check failed");
    expect(existsSync(file)).toBe(false);
    expect(existsSync(partPathFor(file))).toBe(false);
  });

  test("retries a 500 response and then succeeds", async () => {
    state.hits.flaky = 0;
    const result = await downloadFile(baseOptions("flaky", { expectedSha256: payloadSha, maxRetries: 2 }));
    expect(result.verified).toBe(true);
    expect(state.hits.flaky).toBe(2);
    expect(readFileSync(target("flaky.gguf")).equals(payload)).toBe(true);
  });

  test("does not retry a 404 and explains the error", async () => {
    let error: unknown;
    try {
      await downloadFile(baseOptions("missing", { maxRetries: 3 }));
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(DownloadHttpError);
    expect((error as DownloadHttpError).status).toBe(404);
    expect((error as Error).message).toContain("HTTP 404");
    expect(state.hits.missing).toBe(1);
  });

  test("explains gated or unauthorized responses", async () => {
    let error: unknown;
    try {
      await downloadFile(baseOptions("gated"));
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(DownloadHttpError);
    expect((error as DownloadHttpError).status).toBe(401);
    expect((error as Error).message.toLowerCase()).toContain("gated");
    expect((error as Error).message.toLowerCase()).toContain("token");
  });

  test("aborting keeps the partial file for a later resume", async () => {
    const file = target("slow.gguf");
    const controller = new AbortController();
    let error: unknown;
    try {
      await downloadFile(
        baseOptions("slow", {
          signal: controller.signal,
          expectedSha256: payloadSha,
          expectedSize: payload.length,
          onProgress: (progress) => {
            if (progress.bytesDone >= 8192) controller.abort();
          },
        }),
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(DownloadAbortedError);
    expect(existsSync(file)).toBe(false);
    const part = partPathFor(file);
    expect(existsSync(part)).toBe(true);
    const size = statSync(part).size;
    expect(size).toBeGreaterThan(0);
    expect(size).toBeLessThan(payload.length);

    // Resume to completion.
    const resumed = await downloadFile(baseOptions("slow", { expectedSha256: payloadSha, expectedSize: payload.length }));
    expect(resumed.verified).toBe(true);
    expect(readFileSync(file).equals(payload)).toBe(true);
  });

  test("passes every chunk through consume()", async () => {
    let consumed = 0;
    let chunks = 0;
    let largest = 0;
    const result = await downloadFile(
      baseOptions("ok", {
        expectedSha256: payloadSha,
        chunkSize: 16 * 1024,
        consume: async (bytes) => {
          consumed += bytes;
          chunks++;
          largest = Math.max(largest, bytes);
        },
      }),
    );
    expect(result.verified).toBe(true);
    expect(consumed).toBe(payload.length);
    // Large network reads are split into bounded pieces. The read boundaries
    // themselves depend on the network, so assert the bound rather than a
    // fixed count.
    expect(largest).toBeLessThanOrEqual(16 * 1024);
    expect(chunks).toBeGreaterThanOrEqual(payload.length / (16 * 1024));
  });

  test("retries a mid-stream connection drop and resumes from the part file with Range", async () => {
    const firstPiece = 64 * 1024;
    const ranges: Array<string | null> = [];
    let calls = 0;
    const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      calls++;
      const range = new Headers(init?.headers).get("range");
      ranges.push(range);
      if (calls === 1) {
        let sent = false;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (!sent) {
              sent = true;
              controller.enqueue(new Uint8Array(payload.subarray(0, firstPiece)));
              return;
            }
            controller.error(new Error("socket reset"));
          },
        });
        return new Response(stream, { status: 200, headers: { "content-length": String(payload.length) } });
      }
      const match = /^bytes=(\d+)-$/.exec(range ?? "");
      const start = match ? Number(match[1]) : 0;
      const slice = payload.subarray(start);
      return new Response(slice, {
        status: start > 0 ? 206 : 200,
        headers: start > 0
          ? { "content-range": `bytes ${start}-${payload.length - 1}/${payload.length}`, "content-length": String(slice.length) }
          : { "content-length": String(slice.length) },
      });
    }) as unknown as typeof fetch;

    const result = await downloadFile(
      baseOptions("stream-drop", {
        expectedSha256: payloadSha,
        expectedSize: payload.length,
        fetchImpl: fakeFetch,
        retryDelayMs: () => 1,
      }),
    );

    expect(calls).toBe(2);
    expect(ranges[0]).toBeNull();
    expect(ranges[1]).toBe(`bytes=${firstPiece}-`);
    expect(result.verified).toBe(true);
    expect(result.skipped).toBe(false);
    expect(readFileSync(target("stream-drop.gguf")).equals(payload)).toBe(true);
  });

  test("gives up after retries when the connection keeps dropping", async () => {
    let calls = 0;
    const fakeFetch = (async (): Promise<Response> => {
      calls++;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(new Error("socket reset"));
        },
      });
      return new Response(stream, { status: 200, headers: { "content-length": String(payload.length) } });
    }) as unknown as typeof fetch;

    let error: unknown;
    try {
      await downloadFile(
        baseOptions("stream-dead", {
          expectedSha256: payloadSha,
          expectedSize: payload.length,
          fetchImpl: fakeFetch,
          retryDelayMs: () => 1,
          maxRetries: 2,
        }),
      );
    } catch (caught) {
      error = caught;
    }

    expect(calls).toBe(3);
    expect(error).toBeInstanceOf(DownloadHttpError);
    expect((error as DownloadHttpError).retryable).toBe(true);
    expect((error as Error).message).toContain("Connection lost while downloading");
    expect((error as Error).message).toContain("socket reset");
  });
});
