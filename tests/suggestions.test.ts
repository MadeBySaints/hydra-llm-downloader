import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { resetConfigCache } from "../src/core/config.ts";
import type { SystemInfo } from "../src/system/probe.ts";
import {
  GIB,
  MODEL_CATALOG,
  rateFit,
  recommendModels,
  usableMemory,
} from "../src/system/recommend.ts";

function system(overrides: Partial<SystemInfo> = {}): SystemInfo {
  return {
    inDocker: false,
    hostOS: "Windows 11",
    os: "win32",
    arch: "x64",
    cpu: { model: "Test CPU", cores: 8, cgroupLimited: false },
    ram: { totalGB: 16, cgroupLimited: false, source: "host" },
    gpus: [],
    disk: { path: "C:/data", freeGB: 100, totalGB: 500 },
    disks: [{ path: "C:/", label: "C:", freeGB: 100, totalGB: 500, usedGB: 400 }],
    overridesApplied: [],
    ...overrides,
  };
}

describe("fit scoring", () => {
  test("usableMemory prefers a usable GPU, else RAM", () => {
    const withGpu = system({
      gpus: [{ name: "Test GPU", vramGB: 12, backend: "cuda", source: "measured" }],
    });
    expect(usableMemory(withGpu)).toEqual({ memoryGB: 12, source: "gpu", label: "Test GPU (12 GB VRAM)" });

    const cpuBackend = system({
      gpus: [{ name: "Manual GPU", vramGB: 12, backend: "cpu", source: "manual" }],
    });
    expect(usableMemory(cpuBackend).source).toBe("ram");
    expect(usableMemory(cpuBackend).memoryGB).toBe(16);

    expect(usableMemory(system()).source).toBe("ram");
  });

  test("rateFit applies the 60 / 90 / 100 percent thresholds", () => {
    const memoryGB = 10;
    const sizeForPercent = (percent: number): number => ((percent / 100) * memoryGB * GIB) / 1.1;

    const great = rateFit(sizeForPercent(60), memoryGB, 100);
    expect(great.rating).toBe("great");
    expect(great.ratingLabel).toBe("Great");
    expect(great.percentOfMemory).toBe(60);
    expect(great.memoryNeededGB).toBe(6);

    const fits = rateFit(sizeForPercent(90), memoryGB, 100);
    expect(fits.rating).toBe("fits");
    expect(fits.ratingLabel).toBe("Fits");
    expect(fits.percentOfMemory).toBe(90);

    const above90 = rateFit(sizeForPercent(90.5), memoryGB, 100);
    expect(above90.rating).toBe("tight");

    const tight = rateFit(sizeForPercent(100), memoryGB, 100);
    expect(tight.rating).toBe("tight");
    expect(tight.ratingLabel).toBe("Tight");

    const tooLarge = rateFit(sizeForPercent(100.5), memoryGB, 100);
    expect(tooLarge.rating).toBe("too-large");
    expect(tooLarge.ratingLabel).toBe("Too large");
  });

  test("rateFit marks too little disk and unknown memory as too large", () => {
    const diskShort = rateFit(5 * GIB, 24, 2);
    expect(diskShort.diskShort).toBe(true);
    expect(diskShort.rating).toBe("too-large");

    const unknownDisk = rateFit(5 * GIB, 24, 0);
    expect(unknownDisk.diskShort).toBe(false);
    expect(unknownDisk.rating).toBe("great");

    const unknownMemory = rateFit(5 * GIB, 0, 100);
    expect(unknownMemory.percentOfMemory).toBeNull();
    expect(unknownMemory.rating).toBe("too-large");
  });
});

