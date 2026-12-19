import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { resetConfigCache } from "../src/core/config.ts";
import { partPathFor } from "../src/engine/file.ts";
import { resetDownloadManagerForTests } from "../src/engine/queue.ts";
import { resetLookupGatesForTests } from "../src/providers/lookup.ts";
import {
  ModelScopeError,
  buildModelScopeResolveUrl,
  getModelScopeModelInfo,
  getModelScopeToken,
  maskModelScopeToken,
  parseModelScopeDetails,
  parseModelScopeFiles,
  parseModelScopeSearchResults,
  sanitizeModelScopeFilePath,
  searchModelScopeModels,
  validateModelScopeRepo,
  validateModelScopeRevision,
} from "../src/providers/modelscope.ts";

const TOKEN = "ms_test_secret_token_9876";

function payloadFor(size: number, seed: number): Buffer {
  const body = Buffer.alloc(size);
  for (let index = 0; index < size; index++) body[index] = (index * 13 + seed * 7) % 256;
  return body;
}

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const demoPayload = payloadFor(40 * 1024, 1);
const mmprojPayload = payloadFor(1024, 2);
const privatePayload = payloadFor(6 * 1024, 3);
const resumePayload = payloadFor(32 * 1024, 4);

const resolveLog: Array<{ path: string; range: string | null; auth: string | null }> = [];
const searchLog: Array<{ method: string; userAgent: string | null; name: unknown; pageSize: unknown }> = [];

let msServer: ReturnType<typeof Bun.serve>;
let msBase = "";
let appServer: ReturnType<typeof Bun.serve>;
let appBase = "";
let tempDir = "";
let posixDir = "";

const originalEnv = {
  HYDRA_DATA_DIR: process.env.HYDRA_DATA_DIR,
  HYDRA_IN_DOCKER: process.env.HYDRA_IN_DOCKER,
  HYDRA_MODELSCOPE_BASE_URL: process.env.HYDRA_MODELSCOPE_BASE_URL,
  HYDRA_MOUNTS: process.env.HYDRA_MOUNTS,
};

function restoreEnv(): void {
  for (const key of Object.keys(originalEnv) as Array<keyof typeof originalEnv>) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

async function getJson(path: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`${appBase}${path}`);
  return { status: response.status, body: await response.json() };
}

async function sendJson(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const response = await fetch(`${appBase}${path}`, {
    method,
    ...(body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() };
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 6000, label = "condition"): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await Bun.sleep(10);
  }
  throw new Error(`waitFor timed out: ${label}`);
}

const filesFor: Record<string, unknown[]> = {
  "org/demo": [
    { Path: "README.md", Size: 10, Type: "blob" },
    { Path: "demo-Q4_K_M.gguf", Size: demoPayload.length, Sha256: sha256(demoPayload), Type: "blob", IsLFS: true },
    { Path: "mmproj-f16.gguf", Size: mmprojPayload.length, Sha256: sha256(mmprojPayload), Type: "blob", IsLFS: true },
    { Path: "subdir", Size: 0, Type: "tree" },
    { Path: "../escape.gguf", Size: 5, Type: "blob" },
    { Path: "demo-Q4_K_M.gguf", Size: demoPayload.length, Sha256: sha256(demoPayload), Type: "blob" },
  ],
  "org/private": [
    { Path: "private-Q4_K_M.gguf", Size: privatePayload.length, Sha256: sha256(privatePayload), Type: "blob" },
  ],
  "org/resume": [
    { Path: "resume-Q4_K_M.gguf", Size: resumePayload.length, Sha256: sha256(resumePayload), Type: "blob" },
  ],
};

