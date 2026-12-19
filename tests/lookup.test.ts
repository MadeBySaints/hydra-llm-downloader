import { afterEach, describe, expect, test } from "bun:test";
import {
  LookupBusyError,
  LookupGate,
  MODEL_CACHE_TTL_MS,
  SEARCH_CACHE_TTL_MS,
  lookupSummary,
  resetLookupGatesForTests,
  tokenKeyPart,
} from "../src/providers/lookup.ts";

afterEach(() => {
  delete process.env.HYDRA_HF_LOOKUPS_PER_MIN;
  delete process.env.HYDRA_MODELSCOPE_LOOKUPS_PER_MIN;
  resetLookupGatesForTests();
});

describe("LookupGate", () => {
  test("burst lets the first calls pass, then waits at the configured rate", async () => {
    // 600 per minute = 10 per second (one token every 100 ms), burst 2.
    const gate = new LookupGate("huggingface", { limitPerMinute: 600, burst: 2, maxWaitMs: 1000 });
    const start = Date.now();
    await gate.acquire();
    await gate.acquire();
    expect(Date.now() - start).toBeLessThan(80);

    await gate.acquire();
    expect(Date.now() - start).toBeGreaterThanOrEqual(70);
  });

  test("rejects with LookupBusyError when the wait would exceed maxWaitMs", async () => {
    // 60 per minute = 1 per second, burst 1, so the next slot is 1 s away.
    const gate = new LookupGate("modelscope", { limitPerMinute: 60, burst: 1, maxWaitMs: 20 });
    await gate.acquire();

    const error = (await gate.acquire().catch((caught) => caught)) as LookupBusyError;
    expect(error).toBeInstanceOf(LookupBusyError);
    expect(error.status).toBe(429);
    expect(error.provider).toBe("modelscope");
    expect(error.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(error.message).toContain("ModelScope");
    expect(error.message).toContain("spamming");
    expect(error.message).toContain("Try again in");

    const snapshot = gate.snapshot();
    expect(snapshot.available).toBe(0);
    expect(snapshot.queued).toBe(0);
  });

  test("a queued lookup waits for its turn and the snapshot reports the queue", async () => {
    // 1200 per minute = 20 per second (one token every 50 ms), burst 1.
    const gate = new LookupGate("huggingface", { limitPerMinute: 1200, burst: 1, maxWaitMs: 1000 });
    await gate.acquire();

    let finished = false;
    const pending = gate.acquire().then(() => {
      finished = true;
    });
    const snapshot = gate.snapshot();
    expect(snapshot.queued).toBe(1);
    expect(snapshot.nextSlotInSeconds).toBeGreaterThanOrEqual(1);
    expect(finished).toBe(false);

    await pending;
    expect(finished).toBe(true);
    expect(gate.snapshot().queued).toBe(0);
  });

  test("cached answers return without work or a new slot", async () => {
    const gate = new LookupGate("huggingface", { limitPerMinute: 60, burst: 1, maxWaitMs: 0 });
    let calls = 0;
    const work = async () => {
      calls += 1;
      return { value: 42 };
    };

    const first = await gate.run("key", work, 60_000);
    const second = await gate.run("key", work, 60_000);
    expect(first).toEqual({ value: 42 });
    expect(second).toBe(first);
    expect(calls).toBe(1);

    const snapshot = gate.snapshot();
    expect(snapshot.available).toBe(0);
    expect(snapshot.upstreamLookups).toBe(1);
    expect(snapshot.cachedLookups).toBe(1);
    expect(snapshot.cacheEntries).toBe(1);
  });

  test("bypassCache runs the work again and still uses a lookup slot", async () => {
    const gate = new LookupGate("huggingface", { limitPerMinute: 600, burst: 2, maxWaitMs: 1000 });
    let calls = 0;
    const work = async () => {
      calls += 1;
      return calls;
    };
    expect(await gate.run("key", work, 60_000)).toBe(1);
    expect(await gate.run("key", work, 60_000)).toBe(1);
    expect(await gate.run("key", work, 60_000, { bypassCache: true })).toBe(2);
    expect(await gate.run("key", work, 60_000)).toBe(2);
    expect(calls).toBe(2);
    const snapshot = gate.snapshot();
    expect(snapshot.available).toBe(0);
    expect(snapshot.upstreamLookups).toBe(2);
    expect(snapshot.cachedLookups).toBe(2);
  });

  test("single-flight shares one upstream call for the same key", async () => {
    const gate = new LookupGate("modelscope", { limitPerMinute: 600, burst: 5, maxWaitMs: 1000 });
    let calls = 0;
    let release!: () => void;
    const blocker = new Promise<void>((resolve) => {
      release = resolve;
    });
    const work = async () => {
      calls += 1;
      await blocker;
      return "done";
    };

    const first = gate.run("same", work, 60_000);
    const second = gate.run("same", work, 60_000);
    await Bun.sleep(10);
    release();
    expect(await first).toBe("done");
    expect(await second).toBe("done");
    expect(calls).toBe(1);
    expect(gate.snapshot().upstreamLookups).toBe(1);
  });

  test("errors are not cached and a retry runs the work again", async () => {
    const gate = new LookupGate("huggingface", { limitPerMinute: 600, burst: 5, maxWaitMs: 1000 });
    let calls = 0;
    await expect(
      gate.run(
        "key",
        async () => {
          calls += 1;
          throw new Error("boom");
        },
        60_000,
      ),
    ).rejects.toThrow("boom");

    const value = await gate.run(
      "key",
      async () => {
        calls += 1;
        return "ok";
      },
      60_000,
    );
    expect(value).toBe("ok");
    expect(calls).toBe(2);
    expect(gate.snapshot().cacheEntries).toBe(1);
  });

  test("entries expire after their TTL", async () => {
    const gate = new LookupGate("huggingface", { limitPerMinute: 600, burst: 5, maxWaitMs: 1000 });
    let calls = 0;
    const work = async () => {
      calls += 1;
      return calls;
    };
    expect(await gate.run("key", work, 15)).toBe(1);
    expect(await gate.run("key", work, 15)).toBe(1);
    await Bun.sleep(35);
    expect(await gate.run("key", work, 15)).toBe(2);
  });

  test("lookupSummary reads limits from env on first use and resets for tests", () => {
    process.env.HYDRA_HF_LOOKUPS_PER_MIN = "2";
    const summary = lookupSummary();
    expect(summary.huggingface.limitPerMinute).toBe(2);
    expect(summary.huggingface.burst).toBe(2);
    expect(summary.huggingface.searchCacheMinutes).toBe(5);
    expect(summary.huggingface.modelCacheMinutes).toBe(10);
    expect(summary.huggingface.limitEnvVar).toBe("HYDRA_HF_LOOKUPS_PER_MIN");
    expect(summary.huggingface.available).toBe(2);
    expect(summary.modelscope.label).toBe("ModelScope");
    expect(summary.modelscope.limitPerMinute).toBe(20);
    expect(summary.modelscope.burst).toBe(8);

    // Invalid env values fall back to the default.
    resetLookupGatesForTests();
    process.env.HYDRA_HF_LOOKUPS_PER_MIN = "lots";
    expect(lookupSummary().huggingface.limitPerMinute).toBe(30);

    resetLookupGatesForTests();
    delete process.env.HYDRA_HF_LOOKUPS_PER_MIN;
    expect(lookupSummary().huggingface.limitPerMinute).toBe(30);
  });

  test("tokenKeyPart hides tokens and changes with the token", () => {
    expect(tokenKeyPart(null)).toBe("anon");
    expect(tokenKeyPart(undefined)).toBe("anon");
    const first = tokenKeyPart("hf_secret_one");
    const second = tokenKeyPart("hf_secret_two");
    expect(first).not.toBe(second);
    expect(first).toHaveLength(12);
    expect(first).not.toContain("secret");
    expect(SEARCH_CACHE_TTL_MS).toBe(300_000);
    expect(MODEL_CACHE_TTL_MS).toBe(600_000);
  });
});