describe("catalog and recommendations", () => {
  test("catalog entries are unique, complete and GGUF only", () => {
    expect(MODEL_CATALOG.length).toBeGreaterThanOrEqual(10);
    const ids = new Set(MODEL_CATALOG.map((model) => model.id));
    const repos = new Set(MODEL_CATALOG.map((model) => model.repo));
    expect(ids.size).toBe(MODEL_CATALOG.length);
    expect(repos.size).toBe(MODEL_CATALOG.length);
    for (const model of MODEL_CATALOG) {
      expect(model.repo).toMatch(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/);
      expect(model.files.length).toBeGreaterThanOrEqual(1);
      for (const file of model.files) expect(file.toLowerCase().endsWith(".gguf")).toBe(true);
      expect(model.sizeBytes).toBeGreaterThan(0);
      expect(model.license.length).toBeGreaterThan(0);
    }
    const qwen4 = MODEL_CATALOG.find((model) => model.id === "qwen4-35b-a3b")!;
    expect(qwen4.sizeBytes).toBe(35_184_587_040);
    expect(qwen4.files).toHaveLength(2);
  });

  test("recommendModels scores against GPU VRAM and sorts best matches first", () => {
    const result = recommendModels(
      system({
        gpus: [{ name: "RTX Test", vramGB: 8, backend: "cuda", source: "measured" }],
        disk: { path: "C:/data", freeGB: 200, totalGB: 500 },
      }),
    );
    expect(result.system.memorySource).toBe("gpu");
    expect(result.system.usableMemoryGB).toBe(8);
    expect(result.suggestions).toHaveLength(MODEL_CATALOG.length);

    const byId = new Map(result.suggestions.map((item) => [item.id, item]));
    expect(byId.get("smollm2-360m")!.rating).toBe("great");
    // 4.92 GB * 1.1 = 5.04 GiB needed -> 63.0% of 8 GB.
    expect(byId.get("llama-3.1-8b")!.rating).toBe("fits");
    expect(byId.get("llama-3.1-8b")!.percentOfMemory).toBe(63);
    // 7.12 GB * 1.1 = 7.30 GiB needed -> 91.2% of 8 GB.
    expect(byId.get("gemma-4-12b")!.rating).toBe("tight");
    expect(byId.get("gpt-oss-20b")!.rating).toBe("too-large");
    expect(byId.get("llama-3.3-70b")!.rating).toBe("too-large");

    const rank = { great: 0, fits: 1, tight: 2, "too-large": 3 } as const;
    for (let index = 1; index < result.suggestions.length; index++) {
      const previous = result.suggestions[index - 1]!;
      const current = result.suggestions[index]!;
      expect(rank[previous.rating]).toBeLessThanOrEqual(rank[current.rating]);
      if (previous.rating === current.rating) {
        if (current.rating === "too-large") expect(previous.sizeBytes).toBeLessThanOrEqual(current.sizeBytes);
        else expect(previous.sizeBytes).toBeGreaterThanOrEqual(current.sizeBytes);
      }
    }
    expect(result.suggestions[0]!.rating).toBe("great");
  });

  test("recommendModels uses RAM when there is no usable GPU and flags small disks", () => {
    const onRam = recommendModels(system({ gpus: [], ram: { totalGB: 32, cgroupLimited: false, source: "manual" } }));
    expect(onRam.system.memorySource).toBe("ram");
    expect(onRam.system.usableMemoryGB).toBe(32);
    expect(onRam.suggestions[0]!.rating).toBe("great");
    // Llama 3.3 70B: 42.5 GB * 1.1 = 46.8 GB -> 146% of 32 GB RAM.
    const llama70 = onRam.suggestions.find((item) => item.id === "llama-3.3-70b")!;
    expect(llama70.rating).toBe("too-large");

    const tinyDisk = recommendModels(
      system({
        gpus: [{ name: "RTX Test", vramGB: 24, backend: "cuda", source: "measured" }],
        disk: { path: "C:/data", freeGB: 1, totalGB: 100 },
      }),
    );
    const llama8 = tinyDisk.suggestions.find((item) => item.id === "llama-3.1-8b")!;
    expect(llama8.diskShort).toBe(true);
    expect(llama8.rating).toBe("too-large");
    const smol = tinyDisk.suggestions.find((item) => item.id === "smollm2-360m")!;
    expect(smol.diskShort).toBe(false);
    expect(smol.rating).toBe("great");
  });
});

describe("GET /api/suggestions", () => {
  const originalEnv = {
    HYDRA_DATA_DIR: process.env.HYDRA_DATA_DIR,
    HYDRA_IN_DOCKER: process.env.HYDRA_IN_DOCKER,
    HYDRA_MOUNTS: process.env.HYDRA_MOUNTS,
    HYDRA_HOST_OS: process.env.HYDRA_HOST_OS,
  };
  let tempDir = "";
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl = "";

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), "hydra-suggestions-test-"));
    process.env.HYDRA_DATA_DIR = tempDir;
    process.env.HYDRA_IN_DOCKER = "0";
    delete process.env.HYDRA_MOUNTS;
    resetConfigCache();
    server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: createApp() });
    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
    resetConfigCache();
    for (const key of Object.keys(originalEnv) as Array<keyof typeof originalEnv>) {
      const value = originalEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  });

  test("returns suggestions and uses manual system overrides", async () => {
    const first = await fetch(`${baseUrl}/api/suggestions`);
    expect(first.status).toBe(200);
    const initial = (await first.json()) as any;
    expect(initial.system.usableMemoryGB).toBeGreaterThan(0);
    expect(["gpu", "ram"]).toContain(initial.system.memorySource);
    expect(initial.suggestions).toHaveLength(MODEL_CATALOG.length);
    for (const item of initial.suggestions) {
      expect(typeof item.rating).toBe("string");
      expect(typeof item.ratingLabel).toBe("string");
      expect(Array.isArray(item.files)).toBe(true);
      expect(item.sizeGB).toBeGreaterThan(0);
    }

    const patch = await fetch(`${baseUrl}/api/config`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemOverrides: {
          enabled: true,
          gpuName: "Test GPU 24GB",
          vramGB: 24,
          backend: "cuda",
          hostRamGB: 0,
          hostOS: "",
        },
      }),
    });
    expect(patch.status).toBe(200);

    const second = await fetch(`${baseUrl}/api/suggestions`);
    const overridden = (await second.json()) as any;
    expect(overridden.system.usableMemoryGB).toBe(24);
    expect(overridden.system.memorySource).toBe("gpu");
    expect(overridden.system.memoryLabel).toContain("Test GPU 24GB");
    expect(overridden.system.overridesApplied).toContain("gpu");
    const llama70 = overridden.suggestions.find((item: any) => item.id === "llama-3.3-70b");
    expect(llama70.rating).toBe("too-large");
    // Qwen 27B: 16.56 GB * 1.1 = 17.0 GiB -> 70.7% of 24 GB -> Fits.
    const qwen = overridden.suggestions.find((item: any) => item.id === "qwen3.8-27b");
    expect(qwen.rating).toBe("fits");
  });
});