const resolveFiles: Record<string, Buffer> = {
  "/org/demo/resolve/master/demo-Q4_K_M.gguf": demoPayload,
  "/org/demo/resolve/master/mmproj-f16.gguf": mmprojPayload,
  "/org/private/resolve/master/private-Q4_K_M.gguf": privatePayload,
  "/org/resume/resolve/master/resume-Q4_K_M.gguf": resumePayload,
};

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "hydra-modelscope-test-"));
  posixDir = tempDir.replace(/\\/g, "/");

  msServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;

      if (path === "/api/v1/dolphin/models") {
        let payload: any = {};
        try {
          payload = await req.json();
        } catch {
          payload = {};
        }
        searchLog.push({
          method: req.method,
          userAgent: req.headers.get("user-agent"),
          name: payload.Name,
          pageSize: payload.PageSize,
        });
        if (payload.Name === "explode") return jsonResponse({ error: "boom" }, 500);
        return jsonResponse({
          Code: 200,
          Success: true,
          Data: {
            Model: {
              TotalCount: 4,
              Models: [
                {
                  Path: "Qwen",
                  Name: "Qwen3-8B-GGUF",
                  Downloads: 1200,
                  Stars: 42,
                  Tags: ["gguf", "text-generation"],
                  Tasks: [{ Name: "text-generation" }],
                  LastUpdatedTime: 1767323045,
                },
                { Path: "org", Name: "plain-model", Downloads: 10, Stars: 1, Tags: ["pytorch"], Tasks: [] },
                { Path: "org", Name: "another-gguf", Downloads: 5, Stars: 0, Tags: ["GGUF"], Tasks: [] },
                { Path: "Qwen", Name: "Qwen3-8B-GGUF", Downloads: 99 },
                { Path: "not a repo", Name: "bad" },
                null,
              ],
            },
          },
        });
      }

      if (path.startsWith("/api/v1/models/")) {
        const rest = path.slice("/api/v1/models/".length);
        if (rest.endsWith("/repo/files")) {
          const repo = rest.slice(0, -"/repo/files".length);
          if (repo === "org/private" && req.headers.get("authorization") !== `Bearer ${TOKEN}`) {
            return jsonResponse({ Code: 401, Message: "login required" }, 401);
          }
          const files = filesFor[repo];
          if (!files) return jsonResponse({ Code: 404, Message: "not found" }, 404);
          return jsonResponse({ Code: 200, Data: { Files: files } });
        }
        const repo = rest;
        if (repo === "org/demo") {
          return jsonResponse({ Code: 200, Data: { License: "apache-2.0", Gated: false, Tags: ["gguf"] } });
        }
        if (repo === "org/private") return jsonResponse({ Code: 200, Data: { License: ["mit"], Gated: true } });
        return jsonResponse({ Code: 404 }, 404);
      }

      if (resolveFiles[path]) {
        const body = resolveFiles[path]!;
        const auth = req.headers.get("authorization");
        resolveLog.push({ path, range: req.headers.get("range"), auth });
        if (path.startsWith("/org/private/") && auth !== `Bearer ${TOKEN}`) {
          return new Response("denied", { status: 401 });
        }
        const range = req.headers.get("range");
        const match = range ? /^bytes=(\d+)-$/.exec(range) : null;
        if (match) {
          const offset = Number(match[1]);
          if (offset >= body.length) {
            return new Response(null, { status: 416, headers: { "content-range": `bytes */${body.length}` } });
          }
          const slice = body.subarray(offset);
          // ModelScope answers Range requests with HTTP 200 and Content-Range, sending only the rest.
          return new Response(new Uint8Array(slice), {
            status: 200,
            headers: {
              "content-length": String(slice.length),
              "content-range": `bytes ${offset}-${body.length - 1}/${body.length}`,
            },
          });
        }
        return new Response(new Uint8Array(body), { status: 200, headers: { "content-length": String(body.length) } });
      }

      return jsonResponse({ error: "not found" }, 404);
    },
  });
  msBase = `http://127.0.0.1:${msServer.port}`;

  appServer = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: createApp() });
  appBase = `http://127.0.0.1:${appServer.port}`;
});

