import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { resetConfigCache } from "../src/core/config.ts";
import { resetDownloadManagerForTests } from "../src/engine/queue.ts";
import { resetLookupGatesForTests } from "../src/providers/lookup.ts";

const SHA = "a".repeat(64);

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

const hfSearchUrls: string[] = [];
let hfModelCalls = 0;
const msSearchBodies: Array<Record<string, any>> = [];
let msFilesCalls = 0;
let msDetailCalls = 0;

let hfServer: ReturnType<typeof Bun.serve>;
let msServer: ReturnType<typeof Bun.serve>;
let appServer: ReturnType<typeof Bun.serve>;
let hfBase = "";
let msBase = "";
let appBase = "";
let tempDir = "";

const originalEnv = {
  HYDRA_DATA_DIR: process.env.HYDRA_DATA_DIR,
  HYDRA_IN_DOCKER: process.env.HYDRA_IN_DOCKER,
  HYDRA_MOUNTS: process.env.HYDRA_MOUNTS,
  HYDRA_HF_BASE_URL: process.env.HYDRA_HF_BASE_URL,
  HYDRA_MODELSCOPE_BASE_URL: process.env.HYDRA_MODELSCOPE_BASE_URL,
  HYDRA_HF_LOOKUPS_PER_MIN: process.env.HYDRA_HF_LOOKUPS_PER_MIN,
  HYDRA_MODELSCOPE_LOOKUPS_PER_MIN: process.env.HYDRA_MODELSCOPE_LOOKUPS_PER_MIN,
};

function restoreEnv(): void {
  for (const key of Object.keys(originalEnv) as Array<keyof typeof originalEnv>) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

async function getJson(path: string): Promise<{ status: number; body: any; headers: Headers }> {
  const response = await fetch(`${appBase}${path}`);
  const text = await response.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body, headers: response.headers };
}

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "hydra-browser-test-"));

  hfServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;

      if (path === "/api/models") {
        hfSearchUrls.push(url.toString());
        const cursor = url.searchParams.get("cursor");
        const search = url.searchParams.get("search");
        if (search === "empty-page") return jsonResponse([]);
        if (cursor === "page2") {
          return jsonResponse([{ id: "org/page-two-gguf", downloads: 5, likes: 1, tags: ["gguf"] }]);
        }
        const next = new URL(url.toString());
        next.searchParams.set("cursor", "page2");
        const headers = { Link: `<${next.toString()}>; rel="next"` };
        return jsonResponse(
          [
            { id: "org/alpha-gguf", downloads: 120, likes: 8, tags: ["gguf"], pipeline_tag: "text-generation" },
            { id: "org/beta-gguf", downloads: 80, likes: 4, tags: ["gguf"] },
          ],
          200,
          headers,
        );
      }

      if (path.startsWith("/api/models/")) {
        hfModelCalls += 1;
        const repo = path.slice("/api/models/".length);
        return jsonResponse({
          id: repo,
          gated: false,
          cardData: { license: "apache-2.0" },
          siblings: [{ rfilename: "model-Q4_K_M.gguf", size: 100, lfs: { sha256: SHA, size: 100 } }],
        });
      }

      return jsonResponse({ error: "not found" }, 404);
    },
  });
  hfBase = `http://127.0.0.1:${hfServer.port}`;

  msServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;

      if (path === "/api/v1/dolphin/models") {
        let payload: Record<string, any> = {};
        try {
          payload = (await req.json()) as Record<string, any>;
        } catch {
          payload = {};
        }
        msSearchBodies.push(payload);
        if (payload.Name === "explode") return jsonResponse({ error: "boom" }, 500);
        const pageSize = Number(payload.PageSize) || 20;
        const pageNumber = Number(payload.PageNumber) || 1;
        const models = [];
        for (let index = 0; index < pageSize; index++) {
          const suffix = index % 2 === 0 ? "-gguf" : "";
          models.push({ Path: "org", Name: `p${pageNumber}-m${index}${suffix}`, Downloads: 10, Stars: 1, Tags: [suffix ? "gguf" : "pytorch"] });
        }
        return jsonResponse({
          Code: 200,
          Success: true,
          Data: { Model: { TotalCount: 45, Models: models } },
        });
      }

      if (path.startsWith("/api/v1/models/")) {
        const rest = path.slice("/api/v1/models/".length);
        if (rest.endsWith("/repo/files")) {
          msFilesCalls += 1;
          const repo = rest.slice(0, -"/repo/files".length);
          if (repo !== "org/demo") return jsonResponse({ Code: 404, Message: "not found" }, 404);
          return jsonResponse({
            Code: 200,
            Data: {
              Files: [{ Path: "demo-Q4_K_M.gguf", Size: 100, Sha256: SHA, Type: "blob" }],
            },
          });
        }
        msDetailCalls += 1;
        if (rest === "org/demo") return jsonResponse({ Code: 200, Data: { License: "apache-2.0", Gated: false } });
        return jsonResponse({ Code: 404 }, 404);
      }

      return jsonResponse({ error: "not found" }, 404);
    },
  });
  msBase = `http://127.0.0.1:${msServer.port}`;

  appServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: createApp(),
    maxRequestBodySize: 1024 * 1024,
  });
  appBase = `http://127.0.0.1:${appServer.port}`;
});

