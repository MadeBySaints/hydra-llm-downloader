import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FolderLocation } from "../src/core/mounts.ts";
import { scanModels } from "../src/harness/scan.ts";

let root = "";
let folders: Record<"huggingface" | "ollama" | "llamacpp" | "modelscope", string>;

function write(path: string, content: string | Buffer): void {
  const dir = path.slice(0, path.lastIndexOf("/"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, content);
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "hydra-harness-scan-")).replace(/\\/g, "/");
  folders = {
    huggingface: `${root}/hf`,
    ollama: `${root}/ollama`,
    llamacpp: `${root}/llama`,
    modelscope: `${root}/ms`,
  };

  write(`${root}/hf/org/demo/demo-Q4_K_M.gguf`, Buffer.alloc(1024, 1));
  write(`${root}/hf/org/demo/mmproj-f16.gguf`, Buffer.alloc(64, 2));
  write(`${root}/hf/org/demo/notes.txt`, "not a model");
  write(
    `${root}/hf/org/demo/hydra-model.json`,
    JSON.stringify({
      provider: "huggingface",
      repo: "org/demo",
      revision: "main",
      model: "Demo Model",
      license: "mit",
      files: [
        { path: "demo-Q4_K_M.gguf", size: 4096, sha256: "a".repeat(64), verified: true },
        { path: "mmproj-f16.gguf", size: 64, sha256: "b".repeat(64), verified: true },
      ],
    }),
  );

  write(`${root}/llama/plain-model-Q8_0.gguf`, Buffer.alloc(2048, 3));
  write(`${root}/llama/deep/nested/far/too/deep/file.gguf`, Buffer.alloc(10, 4));
  write(`${root}/ollama/ollama-model-Q4_0.gguf`, Buffer.alloc(32, 5));
  write(`${root}/ms/ns/model/model-Q4_K_M.gguf`, Buffer.alloc(16, 6));
  write(`${root}/ms/ns/model/hydra-model.json`, "{ broken json");
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

function hostOnly(path: string): FolderLocation {
  if (path.startsWith(`${root}/llama/`)) {
    return { path, hostPath: "C:/host/llama", persistent: true, mount: "/data" };
  }
  return { path, hostPath: null, persistent: false, mount: null };
}

describe("scanModels", () => {
  test("finds GGUF files, merges sidecars and marks host locations", () => {
    const models = scanModels({ folders, locationFor: hostOnly });
    const keys = models.map((model) => model.key);
    expect(keys).toContain(`huggingface:${root}/hf/org/demo/demo-Q4_K_M.gguf`);
    expect(keys).toContain(`huggingface:${root}/hf/org/demo/mmproj-f16.gguf`);
    expect(keys).toContain(`llamacpp:${root}/llama/plain-model-Q8_0.gguf`);
    expect(keys).toContain(`ollama:${root}/ollama/ollama-model-Q4_0.gguf`);
    expect(keys).toContain(`modelscope:${root}/ms/ns/model/model-Q4_K_M.gguf`);
    // notes.txt and the broken-sidecar folder still scan; broken JSON is ignored.
    expect(models.some((model) => model.file === "notes.txt")).toBe(false);

    // Provider order: huggingface, ollama, llamacpp, modelscope. Main GGUFs before mmproj.
    const order = models.map((model) => model.provider);
    expect(order.indexOf("huggingface")).toBeLessThan(order.indexOf("ollama"));
    expect(order.indexOf("ollama")).toBeLessThan(order.indexOf("llamacpp"));
    expect(order.indexOf("llamacpp")).toBeLessThan(order.indexOf("modelscope"));

    const demo = models.find((model) => model.file === "demo-Q4_K_M.gguf")!;
    expect(demo.name).toBe("Demo Model");
    expect(demo.quant).toBe("Q4_K_M");
    expect(demo.sourceRepo).toBe("org/demo");
    expect(demo.revision).toBe("main");
    expect(demo.license).toBe("mit");
    expect(demo.sha256).toBe("a".repeat(64));
    expect(demo.verified).toBe(true);
    expect(demo.sizeBytes).toBe(4096);
    expect(demo.persistent).toBe(false);
    expect(demo.hostPath).toBeNull();
    expect(demo.isMmproj).toBe(false);

    const mmproj = models.find((model) => model.file === "mmproj-f16.gguf")!;
    expect(mmproj.isMmproj).toBe(true);

    const plain = models.find((model) => model.file === "plain-model-Q8_0.gguf")!;
    expect(plain.name).toBe("plain-model-Q8_0");
    expect(plain.quant).toBe("Q8_0");
    expect(plain.sourceRepo).toBeNull();
    expect(plain.persistent).toBe(true);
    expect(plain.hostPath).toBe("C:/host/llama");
  });

  test("puts main GGUFs before mmproj files within a provider", () => {
    const models = scanModels({ folders, locationFor: hostOnly }).filter((model) => model.provider === "huggingface");
    expect(models.map((model) => model.isMmproj)).toEqual([false, true]);
  });

  test("respects maxDepth and maxFiles and ignores missing folders", () => {
    const shallow = scanModels({ folders, locationFor: hostOnly, maxDepth: 2 });
    expect(shallow.some((model) => model.file === "file.gguf")).toBe(false);
    const limited = scanModels({ folders, locationFor: hostOnly, maxFiles: 2 });
    expect(limited.length).toBeLessThanOrEqual(2);
    const missing = scanModels({
      folders: { huggingface: `${root}/nope`, ollama: "", llamacpp: `${root}/nope2`, modelscope: `${root}/nope3` },
      locationFor: hostOnly,
    });
    expect(missing).toEqual([]);
  });
});
