import { describe, expect, test } from "bun:test";
import { DEFAULT_LIMITS } from "../src/core/config.ts";
import {
  DownloadAbortedError,
  MB,
  PriorityRateLimiter,
  TokenBucket,
  jobRatePerSec,
  totalRatePerSec,
} from "../src/engine/limiter.ts";

describe("rate helpers", () => {
  test("unlimited means no caps", () => {
    expect(jobRatePerSec(DEFAULT_LIMITS, false)).toBeNull();
    expect(jobRatePerSec(DEFAULT_LIMITS, true)).toBeNull();
    expect(totalRatePerSec(DEFAULT_LIMITS)).toBeNull();
  });

  test("per-download, priority and total caps", () => {
    const limits = { unlimited: false, totalMBps: 10, perDownloadMBps: 4, priorityMBps: 8 };
    expect(totalRatePerSec(limits)).toBe(10 * MB);
    expect(jobRatePerSec(limits, false)).toBe(4 * MB);
    expect(jobRatePerSec(limits, true)).toBe(8 * MB);

    // A job never gets more than the total cap.
    const tight = { unlimited: false, totalMBps: 3, perDownloadMBps: 4, priorityMBps: 8 };
    expect(jobRatePerSec(tight, false)).toBe(3 * MB);
    expect(jobRatePerSec(tight, true)).toBe(3 * MB);
  });
});

describe("TokenBucket (fake clock)", () => {
  test("first take uses the burst, later takes wait for tokens", async () => {
    let now = 0;
    const waits: number[] = [];
    const bucket = new TokenBucket({
      now: () => now,
      sleep: async (ms) => {
        waits.push(ms);
        now += ms;
      },
      burstSeconds: 0.1,
      burstMinBytes: 1000,
    });

    // rate 10,000 B/s -> burst 1,000 bytes
    await bucket.take(1000, 10_000);
    expect(waits).toEqual([]);
    expect(bucket.balance).toBe(0);

    await bucket.take(1000, 10_000);
    expect(waits).toEqual([100]);
    expect(bucket.balance).toBe(0);
  });

  test("chunks bigger than the burst go into debt and still make progress", async () => {
    let now = 0;
    const waits: number[] = [];
    const bucket = new TokenBucket({
      now: () => now,
      sleep: async (ms) => {
        waits.push(ms);
        now += ms;
      },
      burstSeconds: 0.1,
      burstMinBytes: 1000,
    });

    // burst 1000, take 3000 at 10,000 B/s -> wait 200 ms for the 2000 deficit
    await bucket.take(3000, 10_000);
    expect(waits).toEqual([200]);
    // After the wait the bucket has paid its debt: tokens = -2000 + 2000 = 0.
    expect(Math.abs(bucket.balance)).toBeLessThan(1e-6);
  });

  test("rate changes apply on the next take", async () => {
    let now = 0;
    const waits: number[] = [];
    const bucket = new TokenBucket({
      now: () => now,
      sleep: async (ms) => {
        waits.push(ms);
        now += ms;
      },
      burstSeconds: 0.1,
      burstMinBytes: 1000,
    });

    await bucket.take(1000, 10_000); // burst used
    await bucket.take(1000, 20_000); // deficit 1000 at 20,000 B/s -> 50 ms
    expect(waits).toEqual([50]);
    await bucket.take(1000, 10_000); // deficit 1000 at 10,000 B/s -> 100 ms
    expect(waits).toEqual([50, 100]);
  });

  test("unlimited rate never waits", async () => {
    let waits = 0;
    const bucket = new TokenBucket({
      sleep: async () => {
        waits++;
      },
    });
    await bucket.take(10_000_000, null);
    expect(waits).toBe(0);
  });

  test("an aborted signal rejects with DownloadAbortedError", async () => {
    const bucket = new TokenBucket({ burstSeconds: 0.1, burstMinBytes: 1000 });
    const controller = new AbortController();
    controller.abort();
    await expect(bucket.take(10, 1000, controller.signal)).rejects.toBeInstanceOf(DownloadAbortedError);
  });
});

describe("PriorityRateLimiter (real timers)", () => {
  test("priority waiters are served from the shared budget before normal waiters", async () => {
    const rate = 200_000; // 200 KB/s, burst = max(20 KB, 64 KB) = 64 KB
    const limiter = new PriorityRateLimiter(() => rate);
    try {
      // Drain the burst so both following requests must wait.
      await limiter.acquire(65_000, false);
      const order: string[] = [];
      const normal = limiter.acquire(30_000, false).then(() => order.push("normal"));
      const priority = limiter.acquire(30_000, true).then(() => order.push("priority"));
      expect(limiter.waiting).toBe(2);
      await Promise.all([normal, priority]);
      expect(order[0]).toBe("priority");
      expect(order).toEqual(["priority", "normal"]);
      expect(limiter.waiting).toBe(0);
    } finally {
      limiter.reset();
    }
  }, 5000);

  test("turning the limit off releases waiting jobs", async () => {
    let rate: number | null = 100_000;
    const limiter = new PriorityRateLimiter(() => rate);
    try {
      await limiter.acquire(65_000, false); // drain burst
      let resolved = false;
      const waiting = limiter.acquire(200_000, false).then(() => {
        resolved = true;
      });
      expect(limiter.waiting).toBe(1);
      await Bun.sleep(20);
      expect(resolved).toBe(false);
      rate = null;
      await waiting;
      expect(resolved).toBe(true);
      // Unlimited acquires return at once.
      await limiter.acquire(10_000_000, false);
      expect(limiter.waiting).toBe(0);
    } finally {
      limiter.reset();
    }
  }, 5000);

  test("aborting a queued waiter removes it", async () => {
    const limiter = new PriorityRateLimiter(() => 100_000);
    try {
      await limiter.acquire(65_000, false); // drain burst
      const controller = new AbortController();
      const waiting = limiter.acquire(100_000, false, controller.signal);
      expect(limiter.waiting).toBe(1);
      controller.abort();
      await expect(waiting).rejects.toBeInstanceOf(DownloadAbortedError);
      expect(limiter.waiting).toBe(0);
    } finally {
      limiter.reset();
    }
  }, 5000);
});
