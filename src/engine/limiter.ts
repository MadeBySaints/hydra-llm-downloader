import { getConfig, type Limits } from "../core/config.ts";

/** Bandwidth limits use decimal megabytes (1 MB = 1,000,000 bytes), as shown in the UI. */
export const MB = 1_000_000;

/** Smallest burst a bucket allows, so one 64 KB read chunk always fits. */
export const MIN_BURST_BYTES = 64 * 1024;

/** Default burst window: 100 ms worth of tokens (capped below by MIN_BURST_BYTES). */
export const DEFAULT_BURST_SECONDS = 0.1;

export class DownloadAbortedError extends Error {
  constructor(message = "Download stopped.") {
    super(message);
    this.name = "AbortError";
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DownloadAbortedError();
}

/** Abortable sleep. Rejects with DownloadAbortedError when the signal fires. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DownloadAbortedError());
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      cleanup();
      reject(new DownloadAbortedError());
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Bytes per second cap for one job, or null when unlimited. */
export function jobRatePerSec(limits: Limits, priority: boolean): number | null {
  if (limits.unlimited) return null;
  const mbps = priority
    ? Math.min(limits.priorityMBps, limits.totalMBps)
    : Math.min(limits.perDownloadMBps, limits.totalMBps);
  return mbps > 0 ? mbps * MB : null;
}

/** Bytes per second cap across all jobs, or null when unlimited. */
export function totalRatePerSec(limits: Limits): number | null {
  if (limits.unlimited) return null;
  return limits.totalMBps > 0 ? limits.totalMBps * MB : null;
}

export interface TokenBucketOptions {
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  burstSeconds?: number;
  burstMinBytes?: number;
}

/**
 * Per-job token bucket. The rate is passed on every take() call so config
 * changes apply to the next chunk. A deficit creates a short negative balance
 * (debt) so chunks larger than the burst never deadlock.
 */
export class TokenBucket {
  private tokens = 0;
  private last: number | null = null;
  private rate = 0;
  private readonly now: () => number;
  private readonly wait: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly burstSeconds: number;
  private readonly burstMinBytes: number;

  constructor(options: TokenBucketOptions = {}) {
    this.now = options.now ?? (() => performance.now());
    this.wait = options.sleep ?? sleep;
    this.burstSeconds = options.burstSeconds ?? DEFAULT_BURST_SECONDS;
    this.burstMinBytes = options.burstMinBytes ?? MIN_BURST_BYTES;
  }

  private burst(ratePerSec: number): number {
    return Math.max(ratePerSec * this.burstSeconds, this.burstMinBytes);
  }

  /** Current token balance (for tests). */
  get balance(): number {
    return this.tokens;
  }

  /** Wait until `bytes` may be sent at `ratePerSec` (bytes/sec). Null = unlimited. */
  async take(bytes: number, ratePerSec: number | null, signal?: AbortSignal): Promise<void> {
    if (bytes <= 0) return;
    throwIfAborted(signal);
    if (ratePerSec == null || ratePerSec <= 0) return;

    const now = this.now();
    const burst = this.burst(ratePerSec);
    if (this.last === null) {
      this.tokens = burst;
      this.last = now;
    } else {
      const elapsed = Math.max(0, now - this.last);
      this.tokens = Math.min(burst, this.tokens + (elapsed / 1000) * this.rate);
      this.last = now;
    }
    this.rate = ratePerSec;

    if (this.tokens >= bytes) {
      this.tokens -= bytes;
      return;
    }

    const deficit = bytes - this.tokens;
    const waitMs = (deficit / ratePerSec) * 1000;
    // Go into debt now; later refills pay the debt back.
    this.tokens -= bytes;
    await this.wait(waitMs, signal);
    // Account for the tokens refilled while waiting so the balance is exact.
    const wake = this.now();
    const since = this.last ?? wake;
    const elapsed = Math.max(0, wake - since);
    this.tokens = Math.min(this.burst(ratePerSec), this.tokens + (elapsed / 1000) * this.rate);
    this.last = wake;
  }
}

interface Waiter {
  bytes: number;
  priority: boolean;
  resolve: () => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

/** Maximum time between scheduler wake-ups, so config changes apply quickly. */
const MAX_PUMP_DELAY_MS = 100;

/**
 * Process-wide total bandwidth limiter shared by every running job. Priority
 * waiters are served from the shared budget before normal waiters; waiters of
 * the same class are served first-come first-served. The rate comes from a
 * provider function and is re-read on every wake-up, so config changes apply
 * without restarting jobs. A null rate means unlimited.
 */
export class PriorityRateLimiter {
  private waiters: Waiter[] = [];
  private tokens = 0;
  private last: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly getRate: () => number | null;
  private readonly now: () => number;

