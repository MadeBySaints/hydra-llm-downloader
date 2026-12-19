import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig, defaultSystemOverrides, resetConfigCache, type SystemOverrides } from "../src/core/config.ts";
import {
  applyOverrides,
  parseCpuMax,
  parseCpuV1,
  parseMemoryMax,
  parseNvidiaSmi,
  probeSystem,
  type SystemInfo,
} from "../src/system/probe.ts";

const originalDataDir = process.env.HYDRA_DATA_DIR;
const originalInDocker = process.env.HYDRA_IN_DOCKER;
const originalHostOS = process.env.HYDRA_HOST_OS;
let tempDir = "";

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "hydra-probe-test-"));
  process.env.HYDRA_DATA_DIR = tempDir;
  process.env.HYDRA_IN_DOCKER = "0";
  delete process.env.HYDRA_HOST_OS;
});

afterEach(() => {
  resetConfigCache();
  if (originalDataDir === undefined) delete process.env.HYDRA_DATA_DIR;
  else process.env.HYDRA_DATA_DIR = originalDataDir;
  if (originalInDocker === undefined) delete process.env.HYDRA_IN_DOCKER;
  else process.env.HYDRA_IN_DOCKER = originalInDocker;
  if (originalHostOS === undefined) delete process.env.HYDRA_HOST_OS;
  else process.env.HYDRA_HOST_OS = originalHostOS;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

function measuredFixture(): SystemInfo {
  return {
    inDocker: true,
    hostOS: "",
    os: "linux",
    arch: "x64",
    cpu: { model: "Test CPU", cores: 4, cgroupLimited: true },
    ram: { totalGB: 8, cgroupLimited: true, source: "cgroup" },
    gpus: [{ name: "RTX 3060", vramGB: 12, backend: "cuda", source: "measured" }],
    disk: { path: "/data", freeGB: 100, totalGB: 500 },
    disks: [{ path: "/data", label: "/data", freeGB: 100, totalGB: 500, usedGB: 400 }],
    overridesApplied: [],
  };
}

describe("cgroup parsers", () => {
  test("parseCpuMax handles v2 values", () => {
    expect(parseCpuMax("200000 100000")).toBe(2);
    expect(parseCpuMax("150000 100000")).toBe(1.5);
    expect(parseCpuMax("max 100000")).toBeNull();
    expect(parseCpuMax("max")).toBeNull();
    expect(parseCpuMax("0 100000")).toBeNull();
    expect(parseCpuMax("abc 100000")).toBeNull();
    expect(parseCpuMax("100000 0")).toBeNull();
    expect(parseCpuMax("")).toBeNull();
    expect(parseCpuMax(null)).toBeNull();
  });

  test("parseCpuV1 handles quota and period", () => {
    expect(parseCpuV1("200000", "100000")).toBe(2);
    expect(parseCpuV1("400000", "100000")).toBe(4);
    expect(parseCpuV1("-1", "100000")).toBeNull();
    expect(parseCpuV1("max", "100000")).toBeNull();
    expect(parseCpuV1("100000", null)).toBeNull();
    expect(parseCpuV1("", "100000")).toBeNull();
  });

  test("parseMemoryMax handles v2 and v1 values", () => {
    expect(parseMemoryMax("536870912")).toBe(536870912);
    expect(parseMemoryMax("max")).toBeNull();
    // cgroup v1 reports "unlimited" as a huge number that is not a safe integer.
    expect(parseMemoryMax("9223372036854771712")).toBeNull();
    expect(parseMemoryMax("-1")).toBeNull();
    expect(parseMemoryMax("12.5")).toBeNull();
    expect(parseMemoryMax("")).toBeNull();
    expect(parseMemoryMax(undefined)).toBeNull();
  });
});

describe("parseNvidiaSmi", () => {
  test("parses one or more GPUs", () => {
    const gpus = parseNvidiaSmi("NVIDIA GeForce RTX 4070, 12282\nNVIDIA A10, 24576\n");
    expect(gpus).toEqual([
      { name: "NVIDIA GeForce RTX 4070", vramGB: 12, backend: "cuda", source: "measured" },
      { name: "NVIDIA A10", vramGB: 24, backend: "cuda", source: "measured" },
    ]);
  });

  test("skips junk lines and handles empty output", () => {
    expect(parseNvidiaSmi("")).toEqual([]);
    expect(parseNvidiaSmi(null)).toEqual([]);
    expect(parseNvidiaSmi("no comma here\nNVIDIA L4, [N/A]\nNVIDIA T4, 15360")).toEqual([
      { name: "NVIDIA T4", vramGB: 15, backend: "cuda", source: "measured" },
    ]);
  });
});

describe("applyOverrides", () => {
  test("returns measured values unchanged when disabled or missing", () => {
    const measured = measuredFixture();
    expect(applyOverrides(measured, undefined).overridesApplied).toEqual([]);
    expect(applyOverrides(measured, { ...defaultSystemOverrides(), gpuName: "RTX 4090", vramGB: 24 })).toEqual({
      ...measured,
      overridesApplied: [],
    });
  });

  test("applies full manual overrides", () => {
    const measured = measuredFixture();
    const overrides: SystemOverrides = {
      enabled: true,
      gpuName: "RTX 4090",
      vramGB: 24,
      backend: "cuda",
      hostRamGB: 64,
      hostOS: "Windows 11",
    };
    const result = applyOverrides(measured, overrides);

    expect(result.overridesApplied).toEqual(["gpu", "ram", "hostOS"]);
    expect(result.gpus).toEqual([{ name: "RTX 4090", vramGB: 24, backend: "cuda", source: "manual" }]);
    expect(result.ram).toEqual({ totalGB: 64, cgroupLimited: false, source: "manual" });
    expect(result.hostOS).toBe("Windows 11");
    // measured values are not mutated
    expect(measured.gpus[0]?.name).toBe("RTX 3060");
    expect(measured.ram.totalGB).toBe(8);
  });

  test("applies partial overrides only", () => {
    const measured = measuredFixture();
    const result = applyOverrides(measured, {
      enabled: true,
      gpuName: "",
      vramGB: 0,
      backend: "",
      hostRamGB: 32,
      hostOS: "",
    });
    expect(result.overridesApplied).toEqual(["ram"]);
    expect(result.ram.totalGB).toBe(32);
    expect(result.ram.source).toBe("manual");
    expect(result.gpus).toEqual(measured.gpus);
    expect(result.hostOS).toBe("");
  });

  test("manual GPU without backend defaults to cpu", () => {
    const result = applyOverrides(measuredFixture(), {
      enabled: true,
      gpuName: "Some GPU",
      vramGB: 8,
      backend: "",
      hostRamGB: 0,
      hostOS: "",
    });
    expect(result.gpus[0]?.backend).toBe("cpu");
    expect(result.overridesApplied).toEqual(["gpu"]);
  });
});

describe("probeSystem", () => {
  test("measures the local machine without crashing", async () => {
    const config = defaultConfig(tempDir.replace(/\\/g, "/"));
    const info = await probeSystem(config);

    expect(info.inDocker).toBe(false);
    expect(info.os).toBe(process.platform);
    expect(info.arch).toBe(process.arch);
    expect(info.cpu.model.length).toBeGreaterThan(0);
    expect(info.cpu.cores).toBeGreaterThanOrEqual(1);
    expect(info.ram.totalGB).toBeGreaterThan(0);
    expect(info.ram.source === "host" || info.ram.source === "cgroup").toBe(true);
    expect(Array.isArray(info.gpus)).toBe(true);
    expect(info.disk.path).toBe(config.folders.huggingface ? tempDir.replace(/\\/g, "/") : "");
    expect(info.disk.totalGB).toBeGreaterThan(0);
    expect(info.disk.freeGB).toBeGreaterThanOrEqual(0);
    expect(info.overridesApplied).toEqual([]);
    expect(info.hostOS.length).toBeGreaterThan(0);
  });

  test("uses manual overrides when enabled", async () => {
    const config = defaultConfig(tempDir.replace(/\\/g, "/"));
    config.systemOverrides = {
      enabled: true,
      gpuName: "RTX 4070",
      vramGB: 12,
      backend: "cuda",
      hostRamGB: 48,
      hostOS: "Test OS",
    };
    const info = await probeSystem(config);

    expect(info.overridesApplied).toEqual(["gpu", "ram", "hostOS"]);
    expect(info.ram).toEqual({ totalGB: 48, cgroupLimited: false, source: "manual" });
    expect(info.hostOS).toBe("Test OS");
    expect(info.gpus).toEqual([{ name: "RTX 4070", vramGB: 12, backend: "cuda", source: "manual" }]);
    expect(info.cpu.cores).toBeGreaterThanOrEqual(1);
  });
});
