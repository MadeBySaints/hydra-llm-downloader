import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { resetConfigCache } from "../src/core/config.ts";
import { resetDownloadManagerForTests } from "../src/engine/queue.ts";
import { resetLookupGatesForTests } from "../src/providers/lookup.ts";

const TOKEN = "hf_super-secret-token-1234";

function payloadFor(size: number, seed: number): Buffer {
  const body = Buffer.alloc(size);
  for (let index = 0; index < size; index++) body[index] = (index * 17 + seed * 11) % 256;
  return body;
}

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function posix(path: string): string {
  return path.replace(/\\/g, "/");
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const payloads = {
  demo: payloadFor(48 * 1024, 1),
  mmproj: payloadFor(8 * 1024, 2),
  readme: Buffer.from("demo readme!"),
  gated: payloadFor(16 * 1024, 3),
  slow: payloadFor(160 * 1024, 4),
  slow2: payloadFor(160 * 1024, 5),
};

interface FileSpec {
  body: Buffer;
  delayMs: number;
}

const hfFiles = new Map<string, FileSpec>([
  ["org/demo-gguf/README.md", { body: payloads.readme, delayMs: 0 }],
  ["org/demo-gguf/demo-Q4_K_M.gguf", { body: payloads.demo, delayMs: 0 }],
  ["org/demo-gguf/mmproj-f16.gguf", { body: payloads.mmproj, delayMs: 0 }],
  ["org/gated-model/gated-Q4_K_M.gguf", { body: payloads.gated, delayMs: 0 }],
  ["org/slow-gguf/slow-Q4_K_M.gguf", { body: payloads.slow, delayMs: 20 }],
  ["org/slow-gguf/slow2-Q4_K_M.gguf", { body: payloads.slow2, delayMs: 25 }],
]);

const hfModelInfo: Record<string, unknown> = {
  "org/demo-gguf": {
    id: "org/demo-gguf",
    gated: false,
    cardData: { license: "apache-2.0" },
    siblings: [
      { rfilename: "README.md", size: payloads.readme.length },
      {
        rfilename: "demo-Q4_K_M.gguf",
        size: payloads.demo.length,
        lfs: { sha256: sha256(payloads.demo), size: payloads.demo.length },
      },
      {
        rfilename: "mmproj-f16.gguf",
        size: payloads.mmproj.length,
        lfs: { sha256: sha256(payloads.mmproj), size: payloads.mmproj.length },
      },
    ],
  },
  "org/gated-model": {
    id: "org/gated-model",
    gated: true,
    cardData: { license: "llama3" },
    siblings: [
      {
        rfilename: "gated-Q4_K_M.gguf",
        size: payloads.gated.length,
        lfs: { sha256: sha256(payloads.gated), size: payloads.gated.length },
      },
    ],
  },
  "org/slow-gguf": {
    id: "org/slow-gguf",
    gated: false,
    cardData: { license: "mit" },
    siblings: [
      {
        rfilename: "slow-Q4_K_M.gguf",
        size: payloads.slow.length,
        lfs: { sha256: sha256(payloads.slow), size: payloads.slow.length },
      },
      {
        rfilename: "slow2-Q4_K_M.gguf",
        size: payloads.slow2.length,
        lfs: { sha256: sha256(payloads.slow2), size: payloads.slow2.length },
      },
    ],
  },
};

const searchResults = [
  { id: "org/demo-gguf", downloads: 1200, likes: 42, gated: false, tags: ["gguf", "text-generation"] },
  { id: "org/gated-model", downloads: 50, likes: 5, gated: true, tags: ["gguf"] },
  { id: "org/slow-gguf", downloads: 10, likes: 1, gated: false, tags: ["gguf"] },
];

let lastSearchUrl = "";
const resolveAuth: Array<{ file: string; auth: string | null }> = [];

let hfServer: ReturnType<typeof Bun.serve>;
let hfBase = "";
let appServer: ReturnType<typeof Bun.serve>;
let appBase = "";
let tempDir = "";
let posixDir = "";

const originalEnv = {
  HYDRA_DATA_DIR: process.env.HYDRA_DATA_DIR,
  HYDRA_HF_BASE_URL: process.env.HYDRA_HF_BASE_URL,
  HYDRA_IN_DOCKER: process.env.HYDRA_IN_DOCKER,
  HYDRA_MOUNTS: process.env.HYDRA_MOUNTS,
  HYDRA_HOST_OS: process.env.HYDRA_HOST_OS,
};

function restoreEnv(): void {
  for (const key of Object.keys(originalEnv) as Array<keyof typeof originalEnv>) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

async function getJson(path: string): Promise<{ status: number; body: any; text: string }> {
  const response = await fetch(`${appBase}${path}`);
  const text = await response.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body, text };
}

async function sendJson(method: string, path: string, body?: unknown): Promise<{ status: number; body: any; text: string }> {
  const response = await fetch(`${appBase}${path}`, {
    method,
    ...(body !== undefined
      ? { headers: { "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }
      : {}),
  });
  const text = await response.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: response.status, body: parsed, text };
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 6000, label = "condition"): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await Bun.sleep(20);
  }
  throw new Error(`waitFor timed out: ${label}`);
}

