import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { resetConfigCache } from "../src/core/config.ts";
import {
  OllamaLibraryError,
  clearOllamaLibraryCacheForTests,
  decodeHtmlEntities,
  getOllamaLibraryTags,
  parseOllamaSearchHtml,
  parseOllamaTagsHtml,
  parseSizeLabel,
  searchOllamaLibrary,
} from "../src/providers/ollama-library.ts";

const SEARCH_HTML = `
<html><body>
<div class="grid">
  <a href="/library/qwen3" class="group">
    <div>
      <h2 title="qwen3">qwen3</h2>
      <p>Qwen3 is the latest generation of the Qwen family &amp; runs well locally.</p>
      <span title="48,160,959 downloads"><span class="text-xs">48.2M</span></span>
      <span>58 tags</span>
      <span class="rounded-md bg-indigo-50 text-indigo-600">tools</span>
      <span class="rounded-md bg-indigo-50 text-indigo-600">thinking</span>
      <span class="rounded-md bg-[#ddf4ff] text-[#0969da]">0.6b</span>
      <span class="rounded-md bg-[#ddf4ff] text-[#0969da]">8b</span>
    </div>
  </a>
  <a href="/library/llama3.2" class="group">
    <div>
      <h2 title="llama3.2">llama3.2</h2>
      <p>Meta&#39;s Llama 3.2 small models for local use.</p>
      <span title="12,345 downloads"><span>12.3K</span></span>
      <span>3 tags</span>
      <span class="rounded-md bg-indigo-50 text-indigo-600">vision</span>
      <span class="rounded-md bg-[#ddf4ff] text-[#0969da]">1b</span>
      <span class="rounded-md bg-[#ddf4ff] text-[#0969da]">3b</span>
    </div>
  </a>
  <a href="/library/qwen3">duplicate card</a>
  <a href="/library/qwen3:8b">a tag link, not a model card</a>
  <a href="/blog/other">not a model</a>
</div>
</body></html>`;

const TAGS_HTML = `
<html><body>
<div>
  <a href="/library/qwen3:0.6b">
    <div>
      <span>qwen3:0.6b</span>
      <span>523MB • 40K context window • 2 weeks ago</span>
      <span class="font-mono text-xs">abc123def456</span>
    </div>
  </a>
  <a href="/library/qwen3:8b">
    <div>
      <span>qwen3:8b</span>
      <span>5.2GB • 131K context window • 1 week ago</span>
      <span class="font-mono text-xs">9876fedcba01</span>
    </div>
  </a>
  <a href="/library/qwen3">
    <div>
      <span>qwen3:latest</span>
      <span>5.2GB • 131K context window • 1 week ago</span>
    </div>
  </a>
  <a href="/library/other:7b">
    <span>7B • 8K context window</span>
  </a>
  <a href="/library/qwen3:8b">duplicate tag</a>
</div>
</body></html>`;

const originalEnv = {
  HYDRA_OLLAMA_LIBRARY_URL: process.env.HYDRA_OLLAMA_LIBRARY_URL,
  HYDRA_DATA_DIR: process.env.HYDRA_DATA_DIR,
};

let tempDir = "";
let mock: ReturnType<typeof Bun.serve>;
let appServer: ReturnType<typeof Bun.serve>;
let baseUrl = "";
const hits: string[] = [];

