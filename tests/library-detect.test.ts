import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig } from "../src/core/config.ts";
import { detectDefaultLocations } from "../src/library/detect.ts";

let root = "";
let home = "";

function write(path: string, content: string | Buffer): void {
  const dir = path.slice(0, path.lastIndexOf("/"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, content);
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "hydra-detect-test-")).replace(/\\/g, "/");
  home = `${root}/home`;

  // Hugging Face cache snapshot: a blob plus a symlinked snapshot file.
  const blob = `${home}/.cache/huggingface/hub/models--org--demo/blobs/abc123`;
  write(blob, Buffer.alloc(40, 1));
  const snapshotDir = `${home}/.cache/huggingface/hub/models--org--demo/snapshots/deadbeef`;
  mkdirSync(snapshotDir, { recursive: true });
  const snapshotFile = `${snapshotDir}/demo-Q4_K_M.gguf`;
  try {
    symlinkSync(blob, snapshotFile, "file");
  } catch {
    // Windows without symlink rights: use a plain file so the scan still sees it.
    writeFileSync(snapshotFile, Buffer.alloc(40, 1));
  }
  // A symlinked folder loop must be ignored.
  try {
    symlinkSync(`${home}/.cache/huggingface/hub`, `${home}/.cache/huggingface/hub/loop`, "dir");
  } catch {
    // symlink not allowed here
  }

  // LM Studio default folder.
  write(`${home}/.lmstudio/models/org/demo-Q8_0.gguf`, Buffer.alloc(64, 2));

  // ModelScope cache.
  write(`${home}/.cache/modelscope/hub/org/model/model-Q4_K_M.gguf`, Buffer.alloc(32, 3));

  // Ollama manifest store.
  const manifestRoot = `${home}/.ollama/models/manifests/registry.ollama.ai/library`;
  write(
    `${manifestRoot}/llama3.2/3b`,
    JSON.stringify({ layers: [{ size: 100 }, { size: 200 }] }),
  );
  write(
    `${manifestRoot}/llama3.2/latest`,
    JSON.stringify({ layers: [{ size: 300 }] }),
  );
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("detectDefaultLocations", () => {
  test("finds models in Hugging Face, LM Studio, ModelScope and Ollama default folders", () => {
    const dataDir = `${root}/data`;
    const result = detectDefaultLocations({
      platform: "darwin",
      env: {},
      home,
      config: defaultConfig(dataDir),
    });
    const byLabel = new Map(result.locations.map((location) => [location.label, location]));

    const hf = byLabel.get("Hugging Face cache")!;
    expect(hf).toMatchObject({
      provider: "huggingface",
      path: `${home}/.cache/huggingface/hub`,
      exists: true,
      configured: false,
      fileCount: 1,
      totalBytes: 40,
    });
    expect(hf.files).toEqual([{ name: "demo-Q4_K_M.gguf", sizeBytes: 40, quant: "Q4_K_M" }]);
    expect(hf.note).toContain("cache");

    const lmStudio = byLabel.get("LM Studio models")!;
    expect(lmStudio).toMatchObject({
      provider: "llamacpp",
      path: `${home}/.lmstudio/models`,
      fileCount: 1,
      totalBytes: 64,
    });
    expect(lmStudio.files[0]!.quant).toBe("Q8_0");
    expect(lmStudio.files[0]!.name).toBe("demo-Q8_0.gguf");

    const ms = byLabel.get("ModelScope cache")!;
    expect(ms.provider).toBe("modelscope");
    expect(ms.fileCount).toBe(1);

    const ollama = byLabel.get("Ollama models")!;
    expect(ollama).toMatchObject({
      provider: "ollama",
      path: `${home}/.ollama/models`,
      fileCount: 2,
      totalBytes: 600,
      files: [],
    });
    expect(ollama.ollamaModels).toEqual(["llama3.2:3b", "llama3.2:latest"]);
    expect(ollama.note).toContain("Start Ollama");
  });

  test("marks a location as configured when it is the provider folder", () => {
    const config = defaultConfig(`${root}/data2`);
    config.folders.huggingface = `${home}/.cache/huggingface/hub`;
    const result = detectDefaultLocations({ platform: "darwin", env: {}, home, config });
    const hf = result.locations.find((location) => location.provider === "huggingface" && location.label === "Hugging Face cache");
    expect(hf?.configured).toBe(true);
    const others = result.locations.filter((location) => location.provider !== "huggingface");
    expect(others.every((location) => !location.configured)).toBe(true);
  });

  test("reads HF_HOME, HUGGINGFACE_HUB_CACHE and MODELSCOPE_CACHE overrides", () => {
    const base = `${root}/env-test`;
    write(`${base}/hf-home/hub/org/model/Q4_K_M.gguf`, Buffer.alloc(10));
    write(`${base}/hf-cache/demo-Q4_0.gguf`, Buffer.alloc(12));
    write(`${base}/ms-cache/hub/org/demo/model-Q5_K_M.gguf`, Buffer.alloc(14));

    const result = detectDefaultLocations({
      platform: "win32",
      env: {
        HF_HOME: `${base}/hf-home`,
        HUGGINGFACE_HUB_CACHE: `${base}/hf-cache`,
        MODELSCOPE_CACHE: `${base}/ms-cache`,
      },
      home: `${root}/empty-home`,
      config: defaultConfig(`${root}/data3`),
    });
    const hfPaths = result.locations.filter((location) => location.provider === "huggingface").map((location) => location.path);
    expect(hfPaths).toContain(`${base}/hf-home/hub`);
    expect(hfPaths).toContain(`${base}/hf-cache`);
    const ms = result.locations.find((location) => location.provider === "modelscope");
    expect(ms?.path).toBe(`${base}/ms-cache/hub`);
  });

  test("returns an empty list when no default folders exist", () => {
    const result = detectDefaultLocations({
      platform: "darwin",
      env: {},
      home: `${root}/nobody`,
      config: defaultConfig(`${root}/data4`),
    });
    expect(result.locations).toEqual([]);
  });
});
