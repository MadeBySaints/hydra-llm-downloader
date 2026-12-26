import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getConfig, removeProviderOption, resetConfigCache, setProviderOption } from "../src/core/config.ts";
import {
  HuggingFaceError,
  buildResolveUrl,
  compareHfFiles,
  getHfToken,
  getModelInfo,
  maskToken,
  mergeTreeIntoInfo,
  modelDirectory,
  parseModelInfo,
  parseQuant,
  parseSearchResults,
  sanitizeRepoFilePath,
  searchModels,
  targetPathForFile,
  validateRepo,
  validateRevision,
  type HfFile,
} from "../src/providers/huggingface.ts";

const SHA = "a".repeat(64);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("validation helpers", () => {
  test("validateRepo accepts org/name and name, rejects junk", () => {
    expect(validateRepo("org/name")).toBe("org/name");
    expect(validateRepo("  Qwen/Qwen3-8B-GGUF ")).toBe("Qwen/Qwen3-8B-GGUF");
    expect(validateRepo("gpt2")).toBe("gpt2");
    expect(() => validateRepo("")).toThrow(HuggingFaceError);
    expect(() => validateRepo("org/name/extra")).toThrow(HuggingFaceError);
    expect(() => validateRepo("../etc")).toThrow(HuggingFaceError);
    expect(() => validateRepo("org/name?x=1")).toThrow(HuggingFaceError);
    expect(() => validateRepo("org//name")).toThrow(HuggingFaceError);
    expect(() => validateRepo(42)).toThrow(HuggingFaceError);
  });

  test("validateRevision defaults to main and blocks traversal", () => {
    expect(validateRevision(undefined)).toBe("main");
    expect(validateRevision("")).toBe("main");
    expect(validateRevision("main")).toBe("main");
    expect(validateRevision("refs/pr/1")).toBe("refs/pr/1");
    expect(() => validateRevision("../main")).toThrow(HuggingFaceError);
    expect(() => validateRevision("a//b")).toThrow(HuggingFaceError);
    expect(() => validateRevision("a/../b")).toThrow(HuggingFaceError);
    expect(() => validateRevision("bad revision")).toThrow(HuggingFaceError);
    expect(() => validateRevision("bad?rev")).toThrow(HuggingFaceError);
  });

  test("sanitizeRepoFilePath rejects traversal and Windows-invalid names", () => {
    expect(sanitizeRepoFilePath("model-Q4_K_M.gguf")).toBe("model-Q4_K_M.gguf");
    expect(sanitizeRepoFilePath("sub/dir/model.gguf")).toBe("sub/dir/model.gguf");
    expect(sanitizeRepoFilePath("file with spaces.gguf")).toBe("file with spaces.gguf");
    expect(() => sanitizeRepoFilePath("../secret.gguf")).toThrow(HuggingFaceError);
    expect(() => sanitizeRepoFilePath("/abs/model.gguf")).toThrow(HuggingFaceError);
    expect(() => sanitizeRepoFilePath("dir/")).toThrow(HuggingFaceError);
    expect(() => sanitizeRepoFilePath("dir//file.gguf")).toThrow(HuggingFaceError);
    expect(() => sanitizeRepoFilePath("dir\\file.gguf")).toThrow(HuggingFaceError);
    expect(() => sanitizeRepoFilePath("bad:name.gguf")).toThrow(HuggingFaceError);
    expect(() => sanitizeRepoFilePath("bad?.gguf")).toThrow(HuggingFaceError);
    expect(() => sanitizeRepoFilePath("a/./b.gguf")).toThrow(HuggingFaceError);
    expect(() => sanitizeRepoFilePath("")).toThrow(HuggingFaceError);
    expect(() => sanitizeRepoFilePath(null)).toThrow(HuggingFaceError);
  });

  test("target paths stay under the provider folder", () => {
    expect(modelDirectory("/data/huggingface", "org/name")).toBe("/data/huggingface/org/name");
    expect(modelDirectory("/data/huggingface/", "org/name")).toBe("/data/huggingface/org/name");
    expect(modelDirectory("C:/data/huggingface", "gpt2")).toBe("C:/data/huggingface/gpt2");
    expect(targetPathForFile("/data/huggingface", "org/name", "Q4/model.gguf")).toBe(
      "/data/huggingface/org/name/Q4/model.gguf",
    );
    expect(() => targetPathForFile("/data/huggingface", "org/name", "../escape.gguf")).toThrow(HuggingFaceError);
  });

  test("buildResolveUrl encodes every path segment", () => {
    expect(buildResolveUrl("org/name", "main", "Q4 K/model #1.gguf", "https://huggingface.co/")).toBe(
      "https://huggingface.co/org/name/resolve/main/Q4%20K/model%20%231.gguf",
    );
    expect(buildResolveUrl("org/name", "refs/pr/1", "a.gguf", "https://mock.test")).toBe(
      "https://mock.test/org/name/resolve/refs/pr/1/a.gguf",
    );
    expect(buildResolveUrl("org/name", undefined, "a.gguf", "https://mock.test")).toBe(
      "https://mock.test/org/name/resolve/main/a.gguf",
    );
  });
});

