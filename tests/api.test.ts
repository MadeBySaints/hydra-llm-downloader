import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { getConfigPath, resetConfigCache, type AppConfig } from "../src/core/config.ts";

const originalEnv = {
  HYDRA_DATA_DIR: process.env.HYDRA_DATA_DIR,
  HYDRA_IN_DOCKER: process.env.HYDRA_IN_DOCKER,
  HYDRA_MOUNTS: process.env.HYDRA_MOUNTS,
  HYDRA_HOST_OS: process.env.HYDRA_HOST_OS,
};

let tempDir = "";
let posixDir = "";
let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";

function restore(key: keyof typeof originalEnv): void {
  const value = originalEnv[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "hydra-api-test-"));
  posixDir = tempDir.replace(/\\/g, "/");
  process.env.HYDRA_DATA_DIR = tempDir;
  process.env.HYDRA_IN_DOCKER = "0";
  delete process.env.HYDRA_MOUNTS;
  delete process.env.HYDRA_HOST_OS;
  resetConfigCache();

  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: createApp(),
    maxRequestBodySize: 1024 * 1024,
  });
  baseUrl = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
  resetConfigCache();
  for (const key of Object.keys(originalEnv) as Array<keyof typeof originalEnv>) restore(key);
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

async function getJson(path: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${path}`);
  const body = await response.json();
  return { status: response.status, body };
}

async function sendJson(
  method: string,
  path: string,
  body: unknown,
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const parsed = await response.json();
  return { status: response.status, body: parsed };
}

describe("M0 API", () => {
  test("health endpoint", async () => {
    const { status, body } = await getJson("/api/health");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.name).toBe("hydrallmstudio");
    expect(body.version).toBe("0.2.0");
    expect(typeof body.uptime).toBe("number");
  });

  test("UI files are served safely", async () => {
    const index = await fetch(`${baseUrl}/`);
    expect(index.status).toBe(200);
    expect(index.headers.get("content-type")).toContain("text/html");
    expect(index.headers.get("content-security-policy")).toContain("script-src 'self'");
    const html = await index.text();
    expect(html).toContain("Hydra");
    expect(html).toContain('id="panel-folders"');
    expect(html).toContain('id="harness-root"');
    expect(html).toContain('id="suggestions-root"');

    const app = await fetch(`${baseUrl}/app.js`);
    expect(app.status).toBe(200);
    expect(app.headers.get("content-type")).toContain("text/javascript");
    expect(await app.text()).toContain("window.Hydra");

    const head = await fetch(`${baseUrl}/styles.css`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(Number(head.headers.get("content-length"))).toBeGreaterThan(100);
    expect(await head.text()).toBe("");

    const traversal = await fetch(`${baseUrl}/%2e%2e%2fpackage.json`);
    expect(traversal.status).toBe(404);

    const missing = await fetch(`${baseUrl}/nope.js`);
    expect(missing.status).toBe(404);
  });

  test("unknown API routes return JSON errors", async () => {
    const notFound = await getJson("/api/does-not-exist");
    expect(notFound.status).toBe(404);
    expect(typeof notFound.body.error).toBe("string");

    const wrongMethod = await sendJson("POST", "/api/health", {});
    expect(wrongMethod.status).toBe(405);
    expect(typeof wrongMethod.body.error).toBe("string");
  });

  test("config defaults and patches", async () => {
    const initial = await getJson("/api/config");
    expect(initial.status).toBe(200);
    expect(initial.body.defaultModelsDir).toBe(posixDir);
    expect(initial.body.folders).toEqual({
      huggingface: `${posixDir}/huggingface`,
      ollama: `${posixDir}/ollama`,
      llamacpp: `${posixDir}/llamacpp`,
      modelscope: `${posixDir}/modelscope`,
    });
    expect(initial.body.limits).toEqual({ unlimited: true, totalMBps: 10, perDownloadMBps: 5, priorityMBps: 10 });
    expect(initial.body.maxParallel).toBe(3);
    expect(initial.body.resumeOnLaunch).toBe(true);
    expect(initial.body.systemOverrides.enabled).toBe(false);

    // Priority follows 2x perDownload.
    let patched = await sendJson("PATCH", "/api/config", {
      limits: { unlimited: false, totalMBps: 8, perDownloadMBps: 2 },
    });
    expect(patched.status).toBe(200);
    expect(patched.body.limits).toEqual({ unlimited: false, totalMBps: 8, perDownloadMBps: 2, priorityMBps: 4 });

    patched = await sendJson("PATCH", "/api/config", { limits: { perDownloadMBps: 3 } });
    expect(patched.body.limits.priorityMBps).toBe(6);

    patched = await sendJson("PATCH", "/api/config", { resumeOnLaunch: false });
    expect(patched.status).toBe(200);
    expect(patched.body.resumeOnLaunch).toBe(false);
    patched = await sendJson("PATCH", "/api/config", { resumeOnLaunch: true });
    expect(patched.body.resumeOnLaunch).toBe(true);

    // Explicit priority stays when perDownload changes later.
    await sendJson("PATCH", "/api/config", { limits: { priorityMBps: 9 } });
    patched = await sendJson("PATCH", "/api/config", { limits: { perDownloadMBps: 4 } });
    expect(patched.body.limits.priorityMBps).toBe(9);
    expect(patched.body.limits.perDownloadMBps).toBe(4);

    patched = await sendJson("PATCH", "/api/config", {
      maxParallel: 5,
      systemOverrides: {
        enabled: true,
        gpuName: "RTX 4090",
        vramGB: 24,
        backend: "cuda",
        hostRamGB: 64,
        hostOS: "Windows 11",
      },
    });
    expect(patched.status).toBe(200);
    expect(patched.body.maxParallel).toBe(5);
    expect(patched.body.systemOverrides).toEqual({
      enabled: true,
      gpuName: "RTX 4090",
      vramGB: 24,
      backend: "cuda",
      hostRamGB: 64,
      hostOS: "Windows 11",
    });

    const stored = JSON.parse(readFileSync(getConfigPath(), "utf8")) as AppConfig;
    expect(stored.maxParallel).toBe(5);
    expect(stored.systemOverrides.gpuName).toBe("RTX 4090");
  });

  test("invalid config patches are rejected", async () => {
    const badParallel = await sendJson("PATCH", "/api/config", { maxParallel: 99 });
    expect(badParallel.status).toBe(400);
    expect(badParallel.body.error).toContain("maxParallel");

    const zeroRate = await sendJson("PATCH", "/api/config", { limits: { totalMBps: 0 } });
    expect(zeroRate.status).toBe(400);

    const badBackend = await sendJson("PATCH", "/api/config", { systemOverrides: { backend: "opengl" } });
    expect(badBackend.status).toBe(400);

    const unknownKey = await sendJson("PATCH", "/api/config", { folders: { ollama: "/x" } });
    expect(unknownKey.status).toBe(400);

    const badResume = await sendJson("PATCH", "/api/config", { resumeOnLaunch: "yes" });
    expect(badResume.status).toBe(400);
    expect(badResume.body.error).toContain("resumeOnLaunch");

    const badJson = await sendJson("PATCH", "/api/config", "{ not json");
    expect(badJson.status).toBe(400);

    const emptyBody = await sendJson("PATCH", "/api/config", "");
    expect(emptyBody.status).toBe(400);

    const unchanged = await getJson("/api/config");
    expect(unchanged.body.maxParallel).toBe(5);
  });

  test("system endpoint reports measured and manual values", async () => {
    const system = await getJson("/api/system");
    expect(system.status).toBe(200);
    expect(system.body.inDocker).toBe(false);
    expect(system.body.cpu.cores).toBeGreaterThanOrEqual(1);
    expect(system.body.dataDir).toBe(posixDir);
    expect(system.body.configPath).toBe(`${posixDir}/config.json`);

    // Overrides from the previous test are active.
    expect(system.body.overridesApplied).toEqual(["gpu", "ram", "hostOS"]);
    expect(system.body.gpus).toEqual([
      { name: "RTX 4090", vramGB: 24, backend: "cuda", source: "manual" },
    ]);
    expect(system.body.ram).toEqual({ totalGB: 64, cgroupLimited: false, source: "manual" });
    expect(system.body.hostOS).toBe("Windows 11");

    // Turning overrides off returns to measured values.
    await sendJson("PATCH", "/api/config", { systemOverrides: { enabled: false } });
    const measured = await getJson("/api/system");
    expect(measured.body.overridesApplied).toEqual([]);
    expect(measured.body.ram.source === "host" || measured.body.ram.source === "cgroup").toBe(true);
    expect(measured.body.gpus.every((gpu: any) => gpu.source === "measured")).toBe(true);
  });

  test("folders can be listed, changed and reset", async () => {
    const list = await getJson("/api/folders");
    expect(list.status).toBe(200);
    expect(list.body.inDocker).toBe(false);
    expect(list.body.dataDir).toBe(posixDir);
    expect(list.body.defaultModelsDir).toBe(posixDir);
    expect(list.body.providers.map((provider: any) => provider.provider)).toEqual([
      "huggingface",
      "ollama",
      "llamacpp",
      "modelscope",
    ]);
    const huggingface = list.body.providers.find((provider: any) => provider.provider === "huggingface");
    expect(huggingface.path).toBe(`${posixDir}/huggingface`);
    expect(huggingface.defaultPath).toBe(`${posixDir}/huggingface`);
    expect(huggingface.hostPath).toBe(`${posixDir}/huggingface`);
    expect(huggingface.persistent).toBe(true);
    expect(huggingface.isDefault).toBe(true);

    const custom = join(tempDir, "custom", "llama-models").replace(/\\/g, "/");
    const saved = await sendJson("PUT", "/api/folders/llamacpp", { path: custom });
    expect(saved.status).toBe(200);
    expect(saved.body.folder.path).toBe(custom);
    expect(saved.body.folder.isDefault).toBe(false);
    expect(saved.body.folder.exists).toBe(true);
    expect(existsSync(custom)).toBe(true);

    const config = await getJson("/api/config");
    expect(config.body.folders.llamacpp).toBe(custom);

    const reset = await sendJson("POST", "/api/folders/llamacpp/reset", {});
    expect(reset.status).toBe(200);
    expect(reset.body.folder.path).toBe(`${posixDir}/llamacpp`);
    expect(reset.body.folder.isDefault).toBe(true);

    // The default models folder moves default provider folders and keeps custom ones.
    const customHf = join(tempDir, "custom", "hf-models").replace(/\\/g, "/");
    await sendJson("PUT", "/api/folders/huggingface", { path: customHf });
    const base = join(tempDir, "models-root").replace(/\\/g, "/");
    const setBase = await sendJson("PUT", "/api/folders/default", { path: base });
    expect(setBase.status).toBe(200);
    expect(setBase.body.defaultModelsDir).toBe(base);
    expect(existsSync(base)).toBe(true);
    const movedLlama = setBase.body.providers.find((provider: any) => provider.provider === "llamacpp");
    expect(movedLlama.path).toBe(`${base}/llamacpp`);
    expect(movedLlama.defaultPath).toBe(`${base}/llamacpp`);
    expect(movedLlama.isDefault).toBe(true);
    const keptHf = setBase.body.providers.find((provider: any) => provider.provider === "huggingface");
    expect(keptHf.path).toBe(customHf);
    const listAfterBase = await getJson("/api/folders");
    expect(listAfterBase.body.defaultModelsDir).toBe(base);

    const badBase = await sendJson("PUT", "/api/folders/default", { path: "relative/folder" });
    expect(badBase.status).toBe(400);
    const missingBase = await sendJson("PUT", "/api/folders/default", {});
    expect(missingBase.status).toBe(400);

    const resetBase = await sendJson("POST", "/api/folders/default/reset", {});
    expect(resetBase.status).toBe(200);
    expect(resetBase.body.defaultModelsDir).toBe(posixDir);
    expect(resetBase.body.providers.find((provider: any) => provider.provider === "llamacpp").path).toBe(`${posixDir}/llamacpp`);
    expect(resetBase.body.providers.find((provider: any) => provider.provider === "huggingface").path).toBe(customHf);
    await sendJson("POST", "/api/folders/huggingface/reset", {});

    const relative = await sendJson("PUT", "/api/folders/ollama", { path: "relative/folder" });
    expect(relative.status).toBe(400);

    const traversal = await sendJson("PUT", "/api/folders/ollama", { path: "/tmp/a/../b" });
    expect(traversal.status).toBe(400);

    const missingPath = await sendJson("PUT", "/api/folders/ollama", {});
    expect(missingPath.status).toBe(400);

    const bogusProvider = await sendJson("PUT", "/api/folders/bogus", { path: join(tempDir, "x") });
    expect(bogusProvider.status).toBe(404);

    const filePath = join(tempDir, "not-a-folder.txt");
    writeFileSync(filePath, "x", "utf8");
    const notFolder = await sendJson("PUT", "/api/folders/ollama", { path: filePath.replace(/\\/g, "/") });
    expect(notFolder.status).toBe(400);
  });

  test("folder browser lists only subfolders", async () => {
    mkdirSync(join(tempDir, "sub-b"));
    mkdirSync(join(tempDir, "sub-a"));
    mkdirSync(join(tempDir, "node_modules"));
    writeFileSync(join(tempDir, "note.txt"), "hello", "utf8");

    const listing = await getJson(`/api/fs/list?path=${encodeURIComponent(posixDir)}`);
    expect(listing.status).toBe(200);
    expect(listing.body.path).toBe(posixDir);
    expect(listing.body.parent).not.toBeNull();
    expect(listing.body.roots).toContain(posixDir);
    // Local mode offers the home folder and the file system root in the picker.
    expect(listing.body.roots).toContain(homedir().replace(/\\/g, "/"));
    if (process.platform !== "win32") expect(listing.body.roots).toContain("/");
    const names = listing.body.entries.map((entry: any) => entry.name);
    expect(names).toContain("sub-a");
    expect(names).toContain("sub-b");
    expect(names).not.toContain("note.txt");
    expect(names).toEqual([...names].sort((a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" })));
    const first = listing.body.entries.find((entry: any) => entry.name === "sub-a");
    expect(first.path).toBe(`${posixDir}/sub-a`);
    expect(first.persistent).toBe(true);
    expect(first.writable).toBe(true);

    // No path parameter defaults to the data folder.
    const defaultListing = await getJson("/api/fs/list");
    expect(defaultListing.status).toBe(200);
    expect(defaultListing.body.path).toBe(posixDir);

    const missing = await getJson(`/api/fs/list?path=${encodeURIComponent(`${posixDir}/missing`)}`);
    expect(missing.status).toBe(404);

    const notFolder = await getJson(`/api/fs/list?path=${encodeURIComponent(`${posixDir}/note.txt`)}`);
    expect(notFolder.status).toBe(400);

    const relative = await getJson("/api/fs/list?path=relative%2Ffolder");
    expect(relative.status).toBe(400);

    const traversal = await getJson(`/api/fs/list?path=${encodeURIComponent(`${posixDir}/../`)}`);
    expect(traversal.status).toBe(400);
  });
});
