import { createHash } from "node:crypto";

/**
 * Shared gate for outbound model metadata lookups (search, model files, licence).
 * Each provider gets its own token bucket, FIFO wait queue, TTL cache and
 * single-flight map. Cached answers cost no token. The gate keeps Hydra polite
 * to huggingface.co and modelscope.cn and stops repeated UI clicks from
 * spamming their services.
 */

export type LookupProvider = "huggingface" | "modelscope";

export interface LookupGateOptions {
  limitPerMinute: number;
  burst: number;
  maxWaitMs: number;
}

export interface LookupSnapshot {
  limitPerMinute: number;
  burst: number;
  available: number;
  queued: number;
  nextSlotInSeconds: number;
  cachedLookups: number;
  upstreamLookups: number;
  cacheEntries: number;
}

export interface LookupProviderSummary extends LookupSnapshot {
  label: string;
  searchCacheMinutes: number;
  modelCacheMinutes: number;
  limitEnvVar: string;
}

export const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
export const MODEL_CACHE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_WAIT_MS = 15_000;
const CACHE_LIMIT = 300;

const PROVIDER_SETTINGS: Record<
  LookupProvider,
  { label: string; limitPerMinute: number; burst: number; limitEnvVar: string }
> = {
  huggingface: {
    label: "Hugging Face",
    limitPerMinute: 30,
    burst: 10,
    limitEnvVar: "HYDRA_HF_LOOKUPS_PER_MIN",
  },
  modelscope: {
    label: "ModelScope",
    limitPerMinute: 20,
    burst: 8,
    limitEnvVar: "HYDRA_MODELSCOPE_LOOKUPS_PER_MIN",
  },
};

/** Raised when a lookup would wait longer than the gate allows. Maps to HTTP 429. */
export class LookupBusyError extends Error {
  readonly status = 429;
  readonly provider: LookupProvider;
  readonly retryAfterSeconds: number;

  constructor(provider: LookupProvider, retryAfterSeconds: number) {
    const label = PROVIDER_SETTINGS[provider].label;
    const seconds = Math.max(1, Math.ceil(retryAfterSeconds));
    super(`Lookup limit for ${label} reached to avoid spamming the service. Try again in ${seconds} s.`);
    this.name = "LookupBusyError";
    this.provider = provider;
    this.retryAfterSeconds = seconds;
  }
}

interface Waiter {
  resolve: () => void;
  reject: (error: Error) => void;
}

interface CacheEntry {
  value: unknown;
  expiresAt: number;
}