describe("GGUF quant parsing and file sorting", () => {
  test("parseQuant finds common quant labels", () => {
    const cases: Array<[string, string | null]> = [
      ["Qwen3-8B-Q4_K_M.gguf", "Q4_K_M"],
      ["Qwen3-8B-Q8_0.gguf", "Q8_0"],
      ["model-IQ4_XS.gguf", "IQ4_XS"],
      ["model-IQ2_XXS.gguf", "IQ2_XXS"],
      ["gemma-3-4b-it-Q6_K.gguf", "Q6_K"],
      ["DeepSeek-R1-Distill-Qwen-7B-Q4_K_M.gguf", "Q4_K_M"],
      ["tinyllama-1.1b-chat-v1.0.Q4_0.gguf", "Q4_0"],
      ["model-f16.gguf", "F16"],
      ["model-BF16.gguf", "BF16"],
      ["Unsloth-UD-Q4_K_XL.gguf", "UD-Q4_K_XL"],
      ["mmproj-model-f16.gguf", "F16"],
      ["model.gguf", null],
      ["README.md", null],
      ["config.json", null],
    ];
    for (const [name, expected] of cases) expect(parseQuant(name)).toBe(expected);
  });

  test("files sort: main GGUF by quant, then vision projectors, then other files", () => {
    const files: HfFile[] = [
      { path: "README.md", size: 10, sha256: null, isGguf: false, isMmproj: false, quant: null },
      { path: "model-Q8_0.gguf", size: 10, sha256: null, isGguf: true, isMmproj: false, quant: "Q8_0" },
      { path: "mmproj-f16.gguf", size: 10, sha256: null, isGguf: true, isMmproj: true, quant: "F16" },
      { path: "model-Q4_K_M.gguf", size: 10, sha256: null, isGguf: true, isMmproj: false, quant: "Q4_K_M" },
      { path: "config.json", size: 10, sha256: null, isGguf: false, isMmproj: false, quant: null },
    ];
    files.sort(compareHfFiles);
    expect(files.map((file) => file.path)).toEqual([
      "model-Q4_K_M.gguf",
      "model-Q8_0.gguf",
      "mmproj-f16.gguf",
      "config.json",
      "README.md",
    ]);
  });
});

