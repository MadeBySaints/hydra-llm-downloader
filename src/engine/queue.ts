import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { getConfig, getDataDir, joinPosix, type Limits } from "../core/config.ts";
import { headersForJob as hfHeadersForJob } from "../providers/huggingface.ts";
import { modelScopeHeadersForJob } from "../providers/modelscope.ts";
import { downloadFile, partPathFor, type DownloadProgress } from "./file.ts";
import { DownloadAbortedError, PriorityRateLimiter, TokenBucket, getSharedRateLimiter, jobRatePerSec, totalRatePerSec } from "./limiter.ts";
import { updateModelSidecar } from "./sidecar.ts";

export type JobStatus = "queued" | "running" | "paused" | "done" | "error" | "cancelled";
export type JobPhase = "downloading" | "verifying";

export interface JobMeta {
  repo?: string;
  revision?: string;
  license?: string | null;
  gated?: boolean | string | null;
}

export interface DownloadJob {
  id: string;
  provider: string;
  model: string;
  /** Repo-relative file path, for example "Qwen3-8B-Q4_K_M.gguf". */
  file: string;
  url: string;
  priority: boolean;
  status: JobStatus;
  bytesDone: number;
  bytesTotal: number;
  speedBps: number;
  error: string | null;
  targetPath: string;
  sha256: string | null;
  verified: boolean | null;
  phase: JobPhase | null;
  /** Bytes hashed so far while phase is "verifying" (0 when not checking). */
  checkBytesDone: number;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  meta?: JobMeta;
  /** True while a paused job was interrupted by shutdown or a crash and can resume on launch. */
  autoResume?: boolean;
}

export interface NewDownloadJob {
  provider: string;
  model: string;
  file: string;
  url: string;
  targetPath: string;
  priority?: boolean;
  sha256?: string | null;
  size?: number | null;
  meta?: JobMeta;
}

export interface DownloadCounts {
  queued: number;
  running: number;
  paused: number;
  done: number;
  error: number;
  cancelled: number;
}

export interface DownloadsSnapshot {
  jobs: DownloadJob[];
  activeCount: number;
  totalSpeedBps: number;
  counts: DownloadCounts;
  limits: Limits;
  maxParallel: number;
}

export interface DownloadManagerOptions {
  dataDir?: string;
  fetchImpl?: typeof fetch;
  persist?: boolean;
  /** Clock for speed samples (milliseconds). Defaults to Date.now. */
  clock?: () => number;
}

export class JobActionError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "JobActionError";
    this.status = status;
  }
}

interface Runtime {
  controller: AbortController;
  bucket: TokenBucket;
  samples: Array<{ t: number; b: number }>;
}

const STATE_FILE = "downloads.json";
const SPEED_WINDOW_MS = 2500;
const MAX_CHUNK_BYTES = 64 * 1024;
const MIN_CHUNK_BYTES = 8 * 1024;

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