export class LookupGate {
  readonly provider: LookupProvider;
  readonly limitPerMinute: number;
  readonly burst: number;
  readonly maxWaitMs: number;
  private tokens: number;
  private lastRefill: number;
  private queue: Waiter[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private cachedLookups = 0;
  private upstreamLookups = 0;

  constructor(provider: LookupProvider, options: LookupGateOptions) {
    this.provider = provider;
    this.limitPerMinute = Math.max(1, Math.floor(options.limitPerMinute));
    this.burst = Math.max(1, Math.floor(options.burst));
    this.maxWaitMs = Math.max(0, Math.floor(options.maxWaitMs));
    this.tokens = this.burst;
    this.lastRefill = Date.now();
  }

  private ratePerMs(): number {
    return this.limitPerMinute / 60_000;
  }

  private refill(now = Date.now()): void {
    const elapsed = Math.max(0, now - this.lastRefill);
    if (elapsed > 0) {
      this.tokens = Math.min(this.burst, this.tokens + elapsed * this.ratePerMs());
      this.lastRefill = now;
    }
  }

  private msUntilTokens(count: number): number {
    if (this.tokens >= count) return 0;
    return Math.ceil((count - this.tokens) / this.ratePerMs());
  }

  /** Take one lookup slot. Waits in FIFO order. Rejects with LookupBusyError when the wait is too long. */
  acquire(): Promise<void> {
    this.refill();
    if (this.queue.length === 0 && this.tokens >= 1) {
      this.tokens -= 1;
      return Promise.resolve();
    }
    const waitMs = this.msUntilTokens(this.queue.length + 1);
    if (waitMs > this.maxWaitMs) {
      return Promise.reject(new LookupBusyError(this.provider, waitMs / 1000));
    }
    return new Promise<void>((resolve, reject) => {
      this.queue.push({ resolve, reject });
      this.schedulePump();
    });
  }

  private schedulePump(): void {
    if (this.timer || this.queue.length === 0) return;
    const waitMs = Math.max(1, this.msUntilTokens(1));
    this.timer = setTimeout(() => {
      this.timer = null;
      this.pump();
    }, waitMs);
  }

  private pump(): void {
    this.refill();
    while (this.queue.length > 0 && this.tokens >= 1) {
      this.tokens -= 1;
      this.queue.shift()!.resolve();
    }
    if (this.queue.length > 0) this.schedulePump();
  }

  /**
   * Return a cached answer for `key`, join an in-flight lookup for the same
   * key, or wait for a slot and run `work`. Successful answers are cached for
   * `ttlMs`; errors are never cached. With `bypassCache` the cached answer is
   * skipped (for an explicit refresh), but a lookup slot is still needed and
   * a successful answer replaces the cached entry.
   */
  async run<T>(key: string, work: () => Promise<T>, ttlMs: number, options: { bypassCache?: boolean } = {}): Promise<T> {
    const now = Date.now();
    const cached = this.cache.get(key);
    if (!options.bypassCache && cached && cached.expiresAt > now) {
      this.cachedLookups += 1;
      // Move the entry to the end so the least recently used entries leave first.
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached.value as T;
    }
    if (cached && cached.expiresAt <= now) this.cache.delete(key);

    const pending = this.inFlight.get(key);
    if (pending) return pending as Promise<T>;

    const task = (async () => {
      await this.acquire();
      const value = await work();
      this.upstreamLookups += 1;
      this.cache.set(key, { value, expiresAt: Date.now() + ttlMs });
      while (this.cache.size > CACHE_LIMIT) {
        const oldest = this.cache.keys().next().value;
        if (oldest === undefined) break;
        this.cache.delete(oldest);
      }
      return value;
    })();
    this.inFlight.set(key, task);
    try {
      return await task;
    } finally {
      this.inFlight.delete(key);
    }
  }

  snapshot(): LookupSnapshot {
    this.refill();
    const nextSlotMs = this.queue.length > 0 ? this.msUntilTokens(1) : 0;
    return {
      limitPerMinute: this.limitPerMinute,
      burst: this.burst,
      available: Math.floor(this.tokens + 1e-9),
      queued: this.queue.length,
      nextSlotInSeconds: Math.ceil(nextSlotMs / 1000),
      cachedLookups: this.cachedLookups,
      upstreamLookups: this.upstreamLookups,
      cacheEntries: this.cache.size,
    };
  }

  /** Test helper: stop timers, reject waiters, refill tokens and forget cache and counters. */
  resetForTests(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const waiters = this.queue.splice(0);
    for (const waiter of waiters) waiter.reject(new Error("Lookup gate reset."));
    this.inFlight.clear();
    this.cache.clear();
    this.tokens = this.burst;
    this.lastRefill = Date.now();
    this.cachedLookups = 0;
    this.upstreamLookups = 0;
  }
}

let gates: Map<LookupProvider, LookupGate> | null = null;

function envLimit(envVar: string, fallback: number): number {
  const raw = process.env[envVar]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 1) return fallback;
  return Math.min(100_000, Math.floor(value));
}

/** Shared gate for one provider. The limit is read from the environment on first use. */
export function getLookupGate(provider: LookupProvider): LookupGate {
  if (!gates) gates = new Map();
  let gate = gates.get(provider);
  if (!gate) {
    const settings = PROVIDER_SETTINGS[provider];
    const limitPerMinute = envLimit(settings.limitEnvVar, settings.limitPerMinute);
    gate = new LookupGate(provider, {
      limitPerMinute,
      burst: Math.min(limitPerMinute, settings.burst),
      maxWaitMs: DEFAULT_MAX_WAIT_MS,
    });
    gates.set(provider, gate);
  }
  return gate;
}

/** Test helper: clear every gate and its cache so new env limits apply. */
export function resetLookupGatesForTests(): void {
  if (gates) {
    for (const gate of gates.values()) gate.resetForTests();
  }
  gates = null;
}

/** Status of every lookup gate for GET /api/lookups. */
export function lookupSummary(): Record<LookupProvider, LookupProviderSummary> {
  const summary = {} as Record<LookupProvider, LookupProviderSummary>;
  for (const provider of Object.keys(PROVIDER_SETTINGS) as LookupProvider[]) {
    const settings = PROVIDER_SETTINGS[provider];
    summary[provider] = {
      label: settings.label,
      limitEnvVar: settings.limitEnvVar,
      searchCacheMinutes: Math.round(SEARCH_CACHE_TTL_MS / 60_000),
      modelCacheMinutes: Math.round(MODEL_CACHE_TTL_MS / 60_000),
      ...getLookupGate(provider).snapshot(),
    };
  }
  return summary;
}

/** Short, non-reversible tag for an auth token so cache keys change when a token changes. */
export function tokenKeyPart(token: string | null | undefined): string {
  if (!token) return "anon";
  return createHash("sha256").update(token).digest("hex").slice(0, 12);
}