describe("response parsing", () => {
  test("parseModelInfo reads siblings, LFS hashes, license and gated", () => {
    const info = parseModelInfo("org/demo", "main", {
      gated: "auto",
      cardData: { license: "apache-2.0" },
      siblings: [
        { rfilename: "README.md", size: 120 },
        { rfilename: "demo-Q4_K_M.gguf", size: 1000, lfs: { sha256: SHA, size: 1000, pointerSize: 130 } },
        { rfilename: "mmproj-demo-f16.gguf", size: 50, lfs: { oid: "sha256:" + SHA, size: 50 } },
        { rfilename: "../evil.gguf", size: 1 },
        { rfilename: "no-size.gguf" },
        { bad: true },
      ],
    });
    expect(info.repo).toBe("org/demo");
    expect(info.revision).toBe("main");
    expect(info.gated).toBe("auto");
    expect(info.license).toBe("apache-2.0");
    expect(info.files.map((file) => file.path)).toEqual([
      "demo-Q4_K_M.gguf",
      "no-size.gguf",
      "mmproj-demo-f16.gguf",
      "README.md",
    ]);
    const gguf = info.files.find((file) => file.path === "demo-Q4_K_M.gguf")!;
    expect(gguf).toMatchObject({ size: 1000, sha256: SHA, isGguf: true, isMmproj: false, quant: "Q4_K_M" });
    const mmproj = info.files.find((file) => file.path === "mmproj-demo-f16.gguf")!;
    expect(mmproj).toMatchObject({ isMmproj: true, quant: "F16", sha256: SHA });
    expect(info.hasGguf).toBe(true);
    expect(info.totalGgufBytes).toBe(1000); // vision projector is not counted
  });

  test("parseModelInfo adds features, context length, parameter size and page url", () => {
    const info = parseModelInfo("org/Qwen3-8B-VL-GGUF", "main", {
      tags: ["gguf", "vision", "tools"],
      pipeline_tag: "image-text-to-text",
      gguf: { context_length: 32768 },
      siblings: [
        { rfilename: "Qwen3-8B-VL-Q4_K_M.gguf", size: 1000 },
        { rfilename: "mmproj-f16.gguf", size: 50 },
      ],
    });
    expect(info.features).toEqual(["tools", "vision", "reasoning"]);
    expect(info.contextLength).toBe(32768);
    expect(info.paramsB).toBe(8);
    expect(info.estimatedSizeBytes).toBe(Math.round(8 * 0.65 * 1024 ** 3));
    expect(info.pageUrl).toBe("https://huggingface.co/org/Qwen3-8B-VL-GGUF");

    const fromConfig = parseModelInfo("org/demo", "main", {
      config: { text_config: { max_position_embeddings: 131072 } },
      siblings: [{ rfilename: "demo-Q4_K_M.gguf", size: 10 }],
    });
    expect(fromConfig.contextLength).toBe(131072);
    expect(fromConfig.features).toEqual([]);
  });

  test("license falls back to tags, gated normalizes", () => {
    const info = parseModelInfo("org/demo", "main", {
      gated: false,
      cardData: { license: ["mit", "other"] },
      tags: ["gguf"],
      siblings: [{ rfilename: "a.gguf", size: 5 }],
    });
    expect(info.license).toBe("mit");
    expect(info.gated).toBe(false);

    const fromTags = parseModelInfo("org/demo", "main", {
      gated: "manual",
      tags: ["license:llama3"],
      siblings: [{ rfilename: "a.gguf", size: 5 }],
    });
    expect(fromTags.license).toBe("llama3");
    expect(fromTags.gated).toBe("manual");
  });

  test("mergeTreeIntoInfo fills missing sizes and adds missing files", () => {
    const info = parseModelInfo("org/demo", "main", {
      siblings: [
        { rfilename: "a-Q4_K_M.gguf" },
        { rfilename: "a-Q8_0.gguf" },
      ],
    });
    expect(info.files.every((file) => file.size === 0)).toBe(true);
    mergeTreeIntoInfo(info, [
      { type: "file", path: "a-Q4_K_M.gguf", size: 500, lfs: { oid: SHA, size: 500 } },
      { type: "file", path: "a-Q8_0.gguf", size: 900, lfs: { oid: SHA, size: 900 } },
      { type: "file", path: "extra-IQ4_XS.gguf", size: 300 },
      { type: "directory", path: "sub", size: 0 },
      { type: "file", path: "../bad.gguf", size: 1 },
    ]);
    expect(info.files.map((file) => file.path)).toEqual(["extra-IQ4_XS.gguf", "a-Q4_K_M.gguf", "a-Q8_0.gguf"]);
    expect(info.files.find((file) => file.path === "a-Q4_K_M.gguf")).toMatchObject({ size: 500, sha256: SHA });
    expect(info.totalGgufBytes).toBe(1700);
  });

  test("parseSearchResults keeps valid models and normalizes fields", () => {
    const results = parseSearchResults([
      {
        id: "org/demo-gguf",
        downloads: 1200,
        likes: 42,
        gated: "auto",
        tags: ["gguf", "text-generation", 7],
        lastModified: "2026-01-02T00:00:00.000Z",
        pipeline_tag: "text-generation",
      },
      { id: "plain-model", downloads: 0, likes: 0 },
      { id: "../bad" },
      { nope: true },
    ]);
    expect(results).toHaveLength(2);
    expect(results[0]).toEqual({
      id: "org/demo-gguf",
      author: "org",
      downloads: 1200,
      likes: 42,
      gated: "auto",
      tags: ["gguf", "text-generation"],
      lastModified: "2026-01-02T00:00:00.000Z",
      pipelineTag: "text-generation",
      url: "https://huggingface.co/org/demo-gguf",
      features: [],
      paramsB: null,
      estimatedSizeBytes: null,
    });
    expect(results[1]).toMatchObject({ id: "plain-model", author: "", gated: false, tags: [] });
  });

  test("maskToken never shows the full token", () => {
    expect(maskToken(null)).toBeNull();
    expect(maskToken("")).toBeNull();
    expect(maskToken("short")).toBe("••••");
    expect(maskToken("hf_abcdefghijklmnop")).toBe("hf_…mnop");
    expect(maskToken("hf_abcdefghijklmnop")).not.toContain("abcdefgh");
  });
});

