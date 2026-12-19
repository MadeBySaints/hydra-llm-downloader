import { randomUUID } from "node:crypto";
import { OllamaError, pullOllamaModel, validateModelName, type OllamaPullEvent } from "../providers/ollama.ts";

export type OllamaPullStatus = "running" | "done" | "error" | "aborted";

export interface OllamaPullJob {
  id: string;
  model: string;
  status: OllamaPullStatus;
  /** Bytes downloaded across all layers (sum of the layer progress Ollama reports). */
  bytesDone: number;
  bytesTotal: number;
  speedBps: number;
  percent: number | null;
  statusText: string;
  error: string | null;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface OllamaPullsSnapshot {
  pulls: OllamaPullJob[];
  activeCount: number;
  totalSpeedBps: number;
}

export type OllamaPullRunner = (
  model: string,
  options: { signal: AbortSignal; onEvent: (event: OllamaPullEvent) => void },
) => Promise<void>;

export interface OllamaPullTrackerOptions {
  runner?: OllamaPullRunner;
  /** Clock for speed samples (milliseconds). Defaults to Date.now. */
  clock?: () => number;
}

interface InternalPull {
  job: OllamaPullJob;
  controller: AbortController;
  layers: Map<string, { total: number; completed: number }>;
  samples: Array<{ t: number; b: number }>;
}

const SPEED_WINDOW_MS = 2500;
const MAX_FINISHED_PULLS = 20;

function clonePull(job: OllamaPullJob): OllamaPullJob {
  return { ...job };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Tracks Ollama pulls that were started through the API. State is kept in
 * memory only: Ollama owns the download and its partial layers.
 */
export class OllamaPullTracker {
  private readonly pulls = new Map<string, InternalPull>();
  private readonly runner: OllamaPullRunner;
  private readonly clock: () => number;

  constructor(options: OllamaPullTrackerOptions = {}) {
    this.runner = options.runner ?? ((model, runnerOptions) => pullOllamaModel(model, runnerOptions));
    this.clock = options.clock ?? (() => Date.now());
  }

  /** Start a pull (or return the already running pull for the same model). */
  start(modelInput: unknown): { pull: OllamaPullJob; reused: boolean } {
    const model = validateModelName(modelInput);
    for (const internal of this.pulls.values()) {
      if (internal.job.model === model && internal.job.status === "running") {
        return { pull: clonePull(internal.job), reused: true };
      }
    }

    const now = new Date().toISOString();
    const job: OllamaPullJob = {
      id: randomUUID(),
      model,
      status: "running",
      bytesDone: 0,
      bytesTotal: 0,
      speedBps: 0,
      percent: null,
      statusText: "Starting pull…",
      error: null,
      startedAt: now,
      updatedAt: now,
      finishedAt: null,
    };
    const internal: InternalPull = { job, controller: new AbortController(), layers: new Map(), samples: [] };
    this.pulls.set(job.id, internal);
    void this.run(internal);
    return { pull: clonePull(job), reused: false };
  }

  get(id: string): OllamaPullJob | null {
    const internal = this.pulls.get(id);
    return internal ? clonePull(internal.job) : null;
  }

  snapshot(): OllamaPullsSnapshot {
    const pulls = Array.from(this.pulls.values()).map((internal) => clonePull(internal.job));
    let activeCount = 0;
    let totalSpeedBps = 0;
    for (const pull of pulls) {
      if (pull.status === "running") {
        activeCount += 1;
        totalSpeedBps += pull.speedBps;
      }
    }
    return { pulls, activeCount, totalSpeedBps };
  }

  /** Stop waiting for a pull. Ollama itself may continue the download in the background. */
  abort(id: string): OllamaPullJob {
    const internal = this.pulls.get(id);
    if (!internal) throw new OllamaError("Pull not found.", 404);
    if (internal.job.status === "running") {
      this.finish(internal, "aborted");
      internal.controller.abort();
    }
    return clonePull(internal.job);
  }

  /** Abort every running pull (tests / shutdown). */
  shutdown(): void {
    for (const internal of this.pulls.values()) {
      if (internal.job.status === "running") {
        this.finish(internal, "aborted");
        internal.controller.abort();
      }
    }
    this.pulls.clear();
  }

  private async run(internal: InternalPull): Promise<void> {
    const { job, controller } = internal;
    try {
      await this.runner(job.model, {
        signal: controller.signal,
        onEvent: (event) => this.onEvent(internal, event),
      });
      if (controller.signal.aborted) {
        this.finish(internal, "aborted");
        return;
      }
      this.finish(internal, "done");
    } catch (error) {
      if (controller.signal.aborted) {
        this.finish(internal, "aborted");
        return;
      }
      this.finish(internal, "error", messageOf(error));
    }
  }

  private onEvent(internal: InternalPull, event: OllamaPullEvent): void {
    const { job } = internal;
    if (job.status !== "running") return;

    if (event.status) job.statusText = event.status;
    if (typeof event.digest === "string" && event.digest) {
      const layer = internal.layers.get(event.digest) ?? { total: 0, completed: 0 };
      if (typeof event.total === "number" && event.total > 0) layer.total = Math.max(layer.total, event.total);
      if (typeof event.completed === "number" && event.completed >= 0) {
        layer.completed = Math.max(layer.completed, event.completed);
      }
      internal.layers.set(event.digest, layer);
    }

    let total = 0;
    let done = 0;
    for (const layer of internal.layers.values()) {
      total += layer.total;
      done += layer.total > 0 ? Math.min(layer.completed, layer.total) : layer.completed;
    }
    job.bytesTotal = total;
    job.bytesDone = done;
    job.percent = total > 0 ? Math.min(100, Math.round((done / total) * 1000) / 10) : null;

    const now = this.clock();
    internal.samples.push({ t: now, b: done });
    while (internal.samples.length > 2 && now - internal.samples[0]!.t > SPEED_WINDOW_MS) internal.samples.shift();
    if (internal.samples.length >= 2) {
      const first = internal.samples[0]!;
      const last = internal.samples[internal.samples.length - 1]!;
      const dt = (last.t - first.t) / 1000;
      job.speedBps = dt > 0 ? Math.max(0, (last.b - first.b) / dt) : 0;
    }
    job.updatedAt = new Date().toISOString();
  }

  private finish(internal: InternalPull, status: Exclude<OllamaPullStatus, "running">, error?: string): void {
    const { job } = internal;
    if (job.status !== "running") return;
    const now = new Date().toISOString();
    job.status = status;
    job.speedBps = 0;
    job.updatedAt = now;
    job.finishedAt = now;
    if (status === "done") {
      if (job.bytesTotal > 0) {
        job.bytesDone = job.bytesTotal;
        job.percent = 100;
      }
      job.statusText = "success";
      job.error = null;
    } else if (status === "aborted") {
      job.statusText = "Stopped";
      job.error = null;
    } else {
      job.statusText = "Failed";
      job.error = error || "Pull failed.";
    }
    this.trimFinished();
  }

  private trimFinished(): void {
    let finished = 0;
    for (const internal of this.pulls.values()) {
      if (internal.job.status !== "running") finished += 1;
    }
    if (finished <= MAX_FINISHED_PULLS) return;
    for (const [id, internal] of this.pulls) {
      if (finished <= MAX_FINISHED_PULLS) break;
      if (internal.job.status !== "running") {
        this.pulls.delete(id);
        finished -= 1;
      }
    }
  }
}

let singleton: OllamaPullTracker | null = null;

/** The one pull tracker used by the API routes. */
export function getOllamaPullTracker(): OllamaPullTracker {
  if (!singleton) singleton = new OllamaPullTracker();
  return singleton;
}

export function resetOllamaPullTrackerForTests(): void {
  singleton?.shutdown();
  singleton = null;
}
