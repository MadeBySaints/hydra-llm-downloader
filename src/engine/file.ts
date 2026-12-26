import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { DownloadAbortedError, sleep } from "./limiter.ts";

export type DownloadPhase = "downloading" | "verifying";

export interface DownloadProgress {
  bytesDone: number;
  bytesTotal: number;
  phase: DownloadPhase;
  /** Bytes already hashed during phase "verifying" (0..checkBytesTotal). */
  checkBytesDone?: number;
  /** Total bytes to hash during phase "verifying". */
  checkBytesTotal?: number;
}

export class DownloadHttpError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(status: number, message: string, retryable = false) {
    super(message);
    this.name = "DownloadHttpError";
    this.status = status;
    this.retryable = retryable;
  }
}

export interface DownloadFileOptions {
  url: string;
  targetPath: string;
  expectedSha256?: string | null;
  expectedSize?: number | null;
  headers?: Record<string, string>;
  signal: AbortSignal;
  /** Called for each received chunk before it is written (used by the rate limiters). */
  consume: (bytes: number, signal: AbortSignal) => Promise<void>;
  onProgress?: (progress: DownloadProgress) => void;
  fetchImpl?: typeof fetch;
  /** Fixed chunk size or a function re-evaluated for each read (default 64 KB). */
  chunkSize?: number | (() => number);
  maxRetries?: number;
  retryDelayMs?: (attempt: number) => number;
}

export interface DownloadFileResult {
  bytesDone: number;
  bytesTotal: number;
  sha256: string | null;
  verified: boolean | null;
  skipped: boolean;
}

const DEFAULT_CHUNK_SIZE = 64 * 1024;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return -1;
  }
}

export function partPathFor(targetPath: string): string {
  return `${targetPath}.part`;
}

const HASH_CHUNK_BYTES = 4 * 1024 * 1024;
const HASH_PROGRESS_INTERVAL_MS = 500;

/**
 * Stream a file through SHA-256 (hex, lowercase).
 * `onProgress(doneBytes, totalBytes)` is called at most every 500 ms and once
 * more when the check finishes. The check reads the file once and never
 * changes it, so reporting progress does not interrupt or slow the result.
 */
export function hashFile(
  path: string,
  signal?: AbortSignal,
  onProgress?: (doneBytes: number, totalBytes: number) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const total = Math.max(0, fileSize(path));
    let done = 0;
    let lastReport = 0;
    const report = (force: boolean) => {
      if (!onProgress) return;
      const now = Date.now();
      if (!force && now - lastReport < HASH_PROGRESS_INTERVAL_MS) return;
      lastReport = now;
      try {
        onProgress(done, total || done);
      } catch {
        // A progress listener must never stop the check.
      }
    };
    const stream = createReadStream(path, { highWaterMark: HASH_CHUNK_BYTES });
    const onAbort = () => {
      stream.destroy();
      reject(new DownloadAbortedError());
    };
    if (signal?.aborted) {
      stream.destroy();
      reject(new DownloadAbortedError());
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    stream.on("data", (chunk) => {
      hash.update(chunk);
      done += chunk.length;
      report(false);
    });
    stream.on("error", (error) => {
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    stream.on("end", () => {
      signal?.removeEventListener("abort", onAbort);
      report(true);
      resolve(hash.digest("hex"));
    });
  });
}

function normalizeDigest(value: string): string {
  return value.trim().toLowerCase().replace(/^sha256:/, "");
}

function mapStatusToError(status: number): DownloadHttpError {
  if (status === 401 || status === 403) {
    return new DownloadHttpError(
      status,
      `Access denied (HTTP ${status}). This model may be gated: add a Hugging Face token in the Models panel and accept the licence on the website.`,
      false,
    );
  }
  if (status === 404) return new DownloadHttpError(status, "File not found on the server (HTTP 404).", false);
  if (status === 429) return new DownloadHttpError(status, "Rate limited by the server (HTTP 429). Retrying may help.", true);
  if (status >= 500) return new DownloadHttpError(status, `Server error (HTTP ${status}).`, true);
  return new DownloadHttpError(status, `Download failed (HTTP ${status}).`, false);
}

function parseContentRange(header: string | null): { start: number; total: number | null } | null {
  if (!header) return null;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(header.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const total = match[3] === "*" ? null : Number(match[3]);
  if (!Number.isFinite(start) || (total !== null && !Number.isFinite(total))) return null;
  return { start, total };
}

function chunkSizeOf(options: DownloadFileOptions): number {
  const raw = typeof options.chunkSize === "function" ? options.chunkSize() : options.chunkSize;
  const size = Number(raw);
  if (!Number.isFinite(size) || size <= 0) return DEFAULT_CHUNK_SIZE;
  return Math.min(Math.max(Math.floor(size), 1024), 1024 * 1024);
}

async function writeChunk(handle: FileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset);
    if (bytesWritten <= 0) throw new DownloadHttpError(0, "Could not write to the download folder (disk full?).", false);
    offset += bytesWritten;
  }
}