describe("network helpers with a stub fetch", () => {
  test("searchModels builds the URL, sends auth and parses results", async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> });
      return jsonResponse([{ id: "org/demo-gguf", downloads: 10, likes: 2, tags: ["gguf"] }]);
    }) as unknown as typeof fetch;

    const models = await searchModels("demo gguf", {
      ggufOnly: true,
      limit: 5,
      fetchImpl,
      token: "hf_secret",
      baseUrl: "https://mock.test",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(
      "https://mock.test/api/models?search=demo+gguf&limit=5&sort=downloads&direction=-1&filter=gguf",
    );
    expect(calls[0]!.headers.Authorization).toBe("Bearer hf_secret");
    expect(calls[0]!.headers["User-Agent"]).toContain("hydrallmstudio");
    expect(models[0]!.id).toBe("org/demo-gguf");
  });

  test("searchModels validates input before any request", async () => {
    let called = 0;
    const fetchImpl = (async () => {
      called++;
      return jsonResponse([]);
    }) as unknown as typeof fetch;
    await expect(searchModels("  ", { fetchImpl })).rejects.toBeInstanceOf(HuggingFaceError);
    await expect(searchModels("qwen", { fetchImpl, limit: 0 })).rejects.toBeInstanceOf(HuggingFaceError);
    await expect(searchModels("qwen", { fetchImpl, limit: 500 })).rejects.toBeInstanceOf(HuggingFaceError);
    expect(called).toBe(0);
  });

  test("getModelInfo falls back to the tree listing when sizes are missing", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/tree/")) {
        return jsonResponse([{ type: "file", path: "demo-Q4_K_M.gguf", size: 2048, lfs: { oid: SHA } }]);
      }
      return jsonResponse({
        gated: false,
        cardData: { license: "mit" },
        siblings: [{ rfilename: "demo-Q4_K_M.gguf" }],
      });
    }) as unknown as typeof fetch;

    const info = await getModelInfo("org/demo", "main", { fetchImpl, baseUrl: "https://mock.test", token: null });
    expect(calls[0]).toBe("https://mock.test/api/models/org/demo?blobs=true");
    expect(calls[1]).toBe("https://mock.test/api/models/org/demo/tree/main?recursive=true");
    expect(info.files[0]!.path).toBe("demo-Q4_K_M.gguf");
    expect(info.files[0]!.size).toBe(2048);
    expect(info.files[0]!.sha256).toBe(SHA);
    expect(info.license).toBe("mit");
  });

  test("upstream errors map to clear statuses and messages", async () => {
    const respond = (status: number) =>
      (async () => new Response("nope", { status })) as unknown as typeof fetch;

    for (const status of [401, 403]) {
      const error = await searchModels("qwen", { fetchImpl: respond(status) }).catch((caught) => caught);
      expect(error).toBeInstanceOf(HuggingFaceError);
      expect((error as HuggingFaceError).status).toBe(401);
      expect((error as Error).message.toLowerCase()).toContain("gated");
      expect((error as Error).message.toLowerCase()).toContain("token");
    }

    const notFound = await getModelInfo("org/missing", undefined, { fetchImpl: respond(404) }).catch((caught) => caught);
    expect((notFound as HuggingFaceError).status).toBe(404);

    const rateLimited = await searchModels("qwen", { fetchImpl: respond(429) }).catch((caught) => caught);
    expect((rateLimited as HuggingFaceError).status).toBe(429);

    const serverError = await searchModels("qwen", { fetchImpl: respond(500) }).catch((caught) => caught);
    expect((serverError as HuggingFaceError).status).toBe(502);

    const offline = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const network = await searchModels("qwen", { fetchImpl: offline }).catch((caught) => caught);
    expect(network).toBeInstanceOf(HuggingFaceError);
    expect((network as HuggingFaceError).status).toBe(503);
    expect((network as Error).message).toContain("Could not reach huggingface.co");
  });
});

describe("token storage helpers", () => {
  const originalDataDir = process.env.HYDRA_DATA_DIR;
  let tempDir = "";

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hydra-hf-token-test-"));
    process.env.HYDRA_DATA_DIR = tempDir;
    resetConfigCache();
  });

  afterEach(() => {
    resetConfigCache();
    if (originalDataDir === undefined) delete process.env.HYDRA_DATA_DIR;
    else process.env.HYDRA_DATA_DIR = originalDataDir;
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  });

  test("setProviderOption, removeProviderOption and getHfToken", () => {
    expect(getHfToken()).toBeNull();
    setProviderOption("huggingface", "token", "hf_abcdefghijklmnop");
    resetConfigCache();
    expect(getConfig().providerOptions).toEqual({ huggingface: { token: "hf_abcdefghijklmnop" } });
    expect(getHfToken()).toBe("hf_abcdefghijklmnop");

    // Other options on the same provider survive.
    setProviderOption("huggingface", "note", "keep me");
    removeProviderOption("huggingface", "token");
    expect(getConfig().providerOptions).toEqual({ huggingface: { note: "keep me" } });
    expect(getHfToken()).toBeNull();

    removeProviderOption("huggingface", "note");
    expect(getConfig().providerOptions).toEqual({});
    // Removing something absent is a no-op.
    expect(removeProviderOption("huggingface", "token").providerOptions).toEqual({});
  });
});