async function downloadSnapshot(): Promise<any> {
  return (await getJson("/api/downloads")).body;
}

async function waitForJobsDone(ids: string[], timeoutMs = 6000): Promise<any> {
  let snapshot: any = null;
  await waitFor(async () => {
    snapshot = await downloadSnapshot();
    return ids.every((id) => snapshot.jobs.find((job: any) => job.id === id)?.status === "done");
  }, timeoutMs, "jobs done");
  return snapshot;
}

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "hydra-dl-api-test-"));
  posixDir = posix(tempDir);

  hfServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;

      if (path === "/api/models") {
        lastSearchUrl = url.toString();
        return jsonResponse(searchResults);
      }

      if (path.startsWith("/api/models/")) {
        const rest = path.slice("/api/models/".length);
        if (rest.endsWith("/tree/main")) return jsonResponse([]);
        const repo = rest;
        if (!(repo in hfModelInfo)) return jsonResponse({ error: "not found" }, 404);
        if (repo === "org/gated-model" && req.headers.get("authorization") !== `Bearer ${TOKEN}`) {
          return jsonResponse({ error: "gated" }, 401);
        }
        return jsonResponse(hfModelInfo[repo]);
      }

      const segments = path.split("/").filter(Boolean);
      if (segments.length >= 5 && segments[2] === "resolve") {
        const repoKey = `${segments[0]}/${segments[1]}`;
        const file = segments.slice(4).map(decodeURIComponent).join("/");
        resolveAuth.push({ file: `${repoKey}/${file}`, auth: req.headers.get("authorization") });
        if (repoKey === "org/gated-model" && req.headers.get("authorization") !== `Bearer ${TOKEN}`) {
          return jsonResponse({ error: "gated" }, 401);
        }
        const spec = hfFiles.get(`${repoKey}/${file}`);
        if (!spec) return new Response("not found", { status: 404 });

        let offset = 0;
        let status = 200;
        const headers: Record<string, string> = { "content-length": String(spec.body.length) };
        const range = req.headers.get("range");
        if (range) {
          const match = /^bytes=(\d+)-$/.exec(range);
          if (match) {
            offset = Number(match[1]);
            if (offset >= spec.body.length) {
              return new Response(null, {
                status: 416,
                headers: { "content-range": `bytes */${spec.body.length}` },
              });
            }
            status = 206;
            headers["content-range"] = `bytes ${offset}-${spec.body.length - 1}/${spec.body.length}`;
            headers["content-length"] = String(spec.body.length - offset);
          }
        }
        const stream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            if (offset >= spec.body.length) {
              controller.close();
              return;
            }
            if (spec.delayMs > 0) await Bun.sleep(spec.delayMs);
            const end = Math.min(offset + 16 * 1024, spec.body.length);
            controller.enqueue(new Uint8Array(spec.body.subarray(offset, end)));
            offset = end;
          },
        });
        return new Response(stream, { status, headers });
      }

      return new Response("not found", { status: 404 });
    },
  });
  hfBase = `http://127.0.0.1:${hfServer.port}`;

  process.env.HYDRA_DATA_DIR = tempDir;
  process.env.HYDRA_HF_BASE_URL = hfBase;
  process.env.HYDRA_IN_DOCKER = "0";
  delete process.env.HYDRA_MOUNTS;
  delete process.env.HYDRA_HOST_OS;
  resetConfigCache();
  resetDownloadManagerForTests();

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
  appServer?.stop(true);
  hfServer?.stop(true);
  restoreEnv();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