/**
 * Download one file to `targetPath` with resume support.
 *
 * - Writes to `<targetPath>.part`; an existing part is continued with Range.
 * - A server that ignores Range (HTTP 200) restarts the file cleanly.
 * - When a SHA-256 digest is known, the finished part is hashed before it is
 *   renamed into place; a mismatch removes the part and fails the job.
 * - Transient network / 429 / 5xx errors are retried with backoff.
 */
export async function downloadFile(options: DownloadFileOptions): Promise<DownloadFileResult> {
  const { url, targetPath, signal } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const partPath = partPathFor(targetPath);
  const expectedSha = options.expectedSha256 ? normalizeDigest(options.expectedSha256) : null;
  const expectedSize =
    typeof options.expectedSize === "number" && Number.isFinite(options.expectedSize) && options.expectedSize > 0
      ? Math.floor(options.expectedSize)
      : null;
  const emit = options.onProgress ?? (() => {});
  const maxRetries = options.maxRetries ?? 2;
  const retryDelay = options.retryDelayMs ?? ((attempt: number) => Math.min(5000, 400 * 2 ** attempt));

  if (signal.aborted) throw new DownloadAbortedError();

  mkdirSync(targetPath.slice(0, targetPath.lastIndexOf("/")) || ".", { recursive: true });

  // Already downloaded? Check size and digest before doing any network work.
  const existingFinal = fileSize(targetPath);
  if (existingFinal >= 0) {
    let complete = true;
    let verified: boolean | null = null;
    if (expectedSize !== null && existingFinal !== expectedSize) {
      complete = false;
    } else if (expectedSha) {
      emit({
        bytesDone: existingFinal,
        bytesTotal: existingFinal,
        phase: "verifying",
        checkBytesDone: 0,
        checkBytesTotal: existingFinal,
      });
      const actual = await hashFile(targetPath, signal, (checked) => {
        emit({
          bytesDone: existingFinal,
          bytesTotal: existingFinal,
          phase: "verifying",
          checkBytesDone: checked,
          checkBytesTotal: existingFinal,
        });
      });
      if (actual === expectedSha) verified = true;
      else complete = false;
    }
    if (complete) {
      return { bytesDone: existingFinal, bytesTotal: existingFinal, sha256: expectedSha, verified, skipped: true };
    }
  }

  const requestOnce = async (): Promise<DownloadFileResult> => {
    for (let requestAttempt = 0; requestAttempt < 2; requestAttempt++) {
      if (signal.aborted) throw new DownloadAbortedError();

      const existingPart = fileSize(partPath);
      let offset = existingPart > 0 ? existingPart : 0;
      const headers: Record<string, string> = { ...(options.headers ?? {}) };
      if (offset > 0) headers.Range = `bytes=${offset}-`;

      let response: Response;
      try {
        response = await fetchImpl(url, { method: "GET", headers, signal, redirect: "follow" });
      } catch (error) {
        if (signal.aborted || error instanceof DownloadAbortedError) throw new DownloadAbortedError();
        throw new DownloadHttpError(0, `Network error while downloading: ${messageOf(error)}`, true);
      }

      if (response.status === 416) {
        await response.body?.cancel().catch(() => {});
        if (offset > 0 && (expectedSize === null || offset === expectedSize)) {
          // The part already holds every byte the server has.
          break;
        }
        // Stale or oversized part: remove it and start again from zero.
        rmSync(partPath, { force: true });
        offset = 0;
        continue;
      }

      if (response.status !== 200 && response.status !== 206) {
        await response.body?.cancel().catch(() => {});
        throw mapStatusToError(response.status);
      }

      let total = 0;
      let append = false;

      if (response.status === 206) {
        const range = parseContentRange(response.headers.get("content-range"));
        if (range && range.start === offset && offset > 0) {
          append = true;
          total = range.total ?? (expectedSize ?? 0);
        } else if (range && range.start === 0) {
          // Server sent the whole file from the start; rewrite the part.
          append = false;
          offset = 0;
          total = range.total ?? (expectedSize ?? 0);
        } else if (!range && offset > 0) {
          // Unusable 206 for a resumed request: restart cleanly.
          await response.body?.cancel().catch(() => {});
          rmSync(partPath, { force: true });
          continue;
        } else {
          append = false;
          offset = 0;
          total = (range?.total ?? expectedSize) ?? 0;
        }
      } else {
        // HTTP 200. Usually this is the full body from the start, so truncate
        // any old part. But some servers (ModelScope) answer a Range request
        // with HTTP 200 and "Content-Range: bytes N-M/total", sending only the
        // rest of the file. In that case continue the existing part.
        const length = Number(response.headers.get("content-length"));
        const range = parseContentRange(response.headers.get("content-range"));
        if (range && offset > 0 && range.start === offset) {
          append = true;
          total =
            range.total ??
            (Number.isFinite(length) && length > 0 ? offset + length : (expectedSize ?? 0));
        } else {
          append = false;
          offset = 0;
          if (range && range.start === 0 && range.total) total = range.total;
          else total = Number.isFinite(length) && length > 0 ? length : (expectedSize ?? 0);
        }
      }
      if (!total && expectedSize) total = expectedSize;

      let handle: FileHandle;
      try {
        handle = await open(partPath, append ? "a" : "w");
      } catch (error) {
        await response.body?.cancel().catch(() => {});
        throw new DownloadHttpError(0, `Could not open the download file: ${messageOf(error)}`, false);
      }

      let written = 0;
      try {
        if (!response.body) throw new DownloadHttpError(0, "The server sent an empty response.", true);
        const reader = response.body.getReader();
        try {
          while (true) {
            if (signal.aborted) throw new DownloadAbortedError();
            let chunk: Awaited<ReturnType<typeof reader.read>>;
            try {
              chunk = await reader.read();
            } catch (error) {
              if (signal.aborted || error instanceof DownloadAbortedError) throw new DownloadAbortedError();
              // A read error is a transport problem (for example a socket
              // reset after the headers arrived). Keep the .part file and let
              // the outer retry loop resume with a Range request.
              throw new DownloadHttpError(0, `Connection lost while downloading: ${messageOf(error)}`, true);
            }
            const { done, value } = chunk;
            if (done) break;
            if (!value || value.byteLength === 0) continue;
            // The network reader can return big coalesced chunks. Feed the
            // rate limiters and the disk in bounded pieces so limits stay
            // accurate and no chunk is larger than a limiter burst.
            const maxPiece = chunkSizeOf(options);
            for (let position = 0; position < value.byteLength; position += maxPiece) {
              const end = Math.min(position + maxPiece, value.byteLength);
              const piece = value.subarray(position, end);
              await options.consume(piece.byteLength, signal);
              if (signal.aborted) throw new DownloadAbortedError();
              await writeChunk(handle, piece);
              written += piece.byteLength;
              emit({ bytesDone: offset + written, bytesTotal: total || offset + written, phase: "downloading" });
            }
          }
        } catch (error) {
          await reader.cancel().catch(() => {});
          if (signal.aborted || error instanceof DownloadAbortedError) throw new DownloadAbortedError();
          throw error;
        } finally {
          try {
            reader.releaseLock();
          } catch {
            // ignore
          }
        }
      } finally {
        await handle.close().catch(() => {});
      }

      break;
    }

    // Part is complete on disk. Check the expected size, verify, then rename.
    const partSize = fileSize(partPath);
    if (partSize < 0) throw new DownloadHttpError(0, "The downloaded file is missing.", false);
    if (expectedSize !== null && partSize !== expectedSize) {
      throw new DownloadHttpError(
        0,
        `Download stopped early (${partSize} of ${expectedSize} bytes). It will continue from where it stopped.`,
        true,
      );
    }

    let verified: boolean | null = null;
    let actualSha: string | null = null;
    if (expectedSha) {
      emit({ bytesDone: partSize, bytesTotal: partSize, phase: "verifying", checkBytesDone: 0, checkBytesTotal: partSize });
      actualSha = await hashFile(partPath, signal, (checked) => {
        emit({
          bytesDone: partSize,
          bytesTotal: partSize,
          phase: "verifying",
          checkBytesDone: checked,
          checkBytesTotal: partSize,
        });
      });
      if (actualSha !== expectedSha) {
        rmSync(partPath, { force: true });
        throw new DownloadHttpError(
          0,
          `SHA-256 check failed: the downloaded file is corrupt and was removed (expected ${expectedSha.slice(0, 12)}…, got ${actualSha.slice(0, 12)}…).`,
          false,
        );
      }
      verified = true;
    }

    if (signal.aborted) throw new DownloadAbortedError();
    try {
      if (existsSync(targetPath)) rmSync(targetPath, { force: true });
      renameSync(partPath, targetPath);
    } catch (error) {
      throw new DownloadHttpError(0, `Could not save the finished file: ${messageOf(error)}`, false);
    }

    return { bytesDone: partSize, bytesTotal: partSize, sha256: expectedSha ?? actualSha, verified, skipped: false };
  };

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await requestOnce();
    } catch (error) {
      if (signal.aborted || error instanceof DownloadAbortedError) throw new DownloadAbortedError();
      lastError = error;
      const retryable = error instanceof DownloadHttpError ? error.retryable : false;
      if (!retryable || attempt >= maxRetries) break;
      await sleep(retryDelay(attempt), signal);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