  constructor(getRate: () => number | null, now: () => number = () => performance.now()) {
    this.getRate = getRate;
    this.now = now;
  }

  /** Number of jobs currently waiting for tokens (for tests). */
  get waiting(): number {
    return this.waiters.length;
  }

  private effectiveRate(): number | null {
    const rate = this.getRate();
    return rate != null && rate > 0 ? rate : null;
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private refill(rate: number): void {
    const now = this.now();
    const burst = Math.max(rate * DEFAULT_BURST_SECONDS, MIN_BURST_BYTES);
    if (this.last === null) {
      this.tokens = burst;
    } else {
      const elapsed = Math.max(0, now - this.last);
      this.tokens = Math.min(burst, this.tokens + (elapsed / 1000) * rate);
    }
    this.last = now;
  }

  private detach(waiter: Waiter): void {
    if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener("abort", waiter.onAbort);
  }

  private nextWaiter(): Waiter | undefined {
    if (this.waiters.length === 0) return undefined;
    const priorityIndex = this.waiters.findIndex((waiter) => waiter.priority);
    return this.waiters[priorityIndex >= 0 ? priorityIndex : 0];
  }

  private pump(): void {
    this.clearTimer();

    if (this.waiters.length === 0) return;

    const rate = this.effectiveRate();
    if (rate === null) {
      // Unlimited: release everything in priority order.
      while (this.waiters.length > 0) {
        const waiter = this.nextWaiter()!;
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        this.detach(waiter);
        waiter.resolve();
      }
      return;
    }

    this.refill(rate);
    const burst = Math.max(rate * DEFAULT_BURST_SECONDS, MIN_BURST_BYTES);
    while (this.waiters.length > 0) {
      const waiter = this.nextWaiter()!;
      if (this.tokens >= waiter.bytes) {
        this.tokens -= waiter.bytes;
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        this.detach(waiter);
        waiter.resolve();
        continue;
      }
      if (waiter.bytes > burst && this.tokens >= burst) {
        // A request bigger than the burst is granted once the burst is full;
        // the balance goes into debt and later refills pay it back.
        this.tokens -= waiter.bytes;
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        this.detach(waiter);
        waiter.resolve();
        continue;
      }
      const goal = Math.min(waiter.bytes, burst);
      const deficit = Math.max(1, goal - this.tokens);
      const delay = Math.min(MAX_PUMP_DELAY_MS, Math.max(1, (deficit / rate) * 1000));
      this.timer = setTimeout(() => {
        this.timer = null;
        this.pump();
      }, delay);
      (this.timer as { unref?: () => void }).unref?.();
      return;
    }
  }

  /** Wait for `bytes` from the shared total budget. */
  acquire(bytes: number, priority: boolean, signal?: AbortSignal): Promise<void> {
    if (bytes <= 0) return Promise.resolve();
    if (signal?.aborted) return Promise.reject(new DownloadAbortedError());

    const rate = this.effectiveRate();
    if (rate === null) {
      // Unlimited right now: no waiting. Pump in case waiters queued before the
      // limit was turned off.
      if (this.waiters.length > 0) this.pump();
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = { bytes, priority, resolve, reject, signal };
      if (signal) {
        waiter.onAbort = () => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          this.detach(waiter);
          reject(new DownloadAbortedError());
          this.pump();
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      this.waiters.push(waiter);
      this.pump();
    });
  }

  /** Drop all waiters (tests / shutdown). */
  reset(): void {
    this.clearTimer();
    for (const waiter of this.waiters) {
      this.detach(waiter);
      waiter.reject(new DownloadAbortedError("Limiter stopped."));
    }
    this.waiters = [];
    this.last = null;
    this.tokens = 0;
  }
}

let sharedLimiter: PriorityRateLimiter | null = null;

/**
 * Process-wide total bandwidth limiter shared by download jobs and the
 * Ollama throttling tunnel, so every download path draws from one budget.
 */
export function getSharedRateLimiter(): PriorityRateLimiter {
  if (!sharedLimiter) {
    sharedLimiter = new PriorityRateLimiter(() => totalRatePerSec(getConfig().limits));
  }
  return sharedLimiter;
}

/** Drop the shared limiter (tests). */
export function resetSharedRateLimiterForTests(): void {
  sharedLimiter?.reset();
  sharedLimiter = null;
}