beforeAll(() => {
  mock = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      hits.push(`${url.pathname}${url.search}`);
      if (url.pathname === "/search" && url.searchParams.get("q") === "boom") {
        return new Response("server error", { status: 500 });
      }
      if (url.pathname === "/search" || url.pathname === "/library") {
        return new Response(SEARCH_HTML, { headers: { "Content-Type": "text/html" } });
      }
      if (url.pathname === "/library/qwen3/tags") {
        return new Response(TAGS_HTML, { headers: { "Content-Type": "text/html" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  tempDir = mkdtempSync(join(tmpdir(), "hydra-ollama-lib-"));
  process.env.HYDRA_OLLAMA_LIBRARY_URL = `http://127.0.0.1:${mock.port}`;
  process.env.HYDRA_DATA_DIR = tempDir;
  resetConfigCache();
  appServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: createApp(),
  });
  baseUrl = `http://127.0.0.1:${appServer.port}`;
});

beforeEach(() => {
  clearOllamaLibraryCacheForTests();
  hits.length = 0;
});

afterAll(() => {
  appServer.stop(true);
  mock.stop(true);
  resetConfigCache();
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("Ollama library HTML parsing", () => {
  test("decodes HTML entities and size labels", () => {
    expect(decodeHtmlEntities("Qwen &amp; &#76;lama &#x41; &lt;3 &quot;x&quot; &apos;y&apos;")).toBe(
      "Qwen & Llama A <3 \"x\" 'y'",
    );
    expect(parseSizeLabel("523MB")).toBe(523 * 1024 * 1024);
    expect(parseSizeLabel("5.2GB")).toBe(Math.round(5.2 * 1024 ** 3));
    expect(parseSizeLabel("1.5 GB")).toBe(Math.round(1.5 * 1024 ** 3));
    expect(parseSizeLabel("120B")).toBe(120);
    expect(parseSizeLabel("0MB")).toBeNull();
    expect(parseSizeLabel("lots")).toBeNull();
    expect(parseSizeLabel(null)).toBeNull();
  });

  test("parses model cards, de-duplicates and skips tag links", () => {
    const models = parseOllamaSearchHtml(SEARCH_HTML);
    expect(models.map((model) => model.name)).toEqual(["qwen3", "llama3.2"]);
    expect(models[0]).toEqual({
      name: "qwen3",
      description: "Qwen3 is the latest generation of the Qwen family & runs well locally.",
      pulls: 48160959,
      pullLabel: "48.2M",
      tagsCount: 58,
      capabilities: ["tools", "thinking"],
      sizes: ["0.6b", "8b"],
      pageUrl: "https://ollama.com/library/qwen3",
      features: ["tools", "reasoning"],
    });
    expect(models[1]!.description).toBe("Meta's Llama 3.2 small models for local use.");
    expect(models[1]!.pulls).toBe(12345);
    expect(models[1]!.tagsCount).toBe(3);
    expect(models[1]!.capabilities).toEqual(["vision"]);
    expect(parseOllamaSearchHtml("")).toEqual([]);
    expect(parseOllamaSearchHtml("<html><body>nothing</body></html>")).toEqual([]);
  });

  test("parses tag rows with sizes, context and digests", () => {
    const tags = parseOllamaTagsHtml(TAGS_HTML, "qwen3");
    expect(tags.map((tag) => tag.tag)).toEqual(["qwen3:0.6b", "qwen3:8b", "qwen3:latest"]);
    expect(tags[0]).toEqual({
      tag: "qwen3:0.6b",
      label: "0.6b",
      sizeLabel: "523MB",
      sizeBytes: 523 * 1024 * 1024,
      context: "40K tokens",
      digest: "abc123def456",
    });
    expect(tags[1]!.sizeLabel).toBe("5.2GB");
    expect(tags[1]!.context).toBe("131K tokens");
    expect(tags[1]!.digest).toBe("9876fedcba01");
    expect(tags[2]!.tag).toBe("qwen3:latest");
    expect(tags[2]!.sizeBytes).toBe(Math.round(5.2 * 1024 ** 3));
    expect(tags[2]!.digest).toBeNull();
    expect(parseOllamaTagsHtml(TAGS_HTML, "../bad")).toEqual([]);
    expect(parseOllamaTagsHtml("", "qwen3")).toEqual([]);
  });

  test("parses live-style cards with plain Pulls/Tags counts and fills latest tag details", () => {
    const liveSearchHtml = `
      <ul role="list">
        <li>
          <a href="/library/llama3.1" class="group w-full space-y-5">
            <div title="llama3.1" class="flex flex-col">
              <h2><div><span>llama3.1</span></div></h2>
              <p class="max-w-lg">Llama 3.1 is a new state-of-the-art model.</p>
            </div>
            <div>
              <span class="rounded-md bg-indigo-50 px-2 text-indigo-600">tools</span>
              <span class="rounded-md bg-[#ddf4ff] text-[#0969da]">8b</span>
            </div>
            <div>
              <span class="flex items-center"><svg><path d="M3 16"></path></svg><span>122M</span><span class="hidden sm:flex">&nbsp;Pulls</span></span>
              <span class="flex items-center"><svg></svg><span>93</span><span class="hidden sm:flex">&nbsp;Tags</span></span>
            </div>
          </a>
        </li>
      </ul>`;
    const liveTagsHtml = `
      <a href="/library/llama3.1">llama3.1</a>
      <a href="/library/llama3.1:latest" class="md:hidden flex flex-col">
        <div><span>llama3.1:latest</span></div>
        <div><span><span class="font-mono">46e0c10c039e</span> • 4.9GB • 128K context window • <span>Text input</span></span></div>
      </a>
      <a href="/library/llama3.1:8b" class="md:hidden flex flex-col">
        <div><span>llama3.1:8b</span></div>
        <div><span><span class="font-mono">46e0c10c039e</span> • 4.9GB • 128K context window</span></div>
      </a>`;

    const models = parseOllamaSearchHtml(liveSearchHtml);
    expect(models).toHaveLength(1);
    expect(models[0]).toEqual({
      name: "llama3.1",
      description: "Llama 3.1 is a new state-of-the-art model.",
      pulls: 122_000_000,
      pullLabel: "122M",
      tagsCount: 93,
      capabilities: ["tools"],
      sizes: ["8b"],
      pageUrl: "https://ollama.com/library/llama3.1",
      features: ["tools"],
    });

    const tags = parseOllamaTagsHtml(liveTagsHtml, "llama3.1");
    expect(tags.map((tag) => tag.tag)).toEqual(["llama3.1:latest", "llama3.1:8b"]);
    expect(tags[0]).toEqual({
      tag: "llama3.1:latest",
      label: "latest",
      sizeLabel: "4.9GB",
      sizeBytes: Math.round(4.9 * 1024 ** 3),
      context: "128K tokens",
      digest: "46e0c10c039e",
    });
  });
});

describe("Ollama library fetcher and routes", () => {
  test("search fetches the right URL, caches results and reports errors", async () => {
    const newest = await searchOllamaLibrary("", { sort: "newest" });
    expect(newest.map((model) => model.name)).toEqual(["qwen3", "llama3.2"]);
    expect(hits).toEqual(["/library?o=newest"]);

    // Second call is served from the cache.
    await searchOllamaLibrary("", { sort: "newest" });
    expect(hits).toEqual(["/library?o=newest"]);

    await searchOllamaLibrary("  qwen  ", { sort: "popular" });
    expect(hits[hits.length - 1]).toBe("/search?q=qwen&o=popular");

    let failed: unknown = null;
    try {
      await searchOllamaLibrary("boom");
    } catch (error) {
      failed = error;
    }
    expect(failed).toBeInstanceOf(OllamaLibraryError);
    expect((failed as OllamaLibraryError).status).toBe(502);

    let missing: unknown = null;
    try {
      await getOllamaLibraryTags("missing-model");
    } catch (error) {
      missing = error;
    }
    expect(missing).toBeInstanceOf(OllamaLibraryError);
    expect((missing as OllamaLibraryError).status).toBe(404);

    let invalid: unknown = null;
    try {
      await getOllamaLibraryTags("../evil");
    } catch (error) {
      invalid = error;
    }
    expect(invalid).toBeInstanceOf(OllamaLibraryError);
    expect((invalid as OllamaLibraryError).status).toBe(400);
  });

  test("tags fetcher parses the tags page", async () => {
    const tags = await getOllamaLibraryTags("qwen3");
    expect(tags).toHaveLength(3);
    expect(hits[hits.length - 1]).toBe("/library/qwen3/tags");
  });

  test("routes list models, tags and validate query input", async () => {
    const search = await fetch(`${baseUrl}/api/ollama/library?sort=newest`);
    expect(search.status).toBe(200);
    const searchBody = (await search.json()) as any;
    expect(searchBody.sort).toBe("newest");
    expect(searchBody.models.map((model: any) => model.name)).toEqual(["qwen3", "llama3.2"]);

    const badSort = await fetch(`${baseUrl}/api/ollama/library?sort=weird`);
    expect(badSort.status).toBe(400);
    const longQuery = await fetch(`${baseUrl}/api/ollama/library?q=${"x".repeat(101)}`);
    expect(longQuery.status).toBe(400);

    const tags = await fetch(`${baseUrl}/api/ollama/library/qwen3`);
    expect(tags.status).toBe(200);
    const tagsBody = (await tags.json()) as any;
    expect(tagsBody.model).toBe("qwen3");
    expect(tagsBody.tags).toHaveLength(3);

    const missing = await fetch(`${baseUrl}/api/ollama/library/missing-model`);
    expect(missing.status).toBe(404);
  });
});