afterAll(() => {
  resetDownloadManagerForTests();
  resetConfigCache();
  resetLookupGatesForTests();
  appServer?.stop(true);
  hfServer?.stop(true);
  msServer?.stop(true);
  restoreEnv();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

beforeEach(() => {
  process.env.HYDRA_DATA_DIR = tempDir;
  process.env.HYDRA_IN_DOCKER = "0";
  process.env.HYDRA_HF_BASE_URL = hfBase;
  process.env.HYDRA_MODELSCOPE_BASE_URL = msBase;
  delete process.env.HYDRA_MOUNTS;
  delete process.env.HYDRA_HF_LOOKUPS_PER_MIN;
  delete process.env.HYDRA_MODELSCOPE_LOOKUPS_PER_MIN;
  resetConfigCache();
  resetLookupGatesForTests();
  hfSearchUrls.length = 0;
  msSearchBodies.length = 0;
  hfModelCalls = 0;
  msFilesCalls = 0;
  msDetailCalls = 0;
});

describe("Hugging Face model browser", () => {
  test("browses popular models without a query and pages with the next cursor", async () => {
    const browse = await getJson("/api/huggingface/search?q=&gguf=1&limit=2&sort=trending");
    expect(browse.status).toBe(200);
    expect(browse.body.models.map((model: any) => model.id)).toEqual(["org/alpha-gguf", "org/beta-gguf"]);
    expect(browse.body.nextCursor).toBe("page2");

    const firstUrl = new URL(hfSearchUrls[0]!);
    expect(firstUrl.searchParams.get("search")).toBeNull();
    expect(firstUrl.searchParams.get("filter")).toBe("gguf");
    expect(firstUrl.searchParams.get("limit")).toBe("2");
    expect(firstUrl.searchParams.get("sort")).toBe("trendingScore");
    expect(firstUrl.searchParams.get("direction")).toBe("-1");

    const next = await getJson("/api/huggingface/search?q=&gguf=1&limit=2&sort=trending&cursor=page2");
    expect(next.status).toBe(200);
    expect(next.body.models.map((model: any) => model.id)).toEqual(["org/page-two-gguf"]);
    expect(next.body.nextCursor).toBeNull();
    expect(new URL(hfSearchUrls[1]!).searchParams.get("cursor")).toBe("page2");

    const search = await getJson("/api/huggingface/search?q=qwen&gguf=0&limit=5");
    expect(search.status).toBe(200);
    const searchUrl = new URL(hfSearchUrls[2]!);
    expect(searchUrl.searchParams.get("search")).toBe("qwen");
    expect(searchUrl.searchParams.get("filter")).toBeNull();
    expect(searchUrl.searchParams.get("sort")).toBe("downloads");
  });

  test("filters, sorts and cursors are validated before any lookup", async () => {
    expect((await getJson("/api/huggingface/search?q=demo&sort=random")).status).toBe(400);
    expect((await getJson("/api/huggingface/search?q=demo&limit=0")).status).toBe(400);
    expect((await getJson("/api/huggingface/search?q=demo&limit=51")).status).toBe(400);
    expect((await getJson(`/api/huggingface/search?q=demo&cursor=${"x".repeat(2100)}`)).status).toBe(400);
    expect((await getJson("/api/huggingface/search?q=demo&cursor=bad%00cursor")).status).toBe(400);
    expect(hfSearchUrls).toHaveLength(0);

    const recent = await getJson("/api/huggingface/search?q=&sort=recent");
    expect(recent.status).toBe(200);
    expect(new URL(hfSearchUrls[0]!).searchParams.get("sort")).toBe("lastModified");
    const likes = await getJson("/api/huggingface/search?q=&sort=likes");
    expect(likes.status).toBe(200);
    expect(new URL(hfSearchUrls[1]!).searchParams.get("sort")).toBe("likes");
  });
});

describe("ModelScope model browser", () => {
  test("browses models by page, reports totals and filters GGUF after the lookup", async () => {
    const first = await getJson("/api/modelscope/search?q=&gguf=0&limit=20");
    expect(first.status).toBe(200);
    expect(first.body.models).toHaveLength(20);
    expect(first.body.page).toBe(1);
    expect(first.body.pageSize).toBe(20);
    expect(first.body.total).toBe(45);
    expect(first.body.hasMore).toBe(true);
    expect(msSearchBodies[0]).toMatchObject({ Name: "", PageNumber: 1, PageSize: 20, SortBy: "Default" });

    const third = await getJson("/api/modelscope/search?q=&gguf=0&limit=20&page=3");
    expect(third.status).toBe(200);
    expect(third.body.page).toBe(3);
    expect(third.body.hasMore).toBe(false);
    expect(msSearchBodies[1]).toMatchObject({ Name: "", PageNumber: 3 });

    const filtered = await getJson("/api/modelscope/search?q=&gguf=1&limit=10&page=2");
    expect(filtered.status).toBe(200);
    expect(filtered.body.models).toHaveLength(5);
    expect(filtered.body.models.every((model: any) => model.id.includes("gguf"))).toBe(true);
    expect(filtered.body.models[0].id).toBe("org/p2-m0-gguf");
    expect(msSearchBodies[2]).toMatchObject({ Name: "", PageNumber: 2, PageSize: 10 });

    const named = await getJson("/api/modelscope/search?q=alpha&gguf=0&page=2");
    expect(named.status).toBe(200);
    expect(msSearchBodies[3]).toMatchObject({ Name: "alpha", PageNumber: 2 });
  });

  test("page and limit are validated before any lookup", async () => {
    expect((await getJson("/api/modelscope/search?q=qwen&page=0")).status).toBe(400);
    expect((await getJson("/api/modelscope/search?q=qwen&page=1001")).status).toBe(400);
    expect((await getJson("/api/modelscope/search?q=qwen&page=1.5")).status).toBe(400);
    expect((await getJson("/api/modelscope/search?q=qwen&limit=0")).status).toBe(400);
    expect(msSearchBodies).toHaveLength(0);
    expect((await getJson("/api/modelscope/search?q=explode")).status).toBe(502);
  });
});

describe("Lookup cache and rate limit", () => {
  test("repeated model lookups are served from cache without new provider calls", async () => {
    const first = await getJson("/api/huggingface/model?repo=org/demo-gguf");
    const second = await getJson("/api/huggingface/model?repo=org/demo-gguf");
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(hfModelCalls).toBe(1);

    const msFirst = await getJson("/api/modelscope/model?repo=org/demo");
    const msSecond = await getJson("/api/modelscope/model?repo=org/demo");
    expect(msFirst.status).toBe(200);
    expect(msSecond.status).toBe(200);
    expect(msSecond.body).toEqual(msFirst.body);
    expect(msFilesCalls).toBe(1);
    expect(msDetailCalls).toBe(1);

    const search = await getJson("/api/huggingface/search?q=qwen&gguf=1");
    expect(search.status).toBe(200);
    const repeat = await getJson("/api/huggingface/search?q=qwen&gguf=1");
    expect(repeat.status).toBe(200);
    expect(hfSearchUrls).toHaveLength(1);

    const lookups = await getJson("/api/lookups");
    expect(lookups.status).toBe(200);
    expect(lookups.body.providers.huggingface.label).toBe("Hugging Face");
    expect(lookups.body.providers.huggingface.limitPerMinute).toBe(30);
    expect(lookups.body.providers.huggingface.burst).toBe(10);
    expect(lookups.body.providers.huggingface.upstreamLookups).toBe(2);
    expect(lookups.body.providers.huggingface.cachedLookups).toBe(2);
    expect(lookups.body.providers.huggingface.cacheEntries).toBe(2);
    expect(lookups.body.providers.modelscope.limitPerMinute).toBe(20);
    expect(lookups.body.providers.modelscope.burst).toBe(8);
    expect(lookups.body.providers.modelscope.upstreamLookups).toBe(1);
    expect(lookups.body.providers.modelscope.cachedLookups).toBe(1);
  });

  test("refresh=1 skips the model cache, still needs a slot and updates the cache", async () => {
    expect((await getJson("/api/huggingface/model?repo=org/demo-gguf")).status).toBe(200);
    expect((await getJson("/api/huggingface/model?repo=org/demo-gguf")).status).toBe(200);
    expect(hfModelCalls).toBe(1);
    expect((await getJson("/api/huggingface/model?repo=org/demo-gguf&refresh=1")).status).toBe(200);
    expect(hfModelCalls).toBe(2);
    expect((await getJson("/api/huggingface/model?repo=org/demo-gguf")).status).toBe(200);
    expect(hfModelCalls).toBe(2);
    const hfLookups = (await getJson("/api/lookups")).body.providers.huggingface;
    expect(hfLookups.upstreamLookups).toBe(2);
    expect(hfLookups.cachedLookups).toBe(2);

    expect((await getJson("/api/modelscope/model?repo=org/demo")).status).toBe(200);
    expect((await getJson("/api/modelscope/model?repo=org/demo&refresh=true")).status).toBe(200);
    expect(msFilesCalls).toBe(2);
    expect(msDetailCalls).toBe(2);
    expect((await getJson("/api/modelscope/model?repo=org/demo")).status).toBe(200);
    expect(msFilesCalls).toBe(2);

    // A refresh still needs a lookup slot: with one slot, it is refused with 429.
    process.env.HYDRA_HF_LOOKUPS_PER_MIN = "1";
    resetLookupGatesForTests();
    expect((await getJson("/api/huggingface/model?repo=org/demo-gguf")).status).toBe(200);
    const blocked = await getJson("/api/huggingface/model?repo=org/demo-gguf&refresh=1");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).not.toBeNull();
    expect(hfModelCalls).toBe(3);
    expect((await getJson("/api/huggingface/model?repo=org/demo-gguf")).status).toBe(200);
    expect(hfModelCalls).toBe(3);
  });

  test("adding a token misses the model cache", async () => {
    expect((await getJson("/api/huggingface/model?repo=org/demo-gguf")).status).toBe(200);
    expect(hfModelCalls).toBe(1);
    const saved = await fetch(`${appBase}/api/providers/huggingface/token`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "hf_cache_test_token_1234" }),
    });
    expect(saved.status).toBe(200);
    expect((await getJson("/api/huggingface/model?repo=org/demo-gguf")).status).toBe(200);
    expect(hfModelCalls).toBe(2);
    expect((await getJson("/api/huggingface/model?repo=org/demo-gguf")).status).toBe(200);
    expect(hfModelCalls).toBe(2);
    await fetch(`${appBase}/api/providers/huggingface/token`, { method: "DELETE" });
  });

  test("returns 429 with Retry-After after the burst, but cached answers still work", async () => {
    process.env.HYDRA_HF_LOOKUPS_PER_MIN = "2";
    resetLookupGatesForTests();

    expect((await getJson("/api/huggingface/search?q=one")).status).toBe(200);
    expect((await getJson("/api/huggingface/search?q=two")).status).toBe(200);
    const blocked = await getJson("/api/huggingface/search?q=three");
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toContain("Lookup limit for Hugging Face");
    expect(blocked.body.error).toContain("Try again in");
    expect(blocked.body.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(blocked.headers.get("retry-after")).toBe(String(blocked.body.retryAfterSeconds));
    expect(hfSearchUrls).toHaveLength(2);

    // Cached answers do not need a lookup slot.
    const cached = await getJson("/api/huggingface/search?q=one");
    expect(cached.status).toBe(200);
    expect(cached.body.models).toHaveLength(2);
    expect(hfSearchUrls).toHaveLength(2);

    const lookups = await getJson("/api/lookups");
    expect(lookups.body.providers.huggingface.limitPerMinute).toBe(2);
    expect(lookups.body.providers.huggingface.burst).toBe(2);
    expect(lookups.body.providers.huggingface.upstreamLookups).toBe(2);
    expect(lookups.body.providers.huggingface.cachedLookups).toBe(1);

    // The model route is limited by the same gate.
    const model = await getJson("/api/huggingface/model?repo=org/demo-gguf");
    expect(model.status).toBe(429);
    expect(model.headers.get("retry-after")).not.toBeNull();
    expect(hfModelCalls).toBe(0);
  });

  test("ModelScope lookups share their own rate limit", async () => {
    process.env.HYDRA_MODELSCOPE_LOOKUPS_PER_MIN = "1";
    resetLookupGatesForTests();

    expect((await getJson("/api/modelscope/search?q=&gguf=0&limit=20&page=1")).status).toBe(200);
    const blocked = await getJson("/api/modelscope/search?q=&gguf=0&limit=20&page=2");
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toContain("Lookup limit for ModelScope");
    expect(blocked.body.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(blocked.headers.get("retry-after")).toBe(String(blocked.body.retryAfterSeconds));
    expect(msSearchBodies).toHaveLength(1);

    const cached = await getJson("/api/modelscope/search?q=&gguf=0&limit=20&page=1");
    expect(cached.status).toBe(200);
    expect(cached.body.page).toBe(1);
    expect(msSearchBodies).toHaveLength(1);

    const lookups = await getJson("/api/lookups");
    expect(lookups.body.providers.modelscope.limitPerMinute).toBe(1);
    expect(lookups.body.providers.modelscope.burst).toBe(1);
    expect(lookups.body.providers.modelscope.upstreamLookups).toBe(1);
    expect(lookups.body.providers.modelscope.cachedLookups).toBe(1);
  });
});