afterAll(() => {
  appServer.stop(true);
  msServer.stop(true);
  restoreEnv();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

beforeEach(() => {
  process.env.HYDRA_DATA_DIR = tempDir;
  process.env.HYDRA_IN_DOCKER = "0";
  process.env.HYDRA_MODELSCOPE_BASE_URL = msBase;
  delete process.env.HYDRA_MOUNTS;
  resetConfigCache();
  resetDownloadManagerForTests();
  resetLookupGatesForTests();
  resolveLog.length = 0;
  searchLog.length = 0;
});

describe("ModelScope helpers", () => {
  test("validateModelScopeRepo requires owner/name", () => {
    expect(validateModelScopeRepo("Qwen/Qwen3-8B-GGUF")).toBe("Qwen/Qwen3-8B-GGUF");
    expect(validateModelScopeRepo("  org/name  ")).toBe("org/name");
    expect(() => validateModelScopeRepo("")).toThrow(ModelScopeError);
    expect(() => validateModelScopeRepo("single")).toThrow(ModelScopeError);
    expect(() => validateModelScopeRepo("a/b/c")).toThrow(ModelScopeError);
    expect(() => validateModelScopeRepo("../x")).toThrow(ModelScopeError);
    expect(() => validateModelScopeRepo("org/na me")).toThrow(ModelScopeError);
    expect(() => validateModelScopeRepo(42)).toThrow(ModelScopeError);
  });

  test("validateModelScopeRevision defaults to master and blocks traversal", () => {
    expect(validateModelScopeRevision(undefined)).toBe("master");
    expect(validateModelScopeRevision("")).toBe("master");
    expect(validateModelScopeRevision("v1.0")).toBe("v1.0");
    expect(() => validateModelScopeRevision("../main")).toThrow(ModelScopeError);
    expect(() => validateModelScopeRevision("bad revision")).toThrow(ModelScopeError);
  });

  test("sanitizeModelScopeFilePath rejects traversal", () => {
    expect(sanitizeModelScopeFilePath("dir/model-Q4_K_M.gguf")).toBe("dir/model-Q4_K_M.gguf");
    expect(() => sanitizeModelScopeFilePath("../x.gguf")).toThrow(ModelScopeError);
    expect(() => sanitizeModelScopeFilePath("/abs.gguf")).toThrow(ModelScopeError);
  });

  test("buildModelScopeResolveUrl encodes repo, revision and file", () => {
    expect(buildModelScopeResolveUrl("org/demo", "master", "dir/model-Q4_K_M.gguf", "https://modelscope.cn/")).toBe(
      "https://modelscope.cn/org/demo/resolve/master/dir/model-Q4_K_M.gguf",
    );
    expect(buildModelScopeResolveUrl("org/demo", undefined, "model 1.gguf", "https://example.test")).toBe(
      "https://example.test/org/demo/resolve/master/model%201.gguf",
    );
  });

  test("maskModelScopeToken hides the middle", () => {
    expect(maskModelScopeToken(TOKEN)).toBe("ms_…9876");
    expect(maskModelScopeToken(null)).toBeNull();
    expect(maskModelScopeToken("short")).toBe("••••");
  });

  test("parseModelScopeSearchResults filters, dedupes and limits", () => {
    const raw = {
      Code: 200,
      Data: {
        Model: {
          TotalCount: 2,
          Models: [
            {
              Path: "Qwen",
              Name: "Qwen3-8B-GGUF",
              Downloads: 100,
              Stars: 5,
              Tags: ["gguf"],
              Tasks: [{ Name: "text-generation" }],
              LastUpdatedTime: 1767323045,
            },
            { Path: "org", Name: "plain", Downloads: 10, Tags: ["pytorch"] },
            { Path: "Qwen", Name: "Qwen3-8B-GGUF", Downloads: 1 },
            { Path: "bad id", Name: "bad" },
          ],
        },
      },
    };
    const gguf = parseModelScopeSearchResults(raw, { ggufOnly: true, limit: 10 });
    expect(gguf.map((model) => model.id)).toEqual(["Qwen/Qwen3-8B-GGUF"]);
    expect(gguf[0]).toEqual({
      id: "Qwen/Qwen3-8B-GGUF",
      author: "Qwen",
      downloads: 100,
      likes: 5,
      gated: false,
      tags: ["gguf"],
      lastModified: new Date(1767323045 * 1000).toISOString(),
      pipelineTag: "text-generation",
      url: "https://modelscope.cn/models/Qwen/Qwen3-8B-GGUF",
      features: ["reasoning"],
      paramsB: 8,
      estimatedSizeBytes: Math.round(8 * 0.65 * 1024 ** 3),
    });
    const all = parseModelScopeSearchResults(raw, { ggufOnly: false, limit: 10 });
    expect(all.map((model) => model.id)).toEqual(["Qwen/Qwen3-8B-GGUF", "org/plain"]);
    expect(parseModelScopeSearchResults(raw, { ggufOnly: false, limit: 1 })).toHaveLength(1);
    expect(() => parseModelScopeSearchResults({ success: false })).toThrow(ModelScopeError);
  });

  test("parseModelScopeDetails reads license and gated", () => {
    expect(parseModelScopeDetails({ Data: { License: "apache-2.0", Gated: false } })).toEqual({ license: "apache-2.0", gated: false });
    expect(parseModelScopeDetails({ Data: { License: [{ Name: "mit" }], Gated: "manual" } })).toEqual({ license: "mit", gated: "manual" });
    expect(parseModelScopeDetails({ Data: { License: { name: "cc-by-4.0" } } }).license).toBe("cc-by-4.0");
    expect(parseModelScopeDetails({})).toEqual({ license: null, gated: false });
  });

  test("parseModelScopeFiles sorts, parses quant and skips junk", () => {
    const info = parseModelScopeFiles("org/demo", "master", {
      Code: 200,
      Data: {
        Files: filesFor["org/demo"],
        License: "apache-2.0",
      },
    });
    // Main GGUF first, then mmproj, then other files.
    expect(info.files.map((file) => file.path)).toEqual(["demo-Q4_K_M.gguf", "mmproj-f16.gguf", "README.md"]);
    const main = info.files[0]!;
    expect(main.quant).toBe("Q4_K_M");
    expect(main.isGguf).toBe(true);
    expect(main.sha256).toBe(sha256(demoPayload));
    expect(info.files[1]!.isMmproj).toBe(true);
    expect(info.files[2]!.isGguf).toBe(false);
    expect(info.totalGgufBytes).toBe(demoPayload.length);
    expect(info.hasGguf).toBe(true);
    expect(info.license).toBe("apache-2.0");
    expect(info.pageUrl).toBe("https://modelscope.cn/models/org/demo");
    expect(info.features).toEqual(["vision"]);
    expect(info.contextLength).toBeNull();
    expect(info.paramsB).toBeNull();
    expect(() => parseModelScopeFiles("org/demo", "master", { Code: 500 })).toThrow(ModelScopeError);
  });
});

describe("ModelScope provider against a mock server", () => {
  test("search sends the query to the site search endpoint and filters GGUF", async () => {
    const results = await searchModelScopeModels("qwen gguf", { ggufOnly: true, limit: 10 });
    expect(results.map((model) => model.id)).toEqual(["Qwen/Qwen3-8B-GGUF", "org/another-gguf"]);
    expect(searchLog[0]!.method).toBe("PUT");
    expect(searchLog[0]!.userAgent).toContain("Mozilla/5.0");
    expect(searchLog[0]!.name).toBe("qwen gguf");
    expect(searchLog[0]!.pageSize).toBe(10);

    const all = await searchModelScopeModels("qwen", { ggufOnly: false, limit: 10 });
    expect(all.map((model) => model.id)).toEqual(["Qwen/Qwen3-8B-GGUF", "org/plain-model", "org/another-gguf"]);
    expect(searchLog[1]!.name).toBe("qwen");

    await expect(searchModelScopeModels("")).rejects.toMatchObject({ status: 400 });
    await expect(searchModelScopeModels("explode")).rejects.toMatchObject({ status: 502 });
  });

  test("getModelScopeModelInfo merges files and details, maps 404 and 401", async () => {
    const info = await getModelScopeModelInfo("org/demo");
    expect(info.repo).toBe("org/demo");
    expect(info.revision).toBe("master");
    expect(info.license).toBe("apache-2.0");
    expect(info.hasGguf).toBe(true);
    expect(info.files.length).toBe(3);
    await expect(getModelScopeModelInfo("org/missing")).rejects.toMatchObject({ status: 404 });
    await expect(getModelScopeModelInfo("org/private")).rejects.toMatchObject({ status: 401 });
    await expect(getModelScopeModelInfo("bad")).rejects.toMatchObject({ status: 400 });
  });

  test("token helpers read providerOptions", () => {
    expect(getModelScopeToken()).toBeNull();
  });
});

describe("ModelScope API routes and downloads", () => {
  test("search and model routes", async () => {
    const search = await getJson("/api/modelscope/search?q=qwen&gguf=1&limit=5");
    expect(search.status).toBe(200);
    expect(search.body.models.map((model: any) => model.id)).toEqual(["Qwen/Qwen3-8B-GGUF", "org/another-gguf"]);

    const browse = await getJson("/api/modelscope/search?q=&gguf=1");
    expect(browse.status).toBe(200);
    expect(browse.body.models.map((model: any) => model.id)).toEqual(["Qwen/Qwen3-8B-GGUF", "org/another-gguf"]);
    expect(browse.body.page).toBe(1);
    expect(browse.body.pageSize).toBe(20);
    expect(browse.body.total).toBe(4);
    expect(browse.body.hasMore).toBe(false);
    expect((await getJson("/api/modelscope/search?q=qwen&limit=0")).status).toBe(400);
    expect((await getJson("/api/modelscope/model?repo=org/demo&revision=bad%20rev")).status).toBe(400);
    expect((await getJson("/api/modelscope/search?q=qwen&page=0")).status).toBe(400);
    expect((await getJson("/api/modelscope/search?q=explode")).status).toBe(502);

    const model = await getJson("/api/modelscope/model?repo=org/demo");
    expect(model.status).toBe(200);
    expect(model.body.repo).toBe("org/demo");
    expect(model.body.license).toBe("apache-2.0");
    expect(model.body.targetFolder).toBe(`${posixDir}/modelscope/org/demo`);
    expect(model.body.targetFolderPersistent).toBe(true);
    expect(model.body.files.some((file: any) => file.isGguf)).toBe(true);
    expect((await getJson("/api/modelscope/model?repo=org/private")).status).toBe(401);
    expect((await getJson("/api/modelscope/model?repo=bad")).status).toBe(400);
  });

  test("token routes store, mask and redact the token", async () => {
    expect((await getJson("/api/providers/modelscope/token")).body).toEqual({ configured: false, masked: null });
    const saved = await sendJson("PUT", "/api/providers/modelscope/token", { token: TOKEN });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ configured: true, masked: "ms_…9876" });
    expect(JSON.stringify(saved.body)).not.toContain(TOKEN);

    const config = await getJson("/api/config");
    expect(JSON.stringify(config.body)).not.toContain(TOKEN);
    expect(config.body.providerOptions.modelscope.token).toBe("set");

    expect((await sendJson("PUT", "/api/providers/modelscope/token", { token: "" })).status).toBe(400);
    expect((await sendJson("PUT", "/api/providers/modelscope/token", { token: "bad token" })).status).toBe(400);
    expect((await sendJson("PUT", "/api/providers/modelscope/token", {})).status).toBe(400);

    expect((await sendJson("DELETE", "/api/providers/modelscope/token")).body).toEqual({ configured: false, masked: null });
  });

  test("download route queues a job, saves the sidecar and downloads the file", async () => {
    const started = await sendJson("POST", "/api/modelscope/downloads", {
      repo: "org/demo",
      files: ["demo-Q4_K_M.gguf"],
      priority: false,
    });
    expect(started.status).toBe(200);
    expect(started.body.jobs).toHaveLength(1);
    const job = started.body.jobs[0];
    expect(job.provider).toBe("modelscope");
    expect(job.targetPath).toBe(`${posixDir}/modelscope/org/demo/demo-Q4_K_M.gguf`);
    expect(job.url).toBe(`${msBase}/org/demo/resolve/master/demo-Q4_K_M.gguf`);

    await waitFor(async () => {
      const snapshot = await getJson("/api/downloads");
      return snapshot.body.jobs.find((item: any) => item.id === job.id)?.status === "done";
    }, 6000, "modelscope job done");

    const target = `${tempDir}/modelscope/org/demo/demo-Q4_K_M.gguf`;
    expect(readFileSync(target).equals(demoPayload)).toBe(true);
    const sidecar = JSON.parse(readFileSync(`${tempDir}/modelscope/org/demo/hydra-model.json`, "utf8"));
    expect(sidecar.provider).toBe("modelscope");
    expect(sidecar.repo).toBe("org/demo");
    expect(sidecar.revision).toBe("master");
    expect(sidecar.license).toBe("apache-2.0");
    expect(sidecar.files[0].verified).toBe(true);
  });

  test("resumes a .part file when the server answers Range with HTTP 200 and Content-Range", async () => {
    const dir = `${tempDir}/modelscope/org/resume`;
    mkdirSync(dir, { recursive: true });
    const target = `${dir}/resume-Q4_K_M.gguf`;
    const part = partPathFor(target);
    const half = Math.floor(resumePayload.length / 2);
    writeFileSync(part, resumePayload.subarray(0, half));
    resolveLog.length = 0;

    const started = await sendJson("POST", "/api/modelscope/downloads", {
      repo: "org/resume",
      files: ["resume-Q4_K_M.gguf"],
    });
    expect(started.status).toBe(200);
    const jobId = started.body.jobs[0].id;

    await waitFor(async () => {
      const snapshot = await getJson("/api/downloads");
      const found = snapshot.body.jobs.find((item: any) => item.id === jobId);
      return found && (found.status === "done" || found.status === "error");
    }, 6000, "resume job finished");

    const snapshot = await getJson("/api/downloads");
    const done = snapshot.body.jobs.find((item: any) => item.id === jobId);
    expect(done.status).toBe("done");
    expect(done.verified).toBe(true);
    expect(readFileSync(target).equals(resumePayload)).toBe(true);
    expect(existsSync(part)).toBe(false);

    const resolve = resolveLog.find((entry) => entry.path === "/org/resume/resolve/master/resume-Q4_K_M.gguf");
    expect(resolve?.range).toBe(`bytes=${half}-`);
  });

  test("download route sends the saved token for private models", async () => {
    await sendJson("PUT", "/api/providers/modelscope/token", { token: TOKEN });
    const started = await sendJson("POST", "/api/modelscope/downloads", {
      repo: "org/private",
      files: ["private-Q4_K_M.gguf"],
    });
    expect(started.status).toBe(200);
    const jobId = started.body.jobs[0].id;
    await waitFor(async () => {
      const snapshot = await getJson("/api/downloads");
      return snapshot.body.jobs.find((item: any) => item.id === jobId)?.status === "done";
    }, 6000, "private job done");
    const resolve = resolveLog.find((entry) => entry.path === "/org/private/resolve/master/private-Q4_K_M.gguf");
    expect(resolve?.auth).toBe(`Bearer ${TOKEN}`);
    expect(readFileSync(`${tempDir}/modelscope/org/private/private-Q4_K_M.gguf`).equals(privatePayload)).toBe(true);
  });

  test("download route validates input", async () => {
    expect((await sendJson("POST", "/api/modelscope/downloads", { repo: "org/demo", files: [] })).status).toBe(400);
    expect((await sendJson("POST", "/api/modelscope/downloads", { repo: "org/demo", files: ["nope.gguf"] })).status).toBe(400);
    expect((await sendJson("POST", "/api/modelscope/downloads", { repo: "org/demo", files: ["demo-Q4_K_M.gguf"], extra: 1 })).status).toBe(400);
    expect((await sendJson("POST", "/api/modelscope/downloads", { repo: "org/demo", files: ["demo-Q4_K_M.gguf"], priority: "yes" })).status).toBe(400);
    expect((await sendJson("POST", "/api/modelscope/downloads", { repo: "bad", files: ["x.gguf"] })).status).toBe(400);
  });
});