beforeEach(() => {
  resetLookupGatesForTests();
});

describe("Hugging Face routes", () => {
  test("search validates input and passes the filters to huggingface", async () => {
    const result = await getJson("/api/huggingface/search?q=demo&gguf=1&limit=5");
    expect(result.status).toBe(200);
    expect(result.body.models).toHaveLength(3);
    expect(result.body.models[0].id).toBe("org/demo-gguf");
    expect(lastSearchUrl).toContain("search=demo");
    expect(lastSearchUrl).toContain("limit=5");
    expect(lastSearchUrl).toContain("filter=gguf");
    expect(lastSearchUrl).toContain("sort=downloads");

    const noFilter = await getJson("/api/huggingface/search?q=demo&gguf=0");
    expect(noFilter.status).toBe(200);
    expect(lastSearchUrl).not.toContain("filter=gguf");

    // An empty query browses popular models: no search parameter goes upstream.
    const browse = await getJson("/api/huggingface/search?q=");
    expect(browse.status).toBe(200);
    expect(lastSearchUrl).not.toContain("search=");
    expect(lastSearchUrl).toContain("sort=downloads");
    const browseNoQuery = await getJson("/api/huggingface/search");
    expect(browseNoQuery.status).toBe(200);
    expect(lastSearchUrl).not.toContain("search=");
    expect((await getJson("/api/huggingface/search?q=demo&limit=999")).status).toBe(400);
    expect((await getJson("/api/huggingface/search?q=demo&limit=abc")).status).toBe(400);
  });

  test("model info lists files sorted with sizes, hashes and target folder", async () => {
    const result = await getJson("/api/huggingface/model?repo=org/demo-gguf");
    expect(result.status).toBe(200);
    const info = result.body;
    expect(info.repo).toBe("org/demo-gguf");
    expect(info.revision).toBe("main");
    expect(info.gated).toBe(false);
    expect(info.license).toBe("apache-2.0");
    expect(info.files.map((file: any) => file.path)).toEqual([
      "demo-Q4_K_M.gguf",
      "mmproj-f16.gguf",
      "README.md",
    ]);
    expect(info.files[0]).toMatchObject({
      path: "demo-Q4_K_M.gguf",
      size: payloads.demo.length,
      sha256: sha256(payloads.demo),
      isGguf: true,
      isMmproj: false,
      quant: "Q4_K_M",
    });
    expect(info.files[1]).toMatchObject({ isMmproj: true, quant: "F16" });
    expect(info.files[2]).toMatchObject({ isGguf: false, sha256: null });
    expect(info.totalGgufBytes).toBe(payloads.demo.length);
    expect(info.targetFolder).toBe(`${posixDir}/huggingface/org/demo-gguf`);
    expect(info.targetFolderPersistent).toBe(true);

    expect((await getJson("/api/huggingface/model")).status).toBe(400);
    expect((await getJson("/api/huggingface/model?repo=../etc")).status).toBe(400);
    const missing = await getJson("/api/huggingface/model?repo=org/missing-model");
    expect(missing.status).toBe(404);
    expect(missing.body.error).toContain("Not found on huggingface.co");
  });

  test("token routes mask the token and config responses never leak it", async () => {
    let state = await getJson("/api/providers/huggingface/token");
    expect(state.status).toBe(200);
    expect(state.body).toEqual({ configured: false, masked: null });

    const saved = await sendJson("PUT", "/api/providers/huggingface/token", { token: TOKEN });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ configured: true, masked: "hf_…1234" });
    expect(saved.text).not.toContain(TOKEN);

    // GET and PATCH /api/config must redact stored secrets.
    const config = await getJson("/api/config");
    expect(config.text).not.toContain(TOKEN);
    expect(config.body.providerOptions).toEqual({ huggingface: { token: "set" } });

    const patched = await sendJson("PATCH", "/api/config", { maxParallel: 4 });
    expect(patched.status).toBe(200);
    expect(patched.body.maxParallel).toBe(4);
    expect(patched.text).not.toContain(TOKEN);
    await sendJson("PATCH", "/api/config", { maxParallel: 3 });

    // The real token is still stored on disk and sent to Hugging Face.
    const stored = JSON.parse(readFileSync(`${posixDir}/config.json`, "utf8"));
    expect(stored.providerOptions.huggingface.token).toBe(TOKEN);

    expect((await sendJson("PUT", "/api/providers/huggingface/token", { token: "" })).status).toBe(400);
    expect((await sendJson("PUT", "/api/providers/huggingface/token", { token: "has space" })).status).toBe(400);
    expect((await sendJson("PUT", "/api/providers/huggingface/token", { token: 42 })).status).toBe(400);
    expect((await sendJson("PUT", "/api/providers/huggingface/token", {})).status).toBe(400);

    const removed = await sendJson("DELETE", "/api/providers/huggingface/token");
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ configured: false, masked: null });
    expect((await getJson("/api/config")).body.providerOptions).toEqual({});
  });

  test("downloads files into the provider folder with SHA-256 checks and a sidecar", async () => {
    const created = await sendJson("POST", "/api/huggingface/downloads", {
      repo: "org/demo-gguf",
      files: ["demo-Q4_K_M.gguf", "mmproj-f16.gguf", "README.md"],
    });
    expect(created.status).toBe(200);
    expect(created.body.jobs).toHaveLength(3);
    expect(created.body.warnings).toEqual([]);
    const ids = created.body.jobs.map((job: any) => job.id);
    expect(created.body.jobs.every((job: any) => job.priority === false)).toBe(true);

    const snapshot = await waitForJobsDone(ids);
    const modelDir = `${posixDir}/huggingface/org/demo-gguf`;
    expect(readFileSync(`${modelDir}/demo-Q4_K_M.gguf`).equals(payloads.demo)).toBe(true);
    expect(readFileSync(`${modelDir}/mmproj-f16.gguf`).equals(payloads.mmproj)).toBe(true);
    expect(readFileSync(`${modelDir}/README.md`).equals(payloads.readme)).toBe(true);
    expect(existsSync(`${modelDir}/demo-Q4_K_M.gguf.part`)).toBe(false);

    const demoJob = snapshot.jobs.find((job: any) => job.id === ids[0]);
    expect(demoJob).toMatchObject({
      provider: "huggingface",
      model: "org/demo-gguf",
      file: "demo-Q4_K_M.gguf",
      status: "done",
      verified: true,
      targetPath: `${modelDir}/demo-Q4_K_M.gguf`,
    });
    const readmeJob = snapshot.jobs.find((job: any) => job.id === ids[2]);
    expect(readmeJob.status).toBe("done");
    expect(readmeJob.verified).toBeNull();

    const sidecar = JSON.parse(readFileSync(`${modelDir}/hydra-model.json`, "utf8"));
    expect(sidecar).toMatchObject({
      provider: "huggingface",
      repo: "org/demo-gguf",
      revision: "main",
      license: "apache-2.0",
      gated: false,
    });
    expect(sidecar.files).toHaveLength(3);
    const demoEntry = sidecar.files.find((entry: any) => entry.path === "demo-Q4_K_M.gguf");
    expect(demoEntry).toMatchObject({ size: payloads.demo.length, sha256: sha256(payloads.demo), verified: true });
    expect(sidecar.files.find((entry: any) => entry.path === "README.md").verified).toBeNull();

    // Never persist the auth token with download state.
    const stateFile = readFileSync(`${posixDir}/downloads.json`, "utf8");
    expect(stateFile).not.toContain(TOKEN);

    // A second request for an already-complete file finishes at once without a new download.
    const again = await sendJson("POST", "/api/huggingface/downloads", {
      repo: "org/demo-gguf",
      files: ["demo-Q4_K_M.gguf"],
    });
    expect(again.status).toBe(200);
    const againDone = await waitForJobsDone([again.body.jobs[0].id], 3000);
    expect(againDone.jobs.find((job: any) => job.id === again.body.jobs[0].id).verified).toBe(true);

    // Bad requests.
    expect((await sendJson("POST", "/api/huggingface/downloads", { repo: "org/demo-gguf", files: [] })).status).toBe(400);
    const unknownFile = await sendJson("POST", "/api/huggingface/downloads", {
      repo: "org/demo-gguf",
      files: ["nope.gguf"],
    });
    expect(unknownFile.status).toBe(400);
    expect(unknownFile.body.error).toContain("File not found in org/demo-gguf: nope.gguf");
    expect(
      (await sendJson("POST", "/api/huggingface/downloads", { repo: "org/demo-gguf", files: ["../x.gguf"] })).status,
    ).toBe(400);
    expect(
      (await sendJson("POST", "/api/huggingface/downloads", { repo: "org/demo-gguf", files: ["README.md"], priority: "yes" }))
        .status,
    ).toBe(400);
    expect(
      (await sendJson("POST", "/api/huggingface/downloads", { repo: "org/demo-gguf", files: ["README.md"], bogus: 1 }))
        .status,
    ).toBe(400);
    expect((await sendJson("POST", "/api/huggingface/downloads", { repo: "../bad", files: ["a.gguf"] })).status).toBe(400);
  }, 15000);

  test("gated models need a token and the token is sent only to huggingface", async () => {
    const refused = await getJson("/api/huggingface/model?repo=org/gated-model");
    expect(refused.status).toBe(401);
    expect(refused.body.error.toLowerCase()).toContain("token");

    const saved = await sendJson("PUT", "/api/providers/huggingface/token", { token: TOKEN });
    expect(saved.status).toBe(200);

    const allowed = await getJson("/api/huggingface/model?repo=org/gated-model");
    expect(allowed.status).toBe(200);
    expect(allowed.body.gated).toBe(true);
    expect(allowed.body.license).toBe("llama3");

    const created = await sendJson("POST", "/api/huggingface/downloads", {
      repo: "org/gated-model",
      files: ["gated-Q4_K_M.gguf"],
      priority: true,
    });
    expect(created.status).toBe(200);
    expect(created.body.jobs[0].priority).toBe(true);

    const snapshot = await waitForJobsDone([created.body.jobs[0].id]);
    expect(snapshot.jobs.find((job: any) => job.id === created.body.jobs[0].id).verified).toBe(true);
    expect(readFileSync(`${posixDir}/huggingface/org/gated-model/gated-Q4_K_M.gguf`).equals(payloads.gated)).toBe(true);
    expect(resolveAuth.some((entry) => entry.file === "org/gated-model/gated-Q4_K_M.gguf" && entry.auth === `Bearer ${TOKEN}`)).toBe(true);

    // The token never appears in API responses or state files.
    const snapshotText = (await getJson("/api/downloads")).text;
    expect(snapshotText).not.toContain(TOKEN);
    expect(snapshotText).not.toContain("Authorization");
    expect(readFileSync(`${posixDir}/downloads.json`, "utf8")).not.toContain(TOKEN);

    await sendJson("DELETE", "/api/providers/huggingface/token");
  }, 15000);

  test("download actions: pause, resume, priority, cancel, remove and clear", async () => {
    // Pause and resume through the API.
    const created = await sendJson("POST", "/api/huggingface/downloads", {
      repo: "org/slow-gguf",
      files: ["slow-Q4_K_M.gguf"],
      priority: true,
    });
    expect(created.status).toBe(200);
    const id = created.body.jobs[0].id;

    await waitFor(async () => {
      const snapshot = await downloadSnapshot();
      const job = snapshot.jobs.find((item: any) => item.id === id);
      return job?.status === "running" && job.bytesDone >= 16 * 1024;
    }, 4000, "slow job running");

    const paused = await sendJson("PATCH", `/api/downloads/${id}`, { action: "pause" });
    expect(paused.status).toBe(200);
    expect(paused.body.job.status).toBe("paused");

    const invalidPriority = await sendJson("PATCH", `/api/downloads/${id}`, { priority: false });
    expect(invalidPriority.status).toBe(409);

    const resumed = await sendJson("PATCH", `/api/downloads/${id}`, { action: "resume" });
    expect(resumed.status).toBe(200);
    expect(["queued", "running"]).toContain(resumed.body.job.status);

    const done = await waitForJobsDone([id], 5000);
    expect(done.jobs.find((job: any) => job.id === id).priority).toBe(true);
    const slowPath = `${posixDir}/huggingface/org/slow-gguf/slow-Q4_K_M.gguf`;
    expect(readFileSync(slowPath).equals(payloads.slow)).toBe(true);

    // Invalid PATCH bodies and ids.
    expect((await sendJson("PATCH", `/api/downloads/${id}`, { action: "pause" })).status).toBe(409);
    expect((await sendJson("PATCH", `/api/downloads/${id}`, { action: "explode" })).status).toBe(400);
    expect((await sendJson("PATCH", `/api/downloads/${id}`, {})).status).toBe(400);
    expect((await sendJson("PATCH", `/api/downloads/${id}`, { bogus: true })).status).toBe(400);
    expect((await sendJson("PATCH", "/api/downloads/does-not-exist", { action: "pause" })).status).toBe(404);
    expect((await sendJson("PATCH", `/api/downloads/${id}`, { priority: "yes" })).status).toBe(400);

    // Remove the finished job from the list; the file stays on disk.
    const removed = await sendJson("DELETE", `/api/downloads/${id}`);
    expect(removed.status).toBe(200);
    expect(removed.body.removed).toBe(true);
    expect(existsSync(slowPath)).toBe(true);
    expect((await sendJson("DELETE", "/api/downloads/does-not-exist")).status).toBe(404);

    // Cancel a running job, then clear cancelled jobs.
    const second = await sendJson("POST", "/api/huggingface/downloads", {
      repo: "org/slow-gguf",
      files: ["slow2-Q4_K_M.gguf"],
    });
    expect(second.status).toBe(200);
    const secondId = second.body.jobs[0].id;
    await waitFor(async () => {
      const snapshot = await downloadSnapshot();
      const job = snapshot.jobs.find((item: any) => item.id === secondId);
      return job?.status === "running" && job.bytesDone >= 16 * 1024;
    }, 4000, "second slow job running");

    const cancelled = await sendJson("DELETE", `/api/downloads/${secondId}`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.removed).toBe(false);
    expect(cancelled.body.job.status).toBe("cancelled");
    const secondPath = `${posixDir}/huggingface/org/slow-gguf/slow2-Q4_K_M.gguf`;
    await waitFor(() => !existsSync(`${secondPath}.part`), 2000, "partial file removed");
    expect(existsSync(secondPath)).toBe(false);

    const beforeClear = await downloadSnapshot();
    const finishedBefore = beforeClear.jobs.filter((job: any) => ["done", "error", "cancelled"].includes(job.status)).length;
    const cleared = await sendJson("POST", "/api/downloads/clear");
    expect(cleared.status).toBe(200);
    expect(cleared.body.removed).toBe(finishedBefore);
    const finalSnapshot = await downloadSnapshot();
    expect(finalSnapshot.jobs.filter((job: any) => job.status === "cancelled")).toHaveLength(0);
    expect(finalSnapshot.limits).toBeDefined();
    expect(finalSnapshot.maxParallel).toBe(3);
  }, 20000);
});
