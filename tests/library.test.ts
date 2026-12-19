import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { defaultConfig, resetConfigCache } from "../src/core/config.ts";
import { LibraryError, buildLibrary, deleteLibraryFile } from "../src/library/local.ts";
import type { ScannedModel } from "../src/harness/scan.ts";
import type { OllamaModel } from "../src/providers/ollama.ts";

const originalEnv = { HYDRA_DATA_DIR: process.env.HYDRA_DATA_DIR };

let tempDir = "";
let routeServer: ReturnType<typeof Bun.serve>;
let baseUrl = "";

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "hydra-library-")).replace(/\\/g, "/");
  process.env.HYDRA_DATA_DIR = tempDir;
  resetConfigCache();
  routeServer = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: createApp() });
  baseUrl = `http://127.0.0.1:${routeServer.port}`;
});

afterAll(() => {
  routeServer.stop(true);
  resetConfigCache();
  if (originalEnv.HYDRA_DATA_DIR === undefined) delete process.env.HYDRA_DATA_DIR;
  else process.env.HYDRA_DATA_DIR = originalEnv.HYDRA_DATA_DIR;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

function makeModel(path: string, overrides: Partial<ScannedModel> = {}): ScannedModel {
  const file = path.split("/").pop() ?? path;
  return {
    key: `llamacpp:${path}`,
    name: file,
    file,
    provider: "llamacpp",
    quant: "Q4_K_M",
    sizeBytes: 2048,
    path,
    hostPath: null,
    persistent: true,
    isMmproj: false,
    sourceRepo: null,
    revision: null,
    license: null,
    sha256: null,
    verified: null,
    modifiedAt: null,
    ...overrides,
  };
}

function ollamaModel(name: string, sizeBytes: number): OllamaModel {
  return {
    name,
    sizeBytes,
    modifiedAt: "2026-01-02T03:04:05.000Z",
    digest: "abc",
    details: { family: "qwen3", parameterSize: "8.2B", quantizationLevel: "Q4_K_M" },
  };
}

describe("local library snapshot", () => {
  test("combines GGUF files, Ollama models, folders and totals", async () => {
    const config = defaultConfig(tempDir);
    const modelPath = `${tempDir}/llamacpp/qwen3-8b-Q4_K_M.gguf`;
    mkdirSync(`${tempDir}/llamacpp`, { recursive: true });
    writeFileSync(modelPath, "gguf-bytes");
    const model = makeModel(modelPath, {
      name: "qwen3-8b",
      sizeBytes: statSync(modelPath).size,
      sourceRepo: "Qwen/Qwen3-8B-GGUF",
      revision: "main",
      sha256: "f".repeat(64),
      verified: true,
    });
    const snapshot = await buildLibrary({
      config,
      scan: () => [model],
      listOllama: async () => [ollamaModel("qwen3:8b", 1000), ollamaModel("llama3.2:3b", 500)],
      inUseKey: model.key,
    });

    expect(snapshot.files).toHaveLength(1);
    expect(snapshot.files[0]!.inUse).toBe(true);
    expect(snapshot.ollama.reachable).toBe(true);
    expect(snapshot.ollama.models).toHaveLength(2);
    expect(snapshot.ollama.totalBytes).toBe(1500);
    expect(snapshot.totals).toEqual({
      fileCount: 1,
      fileBytes: model.sizeBytes,
      ollamaCount: 2,
      ollamaBytes: 1500,
      totalBytes: model.sizeBytes + 1500,
    });

    expect(snapshot.folders.map((folder) => folder.provider)).toEqual(["huggingface", "ollama", "llamacpp", "modelscope"]);
    const llamacpp = snapshot.folders.find((folder) => folder.provider === "llamacpp")!;
    expect(llamacpp.exists).toBe(true);
    expect(llamacpp.fileCount).toBe(1);
    expect(llamacpp.totalBytes).toBe(model.sizeBytes);
    expect(llamacpp.totalGB).toBeGreaterThan(0);
    expect(llamacpp.freeGB).toBeGreaterThanOrEqual(0);
    const hf = snapshot.folders.find((folder) => folder.provider === "huggingface")!;
    expect(hf.exists).toBe(false);
    expect(hf.fileCount).toBe(0);
  });

  test("reports an unreachable Ollama server without failing", async () => {
    const config = defaultConfig(tempDir);
    const snapshot = await buildLibrary({
      config,
      scan: () => [],
      listOllama: async () => {
        throw new Error("connect ECONNREFUSED");
      },
      inUseKey: null,
    });
    expect(snapshot.ollama.reachable).toBe(false);
    expect(snapshot.ollama.error).toContain("ECONNREFUSED");
    expect(snapshot.ollama.models).toEqual([]);
    expect(snapshot.totals.totalBytes).toBe(0);
  });
});

describe("local library delete", () => {
  test("deletes a scanned file and reports freed bytes", () => {
    const path = `${tempDir}/llamacpp/delete-me.gguf`;
    mkdirSync(`${tempDir}/llamacpp`, { recursive: true });
    writeFileSync(path, "1234567890");
    const model = makeModel(path, { sizeBytes: 10 });
    const result = deleteLibraryFile(model.key, { scan: () => [model], inUseKey: null });
    expect(result.ok).toBe(true);
    expect(result.name).toBe("delete-me.gguf");
    expect(result.freedBytes).toBe(10);
    expect(existsSync(path)).toBe(false);

    let again: unknown = null;
    try {
      deleteLibraryFile(model.key, { scan: () => [model], inUseKey: null });
    } catch (error) {
      again = error;
    }
    expect(again).toBeInstanceOf(LibraryError);
    expect((again as LibraryError).status).toBe(404);
  });

  test("only deletes keys from the server scan and refuses models in use", () => {
    const path = `${tempDir}/llamacpp/in-use.gguf`;
    writeFileSync(path, "abc");
    const model = makeModel(path, { sizeBytes: 3 });

    let unknown: unknown = null;
    try {
      deleteLibraryFile("llamacpp:/etc/passwd", { scan: () => [model], inUseKey: null });
    } catch (error) {
      unknown = error;
    }
    expect(unknown).toBeInstanceOf(LibraryError);
    expect((unknown as LibraryError).status).toBe(404);

    let inUse: unknown = null;
    try {
      deleteLibraryFile(model.key, { scan: () => [model], inUseKey: model.key });
    } catch (error) {
      inUse = error;
    }
    expect(inUse).toBeInstanceOf(LibraryError);
    expect((inUse as LibraryError).status).toBe(409);
    expect((inUse as LibraryError).message).toContain("Stop llama-server");
    expect(existsSync(path)).toBe(true);

    let empty: unknown = null;
    try {
      deleteLibraryFile("   ", { scan: () => [model], inUseKey: null });
    } catch (error) {
      empty = error;
    }
    expect(empty).toBeInstanceOf(LibraryError);
    expect((empty as LibraryError).status).toBe(400);
  });

  test("DELETE /api/library/files validates input and refuses unknown keys", async () => {
    const post = (body: unknown) =>
      fetch(`${baseUrl}/api/library/files`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

    expect((await post({})).status).toBe(400);
    expect((await post({ key: "nope" })).status).toBe(404);
    expect((await post({ key: "nope", extra: 1 })).status).toBe(400);
  });
});