function cloneJob(job: DownloadJob): DownloadJob {
  return { ...job, meta: job.meta ? { ...job.meta } : undefined };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function sanitizeStoredJob(raw: unknown): DownloadJob | null {
  const record = asRecord(raw);
  if (!record) return null;
  const statuses: JobStatus[] = ["queued", "running", "paused", "done", "error", "cancelled"];
  const id = record.id;
  const provider = record.provider;
  const model = record.model;
  const file = record.file;
  const url = record.url;
  const targetPath = record.targetPath;
  if (typeof id !== "string" || !id) return null;
  if (typeof provider !== "string" || typeof model !== "string" || typeof file !== "string") return null;
  if (typeof url !== "string" || typeof targetPath !== "string") return null;

  let status = statuses.includes(record.status as JobStatus) ? (record.status as JobStatus) : "error";
  const interrupted = status === "running";
  if (interrupted) status = "paused";
  const autoResume = status === "paused" && (interrupted || record.autoResume === true);

  const numberOr = (value: unknown, fallback = 0): number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;

  const now = new Date().toISOString();
  let meta: JobMeta | undefined;
  const rawMeta = asRecord(record.meta);
  if (rawMeta) {
    meta = {};
    if (typeof rawMeta.repo === "string") meta.repo = rawMeta.repo;
    if (typeof rawMeta.revision === "string") meta.revision = rawMeta.revision;
    if (typeof rawMeta.license === "string") meta.license = rawMeta.license;
    if (typeof rawMeta.gated === "boolean" || typeof rawMeta.gated === "string") meta.gated = rawMeta.gated;
  }

  return {
    id,
    provider,
    model,
    file,
    url,
    priority: Boolean(record.priority),
    status,
    bytesDone: numberOr(record.bytesDone),
    bytesTotal: numberOr(record.bytesTotal),
    speedBps: 0,
    error: typeof record.error === "string" ? record.error : null,
    targetPath,
    sha256: typeof record.sha256 === "string" ? record.sha256 : null,
    verified: typeof record.verified === "boolean" ? record.verified : null,
    phase: record.phase === "downloading" || record.phase === "verifying" ? record.phase : null,
    checkBytesDone: numberOr(record.checkBytesDone),
    createdAt: typeof record.createdAt === "string" ? record.createdAt : now,
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : now,
    finishedAt: typeof record.finishedAt === "string" ? record.finishedAt : null,
    meta,
    ...(autoResume ? { autoResume: true } : {}),
  };
}

/**
 * Owns the download queue. One job is one file. Jobs are started priority-first
 * then FIFO, at most `config.maxParallel` at a time. Limits and maxParallel are
 * re-read from config while jobs run, so changes apply without a restart.
 */
export class DownloadManager {
  private readonly jobs = new Map<string, DownloadJob>();
  private readonly runtimes = new Map<string, Runtime>();
  private readonly dataDir: string;
  private readonly statePath: string;
  private readonly fetchImpl?: typeof fetch;
  private readonly persistEnabled: boolean;
  private readonly clock: () => number;
  private readonly limiter: PriorityRateLimiter;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private loaded = false;
  private stopped = false;
  private warnedPersist = false;
  private readonly headersProvider: (job: DownloadJob) => Record<string, string>;

  constructor(options: DownloadManagerOptions = {}) {
    this.dataDir = options.dataDir ?? getDataDir();
    this.statePath = joinPosix(this.dataDir, STATE_FILE);
    this.fetchImpl = options.fetchImpl;
    this.persistEnabled = options.persist ?? true;
    this.clock = options.clock ?? (() => Date.now());
    // Shared with the Ollama throttling tunnel so all traffic obeys one total limit.
    this.limiter = getSharedRateLimiter();
    // Auth headers are built at request time. Hugging Face and ModelScope tokens
    // come from providerOptions and are never stored on a job.
    this.headersProvider = (job) =>
      job.provider === "modelscope" ? modelScopeHeadersForJob() : hfHeadersForJob(job.provider);
  }

  // -------------------------------------------------------------------------
  // State loading and saving
  // -------------------------------------------------------------------------

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (this.persistEnabled) this.loadState();
    this.schedule();
  }

  private loadState(): void {
    let raw: unknown;
    try {
      if (!existsSync(this.statePath)) return;
      raw = JSON.parse(readFileSync(this.statePath, "utf8").replace(/^\uFEFF/, ""));
    } catch {
      return;
    }
    const record = asRecord(raw);
    const list = record && Array.isArray(record.jobs) ? record.jobs : [];
    const resumeOnLaunch = getConfig().resumeOnLaunch !== false;
    let resumed = false;
    for (const item of list) {
      const job = sanitizeStoredJob(item);
      if (!job || this.jobs.has(job.id)) continue;
      // Refresh partial progress from disk for jobs that can still resume.
      if (job.status === "queued" || job.status === "paused" || job.status === "error" || job.status === "cancelled") {
        const part = fileSize(partPathFor(job.targetPath));
        if (part > 0) job.bytesDone = part;
      }
      // Jobs that were running when the app closed or crashed resume on launch
      // when the setting is on. Jobs the user paused by hand have no marker.
      if (job.status === "paused" && job.autoResume && resumeOnLaunch) {
        job.status = "queued";
        job.error = null;
        job.phase = null;
        job.checkBytesDone = 0;
        job.speedBps = 0;
        job.finishedAt = null;
        job.updatedAt = new Date().toISOString();
        delete job.autoResume;
        resumed = true;
      }
      this.jobs.set(job.id, job);
    }
    if (resumed && this.persistEnabled) this.persistNow();
  }

  private persistNow(): void {
    if (!this.persistEnabled) return;
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    try {
      mkdirSync(this.dataDir, { recursive: true });
      const jobs = Array.from(this.jobs.values()).map((job) => ({
        ...job,
        speedBps: 0,
        phase: job.status === "running" ? job.phase : null,
      }));
      const payload = { version: 1, savedAt: new Date().toISOString(), jobs };
      const tmp = `${this.statePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
      writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
      renameSync(tmp, this.statePath);
    } catch (error) {
      if (!this.warnedPersist) {
        this.warnedPersist = true;
        console.warn("[downloads] Could not save download state:", messageOf(error));
      }
    }
  }

  private persistSoon(delayMs = 750): void {
    if (!this.persistEnabled) return;
    if (delayMs <= 0) {
      this.persistNow();
      return;
    }
    if (this.persistTimer || this.stopped) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistNow();
    }, delayMs);
    (this.persistTimer as { unref?: () => void }).unref?.();
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  enqueue(spec: NewDownloadJob): DownloadJob {
    this.ensureLoaded();
    const now = new Date().toISOString();
    const size =
      typeof spec.size === "number" && Number.isFinite(spec.size) && spec.size > 0 ? Math.floor(spec.size) : 0;
    const job: DownloadJob = {
      id: randomUUID(),
      provider: String(spec.provider),
      model: String(spec.model),
      file: String(spec.file),
      url: String(spec.url),
      targetPath: String(spec.targetPath),
      priority: Boolean(spec.priority),
      status: "queued",
      bytesDone: 0,
      bytesTotal: size,
      speedBps: 0,
      error: null,
      sha256: spec.sha256 ?? null,
      verified: null,
      phase: null,
      checkBytesDone: 0,
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
      ...(spec.meta ? { meta: { ...spec.meta } } : {}),
    };
    this.jobs.set(job.id, job);
    this.persistSoon(0);
    this.schedule();
    return cloneJob(job);
  }

  snapshot(): DownloadsSnapshot {
    this.ensureLoaded();
    const config = getConfig();
    const counts: DownloadCounts = { queued: 0, running: 0, paused: 0, done: 0, error: 0, cancelled: 0 };
    const jobs: DownloadJob[] = [];
    let totalSpeed = 0;
    for (const job of this.jobs.values()) {
      counts[job.status]++;
      if (job.status === "running" && job.phase !== "verifying") totalSpeed += job.speedBps;
      jobs.push(cloneJob(job));
    }
    return {
      jobs,
      activeCount: counts.running,
      totalSpeedBps: Math.round(totalSpeed),
      counts,
      limits: { ...config.limits },
      maxParallel: config.maxParallel,
    };
  }

  setPriority(id: string, priority: boolean): DownloadJob {
    const job = this.getJobOrThrow(id);
    if (job.status !== "queued" && job.status !== "running") {
      throw new JobActionError("Priority can only be changed for queued or running downloads.", 409);
    }
    job.priority = Boolean(priority);
    job.updatedAt = new Date().toISOString();
    this.persistSoon(0);
    return cloneJob(job);
  }

  action(id: string, action: string): DownloadJob {
    const job = this.getJobOrThrow(id);
    const now = new Date().toISOString();

    if (action === "pause") {
      if (job.status === "queued") {
        job.status = "paused";
        delete job.autoResume;
        job.updatedAt = now;
        this.persistSoon(0);
        return cloneJob(job);
      }
      if (job.status !== "running") throw new JobActionError("Only queued or running downloads can be paused.", 409);
      job.status = "paused";
      delete job.autoResume;
      job.speedBps = 0;
      job.phase = null;
      job.checkBytesDone = 0;
      job.updatedAt = now;
      this.runtimes.get(job.id)?.controller.abort();
      this.persistSoon(0);
      this.schedule();
      return cloneJob(job);
    }

    if (action === "resume") {
      if (job.status !== "paused") throw new JobActionError("Only paused downloads can be resumed.", 409);
      this.requeue(job);
      return cloneJob(job);
    }

    if (action === "retry") {
      if (job.status !== "error" && job.status !== "cancelled") {
        throw new JobActionError("Only failed or cancelled downloads can be retried.", 409);
      }
      const part = fileSize(partPathFor(job.targetPath));
      job.bytesDone = part > 0 ? part : 0;
      this.requeue(job);
      return cloneJob(job);
    }

    throw new JobActionError(`Unknown action: ${action}`, 400);
  }

  /**
   * Cancel an active job (queued, running or paused): it becomes "cancelled"
   * and its partial file is removed. Remove a finished job (done, error,
   * cancelled): it is deleted from the list. Completed files are never deleted.
   */
  removeOrCancel(id: string): { ok: true; removed: boolean; job: DownloadJob | null } {
    const job = this.getJobOrThrow(id);
    if (job.status === "done" || job.status === "error" || job.status === "cancelled") {
      this.jobs.delete(job.id);
      this.persistSoon(0);
      return { ok: true, removed: true, job: cloneJob(job) };
    }

    job.status = "cancelled";
    delete job.autoResume;
    job.speedBps = 0;
    job.phase = null;
    job.checkBytesDone = 0;
    job.finishedAt = new Date().toISOString();
    job.updatedAt = job.finishedAt;
    this.runtimes.get(job.id)?.controller.abort();
    try {
      rmSync(partPathFor(job.targetPath), { force: true });
    } catch {
      // ignore
    }
    this.persistSoon(0);
    this.schedule();
    return { ok: true, removed: false, job: cloneJob(job) };
  }

  clearFinished(): number {
    this.ensureLoaded();
    let removed = 0;
    for (const [id, job] of Array.from(this.jobs.entries())) {
      if (job.status === "done" || job.status === "error" || job.status === "cancelled") {
        this.jobs.delete(id);
        removed++;
      }
    }
    if (removed > 0) this.persistSoon(0);
    return removed;
  }

  /** Load saved jobs and resume any interrupted ones when the setting allows (server startup). */
  loadOnLaunch(): void {
    this.ensureLoaded();
  }

  /** Stop every job and timer (shutdown and tests). Running jobs become paused. */
  shutdown(): void {
    this.stopped = true;
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    for (const [id, runtime] of this.runtimes) {
      runtime.controller.abort();
      const job = this.jobs.get(id);
      if (job && job.status === "running") {
        job.status = "paused";
        job.autoResume = true;
        job.speedBps = 0;
        job.phase = null;
        job.checkBytesDone = 0;
        job.updatedAt = new Date().toISOString();
      }
    }
    this.runtimes.clear();
    this.limiter.reset();
    if (this.loaded) this.persistNow();
  }

  // -------------------------------------------------------------------------
  // Scheduling and running
  // -------------------------------------------------------------------------

  private getJobOrThrow(id: string): DownloadJob {
    this.ensureLoaded();
    const job = this.jobs.get(id);
    if (!job) throw new JobActionError(`Download not found: ${id}`, 404);
    return job;
  }

  private requeue(job: DownloadJob): void {
    job.status = "queued";
    delete job.autoResume;
    job.error = null;
    job.phase = null;
    job.checkBytesDone = 0;
    job.speedBps = 0;
    job.finishedAt = null;
    job.updatedAt = new Date().toISOString();
    this.persistSoon(0);
    this.schedule();
  }

  private nextQueued(): DownloadJob | undefined {
    let first: DownloadJob | undefined;
    for (const job of this.jobs.values()) {
      if (job.status !== "queued") continue;
      if (job.priority) return job;
      if (!first) first = job;
    }
    return first;
  }

  private schedule(): void {
    if (this.stopped || !this.loaded) return;
    const config = getConfig();
    const limit = Math.min(10, Math.max(1, Math.trunc(config.maxParallel) || 3));
    let running = 0;
    for (const job of this.jobs.values()) {
      if (job.status === "running") running++;
    }
    while (running < limit) {
      const next = this.nextQueued();
      if (!next) break;
      this.startJob(next);
      running++;
    }
  }

  private startJob(job: DownloadJob): void {
    const controller = new AbortController();
    const runtime: Runtime = { controller, bucket: new TokenBucket(), samples: [] };
    job.status = "running";
    delete job.autoResume;
    job.phase = "downloading";
    job.checkBytesDone = 0;
    job.error = null;
    job.speedBps = 0;
    job.updatedAt = new Date().toISOString();
    this.runtimes.set(job.id, runtime);
    void this.runJob(job, runtime);
    this.persistSoon(0);
  }

  private async runJob(job: DownloadJob, runtime: Runtime): Promise<void> {
    const isCurrent = () => this.runtimes.get(job.id) === runtime;
    try {
      const result = await downloadFile({
        url: job.url,
        targetPath: job.targetPath,
        expectedSha256: job.sha256,
        expectedSize: job.bytesTotal > 0 ? job.bytesTotal : null,
        headers: this.headersProvider(job),
        signal: runtime.controller.signal,
        consume: (bytes, signal) => this.consume(job, runtime, bytes, signal),
        chunkSize: () => this.chunkSizeFor(job),
        fetchImpl: this.fetchImpl,
        onProgress: (progress) => this.onProgress(job, runtime, progress),
      });

      if (isCurrent() && job.status === "running") {
        job.status = "done";
        job.bytesDone = result.bytesDone;
        job.bytesTotal = result.bytesTotal > 0 ? result.bytesTotal : result.bytesDone;
        job.verified = result.verified;
        job.phase = null;
        job.checkBytesDone = 0;
        job.speedBps = 0;
        job.error = null;
        job.finishedAt = new Date().toISOString();
        job.updatedAt = job.finishedAt;

        if (job.meta?.repo) {
          try {
            updateModelSidecar({
              provider: job.provider,
              model: job.model,
              file: job.file,
              targetPath: job.targetPath,
              bytesDone: job.bytesDone,
              sha256: job.sha256,
              verified: job.verified,
              meta: job.meta,
            });
          } catch (error) {
            console.warn("[downloads] Could not write model metadata:", messageOf(error));
          }
        }
      }
    } catch (error) {
      if (isCurrent() && job.status === "running") {
        job.status = "error";
        job.error = error instanceof DownloadAbortedError ? "Download stopped." : messageOf(error);
        job.phase = null;
        job.checkBytesDone = 0;
        job.speedBps = 0;
        job.finishedAt = new Date().toISOString();
        job.updatedAt = job.finishedAt;
      }
    } finally {
      if (isCurrent()) {
        this.runtimes.delete(job.id);
        if (job.status === "cancelled") {
          try {
            rmSync(partPathFor(job.targetPath), { force: true });
          } catch {
            // ignore
          }
        }
        this.persistSoon(0);
        this.schedule();
      }
    }
  }

  private async consume(job: DownloadJob, runtime: Runtime, bytes: number, signal: AbortSignal): Promise<void> {
    const limits = getConfig().limits;
    const jobRate = jobRatePerSec(limits, job.priority);
    if (jobRate !== null) await runtime.bucket.take(bytes, jobRate, signal);
    await this.limiter.acquire(bytes, job.priority, signal);
  }

  private chunkSizeFor(job: DownloadJob): number {
    const limits = getConfig().limits;
    const jobRate = jobRatePerSec(limits, job.priority);
    const totalRate = totalRatePerSec(limits);
    if (jobRate === null) return MAX_CHUNK_BYTES;
    const effective = totalRate !== null ? Math.min(jobRate, totalRate) : jobRate;
    const target = effective * 0.05;
    return Math.min(MAX_CHUNK_BYTES, Math.max(MIN_CHUNK_BYTES, Math.round(target / 1024) * 1024));
  }

  private onProgress(job: DownloadJob, runtime: Runtime, progress: DownloadProgress): void {
    if (this.runtimes.get(job.id) !== runtime || job.status !== "running") return;

    const previousPhase = job.phase;
    job.bytesDone = progress.bytesDone;
    if (progress.bytesTotal > 0) job.bytesTotal = progress.bytesTotal;
    job.phase = progress.phase;

    const now = this.clock();
    if (progress.phase === "verifying") {
      // The download part is complete; track how far the SHA-256 check has got.
      const total = job.bytesTotal;
      const raw = typeof progress.checkBytesDone === "number" && Number.isFinite(progress.checkBytesDone)
        ? progress.checkBytesDone
        : 0;
      job.checkBytesDone = Math.round(total > 0 ? Math.min(total, Math.max(0, raw)) : Math.max(0, raw));
      if (previousPhase !== "verifying") runtime.samples = [];
      runtime.samples.push({ t: now, b: job.checkBytesDone });
      while (runtime.samples.length > 2 && now - runtime.samples[0]!.t > SPEED_WINDOW_MS) runtime.samples.shift();
      if (runtime.samples.length >= 2) {
        const first = runtime.samples[0]!;
        const last = runtime.samples[runtime.samples.length - 1]!;
        const dt = (last.t - first.t) / 1000;
        job.speedBps = dt > 0 ? Math.max(0, (last.b - first.b) / dt) : 0;
      } else {
        job.speedBps = 0;
      }
    } else {
      job.checkBytesDone = 0;
      if (previousPhase !== "downloading") runtime.samples = [];
      runtime.samples.push({ t: now, b: progress.bytesDone });
      while (runtime.samples.length > 2 && now - runtime.samples[0]!.t > SPEED_WINDOW_MS) runtime.samples.shift();
      if (runtime.samples.length >= 2) {
        const first = runtime.samples[0]!;
        const last = runtime.samples[runtime.samples.length - 1]!;
        const dt = (last.t - first.t) / 1000;
        job.speedBps = dt > 0 ? Math.max(0, (last.b - first.b) / dt) : 0;
      }
    }
    job.updatedAt = new Date().toISOString();
    this.persistSoon(1000);
  }
}

let singleton: { dataDir: string; manager: DownloadManager } | null = null;

/** The one download manager used by the API routes. */
export function getDownloadManager(): DownloadManager {
  const dataDir = getDataDir();
  if (!singleton || singleton.dataDir !== dataDir) {
    singleton?.manager.shutdown();
    const manager = new DownloadManager({ dataDir });
    singleton = { dataDir, manager };
    // A server startup call loads saved jobs here, so interrupted downloads
    // resume without waiting for the first /api/downloads request.
    manager.loadOnLaunch();
  }
  return singleton.manager;
}

/**
 * Stop the download manager only if it was already created this run. Used on
 * shutdown so headless modes never create/load the queue just to stop it.
 * Returns true when an existing manager was shut down.
 */
export function shutdownDownloadManagerIfStarted(): boolean {
  const existing = singleton;
  if (!existing) return false;
  singleton = null;
  existing.manager.shutdown();
  return true;
}

export function resetDownloadManagerForTests(): void {
  singleton?.manager.shutdown();
  singleton = null;
}
