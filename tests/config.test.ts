import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConfigError,
  DEFAULT_LIMITS,
  applyConfigPatch,
  applyLimitsPatch,
  applySystemOverridesPatch,
  defaultConfig,
  defaultSystemOverrides,
  getConfig,
  getConfigPath,
  getDataDir,
  getDefaultProviderFolder,
  isPackagedExecutable,
  loadConfig,
  normalizeFolderPath,
  resetConfigCache,
  resetProviderFolder,
  sanitizeStoredConfig,
  setDefaultModelsDir,
  setProviderFolder,
  updateConfig,
  userDataDir,
  type AppConfig,
} from "../src/core/config.ts";

const originalDataDir = process.env.HYDRA_DATA_DIR;
let tempDir = "";

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "hydra-config-test-"));
  process.env.HYDRA_DATA_DIR = tempDir;
  resetConfigCache();
});

afterEach(() => {
  resetConfigCache();
  if (originalDataDir === undefined) delete process.env.HYDRA_DATA_DIR;
  else process.env.HYDRA_DATA_DIR = originalDataDir;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

function posixTemp(): string {
  return tempDir.replace(/\\/g, "/");
}

describe("config defaults and loading", () => {
  test("loadConfig returns defaults and creates the data folder", () => {
    const config = loadConfig();
    const dataDir = posixTemp();

    expect(getDataDir()).toBe(dataDir);
    expect(getConfigPath()).toBe(`${dataDir}/config.json`);
    expect(config.defaultModelsDir).toBe(dataDir);
    expect(config.folders).toEqual({
      huggingface: `${dataDir}/huggingface`,
      ollama: `${dataDir}/ollama`,
      llamacpp: `${dataDir}/llamacpp`,
      modelscope: `${dataDir}/modelscope`,
    });
    expect(getDefaultProviderFolder("huggingface", dataDir)).toBe(`${dataDir}/huggingface`);
    expect(config.limits).toEqual(DEFAULT_LIMITS);
    expect(config.maxParallel).toBe(3);
    expect(config.resumeOnLaunch).toBe(true);
    expect(config.systemOverrides).toEqual(defaultSystemOverrides());
    expect(config.providerOptions).toEqual({});
    expect(loadConfig().providerOptions).toEqual({});
  });

  test("packaged executable uses a per-user data folder; source keeps the local default", () => {
    expect(isPackagedExecutable("C:\\Users\\me\\AppData\\Local\\Programs\\HydraLLMStudio\\HydraLLMStudio.exe")).toBe(true);
    expect(isPackagedExecutable("/usr/local/bin/hydrallmstudio")).toBe(true);
    expect(isPackagedExecutable("C:\\Users\\me\\.bun\\bin\\bun.exe")).toBe(false);
    expect(userDataDir({ platform: "win32", env: { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" }, home: "C:\\Users\\me" })).toBe(
      "C:/Users/me/AppData/Local/HydraLLMStudio",
    );
    expect(userDataDir({ platform: "win32", env: {}, home: "C:\\Users\\me" })).toBe("C:/Users/me/AppData/Local/HydraLLMStudio");
    expect(userDataDir({ platform: "darwin", env: {}, home: "/Users/me" })).toBe("/Users/me/Library/Application Support/HydraLLMStudio");
    expect(userDataDir({ platform: "linux", env: { XDG_DATA_HOME: "/home/me/.data" }, home: "/home/me" })).toBe("/home/me/.data/hydrallmstudio");
    expect(userDataDir({ platform: "linux", env: {}, home: "/home/me" })).toBe("/home/me/.local/share/hydrallmstudio");
  });

  test("updateConfig saves atomically and survives a cache reset", () => {
    updateConfig({ limits: { unlimited: false, perDownloadMBps: 2 } });
    updateConfig({ maxParallel: 5, resumeOnLaunch: false });

    resetConfigCache();
    const reloaded = getConfig();
    expect(reloaded.limits.unlimited).toBe(false);
    expect(reloaded.limits.perDownloadMBps).toBe(2);
    expect(reloaded.limits.priorityMBps).toBe(4);
    expect(reloaded.maxParallel).toBe(5);
    expect(reloaded.resumeOnLaunch).toBe(false);

    const stored = JSON.parse(readFileSync(getConfigPath(), "utf8")) as AppConfig;
    expect(stored.maxParallel).toBe(5);
    expect(stored.limits.priorityMBps).toBe(4);

    const leftovers = readdirSync(tempDir).filter((name) => name.includes(".tmp-"));
    expect(leftovers).toEqual([]);
  });

  test("a corrupt config file is set aside and defaults are used", () => {
    loadConfig();
    writeFileSync(getConfigPath(), "{ this is not json", "utf8");
    resetConfigCache();

    const config = getConfig();
    expect(config.maxParallel).toBe(3);
    expect(config.limits).toEqual(DEFAULT_LIMITS);
    expect(readdirSync(tempDir).some((name) => name.startsWith("config.json.corrupt-"))).toBe(true);
  });

  test("unknown fields and bad stored values fall back safely", () => {
    loadConfig();
    writeFileSync(
      getConfigPath(),
      JSON.stringify({
        folders: { huggingface: "relative/path", ollama: 42 },
        limits: { unlimited: false, totalMBps: -5, perDownloadMBps: 7, priorityMBps: "fast" },
        maxParallel: 99,
        systemOverrides: { enabled: true, gpuName: "  RTX 4070  ", vramGB: 12, backend: "CUDA", bogus: true },
        providerOptions: { hfToken: "test-token" },
        somethingElse: true,
      }),
      "utf8",
    );
    resetConfigCache();

    const config = getConfig();
    const dataDir = posixTemp();
    expect(config.folders.huggingface).toBe(`${dataDir}/huggingface`);
    expect(config.folders.ollama).toBe(`${dataDir}/ollama`);
    expect(config.limits.unlimited).toBe(false);
    expect(config.limits.totalMBps).toBe(DEFAULT_LIMITS.totalMBps);
    expect(config.limits.perDownloadMBps).toBe(7);
    expect(config.limits.priorityMBps).toBe(DEFAULT_LIMITS.priorityMBps);
    expect(config.maxParallel).toBe(3);
    // A missing or bad resumeOnLaunch value falls back to the default (true).
    expect(config.resumeOnLaunch).toBe(true);
    expect(config.systemOverrides.enabled).toBe(true);
    expect(config.systemOverrides.gpuName).toBe("RTX 4070");
    expect(config.systemOverrides.vramGB).toBe(12);
    expect(config.systemOverrides.backend).toBe("cuda");
    expect(config.providerOptions).toEqual({ hfToken: "test-token" });
  });

  test("sanitizeStoredConfig handles non-object input", () => {
    const config = sanitizeStoredConfig("oops", "/data");
    expect(config.folders.huggingface).toBe("/data/huggingface");
    expect(config.defaultModelsDir).toBe("/data");
    expect(config.maxParallel).toBe(3);
    expect(config.resumeOnLaunch).toBe(true);
    expect(sanitizeStoredConfig({ resumeOnLaunch: false }, "/data").resumeOnLaunch).toBe(false);
    expect(sanitizeStoredConfig({ resumeOnLaunch: "yes" }, "/data").resumeOnLaunch).toBe(true);
  });

  test("sanitizeStoredConfig keeps a stored default models folder", () => {
    const dataDir = posixTemp();
    const custom = join(tempDir, "shared-models").replace(/\\/g, "/");
    const customOllama = join(tempDir, "custom-ollama").replace(/\\/g, "/");
    const config = sanitizeStoredConfig(
      { defaultModelsDir: custom, folders: { ollama: customOllama } },
      dataDir,
    );
    expect(config.defaultModelsDir).toBe(custom);
    expect(config.folders.huggingface).toBe(`${custom}/huggingface`);
    expect(config.folders.ollama).toBe(customOllama);
    expect(config.folders.llamacpp).toBe(`${custom}/llamacpp`);

    const bad = sanitizeStoredConfig({ defaultModelsDir: "relative/path" }, dataDir);
    expect(bad.defaultModelsDir).toBe(dataDir);
    expect(bad.folders.huggingface).toBe(`${dataDir}/huggingface`);
  });
});

describe("limits validation and the priority 2x rule", () => {
  test("priority follows 2x perDownload until it is set explicitly", () => {
    let limits = applyLimitsPatch(DEFAULT_LIMITS, { perDownloadMBps: 3 });
    expect(limits.priorityMBps).toBe(6);

    limits = applyLimitsPatch(limits, { perDownloadMBps: 4.5 });
    expect(limits.priorityMBps).toBe(9);

    // Explicit priority stays put when perDownload changes later.
    limits = applyLimitsPatch(limits, { priorityMBps: 25 });
    limits = applyLimitsPatch(limits, { perDownloadMBps: 2 });
    expect(limits.priorityMBps).toBe(25);

    // Both in one patch: explicit priority wins.
    const both = applyLimitsPatch(DEFAULT_LIMITS, { perDownloadMBps: 3, priorityMBps: 7 });
    expect(both.priorityMBps).toBe(7);
  });

  test("unlimited and totalMBps patch cleanly", () => {
    const limits = applyLimitsPatch(DEFAULT_LIMITS, { unlimited: false, totalMBps: 12.5 });
    expect(limits.unlimited).toBe(false);
    expect(limits.totalMBps).toBe(12.5);
    expect(limits.perDownloadMBps).toBe(DEFAULT_LIMITS.perDownloadMBps);
    expect(limits.priorityMBps).toBe(DEFAULT_LIMITS.priorityMBps);
  });

  test("rejects invalid limits", () => {
    expect(() => applyLimitsPatch(DEFAULT_LIMITS, null)).toThrow(ConfigError);
    expect(() => applyLimitsPatch(DEFAULT_LIMITS, { totalMBps: 0 })).toThrow(ConfigError);
    expect(() => applyLimitsPatch(DEFAULT_LIMITS, { totalMBps: -1 })).toThrow(ConfigError);
    expect(() => applyLimitsPatch(DEFAULT_LIMITS, { totalMBps: Number.NaN })).toThrow(ConfigError);
    expect(() => applyLimitsPatch(DEFAULT_LIMITS, { totalMBps: 100_001 })).toThrow(ConfigError);
    expect(() => applyLimitsPatch(DEFAULT_LIMITS, { totalMBps: "10" as unknown as number })).toThrow(ConfigError);
    expect(() => applyLimitsPatch(DEFAULT_LIMITS, { priorityMBps: 0 })).toThrow(ConfigError);
    expect(() => applyLimitsPatch(DEFAULT_LIMITS, { unlimited: "yes" as unknown as boolean })).toThrow(ConfigError);
    expect(() => applyLimitsPatch(DEFAULT_LIMITS, { bogus: 1 })).toThrow(ConfigError);
    expect(() => applyLimitsPatch(DEFAULT_LIMITS, { perDownloadMBps: 60_000 })).toThrow(ConfigError);
  });
});

describe("system overrides validation", () => {
  test("accepts valid overrides", () => {
    const overrides = applySystemOverridesPatch(defaultSystemOverrides(), {
      enabled: true,
      gpuName: "  NVIDIA GeForce RTX 4070 ",
      vramGB: 12.26,
      backend: "CUDA",
      hostRamGB: 32,
      hostOS: " Windows 11 ",
    });
    expect(overrides).toEqual({
      enabled: true,
      gpuName: "NVIDIA GeForce RTX 4070",
      vramGB: 12.3,
      backend: "cuda",
      hostRamGB: 32,
      hostOS: "Windows 11",
    });
  });

  test("rejects invalid overrides", () => {
    const base = defaultSystemOverrides();
    expect(() => applySystemOverridesPatch(base, [])).toThrow(ConfigError);
    expect(() => applySystemOverridesPatch(base, { enabled: 1 })).toThrow(ConfigError);
    expect(() => applySystemOverridesPatch(base, { gpuName: 5 })).toThrow(ConfigError);
    expect(() => applySystemOverridesPatch(base, { gpuName: "x".repeat(121) })).toThrow(ConfigError);
    expect(() => applySystemOverridesPatch(base, { vramGB: -1 })).toThrow(ConfigError);
    expect(() => applySystemOverridesPatch(base, { vramGB: 4097 })).toThrow(ConfigError);
    expect(() => applySystemOverridesPatch(base, { hostRamGB: "32" })).toThrow(ConfigError);
    expect(() => applySystemOverridesPatch(base, { backend: "opengl" })).toThrow(ConfigError);
    expect(() => applySystemOverridesPatch(base, { hostOS: "x".repeat(81) })).toThrow(ConfigError);
    expect(() => applySystemOverridesPatch(base, { unknown: true })).toThrow(ConfigError);
  });
});

describe("config patches", () => {
  test("applyConfigPatch does not mutate the current config", () => {
    const current: AppConfig = defaultConfig("/data");
    const snapshot = JSON.parse(JSON.stringify(current)) as AppConfig;

    const next = applyConfigPatch(current, {
      limits: { unlimited: false, perDownloadMBps: 1 },
      maxParallel: 4,
      resumeOnLaunch: false,
      systemOverrides: { enabled: true, hostRamGB: 16 },
    });

    expect(current).toEqual(snapshot);
    expect(next).not.toBe(current);
    expect(next.limits.perDownloadMBps).toBe(1);
    expect(next.limits.priorityMBps).toBe(2);
    expect(next.maxParallel).toBe(4);
    expect(next.resumeOnLaunch).toBe(false);
    expect(next.systemOverrides.hostRamGB).toBe(16);
    expect(next.systemOverrides.enabled).toBe(true);
  });

  test("rejects bad config patches", () => {
    const current = defaultConfig("/data");
    expect(() => applyConfigPatch(current, null)).toThrow(ConfigError);
    expect(() => applyConfigPatch(current, [])).toThrow(ConfigError);
    expect(() => applyConfigPatch(current, { folders: {} })).toThrow(ConfigError);
    expect(() => applyConfigPatch(current, { maxParallel: 0 })).toThrow(ConfigError);
    expect(() => applyConfigPatch(current, { maxParallel: 11 })).toThrow(ConfigError);
    expect(() => applyConfigPatch(current, { maxParallel: 2.5 })).toThrow(ConfigError);
    expect(() => applyConfigPatch(current, { maxParallel: "3" })).toThrow(ConfigError);
    expect(() => applyConfigPatch(current, { limits: "fast" })).toThrow(ConfigError);
    expect(() => applyConfigPatch(current, { resumeOnLaunch: "true" })).toThrow(ConfigError);
    expect(() => applyConfigPatch(current, { defaultModelsDir: "/models" })).toThrow(ConfigError);
  });
});

describe("provider folders", () => {
  test("setProviderFolder and resetProviderFolder persist", () => {
    const custom = join(tempDir, "my-models", "llama").replace(/\\/g, "/");
    const saved = setProviderFolder("llamacpp", custom);
    expect(saved.folders.llamacpp).toBe(custom);

    resetConfigCache();
    expect(getConfig().folders.llamacpp).toBe(custom);

    const reset = resetProviderFolder("llamacpp");
    expect(reset.folders.llamacpp).toBe(`${posixTemp()}/llamacpp`);
    resetConfigCache();
    expect(getConfig().folders.llamacpp).toBe(`${posixTemp()}/llamacpp`);
  });

  test("setDefaultModelsDir moves default folders and keeps custom ones", () => {
    const base = join(tempDir, "models-root").replace(/\\/g, "/");
    const custom = join(tempDir, "custom-llama").replace(/\\/g, "/");
    setProviderFolder("llamacpp", custom);

    const saved = setDefaultModelsDir(base);
    expect(saved.defaultModelsDir).toBe(base);
    expect(saved.folders.huggingface).toBe(`${base}/huggingface`);
    expect(saved.folders.ollama).toBe(`${base}/ollama`);
    expect(saved.folders.modelscope).toBe(`${base}/modelscope`);
    expect(saved.folders.llamacpp).toBe(custom);

    resetConfigCache();
    expect(getConfig().defaultModelsDir).toBe(base);

    // Resetting a provider folder goes to its default under the chosen base.
    expect(resetProviderFolder("llamacpp").folders.llamacpp).toBe(`${base}/llamacpp`);

    // Moving the base back leaves custom folders alone.
    setProviderFolder("llamacpp", custom);
    const back = setDefaultModelsDir(posixTemp());
    expect(back.defaultModelsDir).toBe(posixTemp());
    expect(back.folders.huggingface).toBe(`${posixTemp()}/huggingface`);
    expect(back.folders.llamacpp).toBe(custom);
  });

  test("rejects bad provider ids and paths", () => {
    expect(() => setDefaultModelsDir("relative/folder")).toThrow(ConfigError);
    expect(() => setDefaultModelsDir("/tmp/a/../b")).toThrow(ConfigError);
    expect(() => setProviderFolder("bogus", "/tmp/x")).toThrow(ConfigError);
    expect(() => resetProviderFolder("bogus")).toThrow(ConfigError);
    expect(() => setProviderFolder("ollama", "relative/folder")).toThrow(ConfigError);
    expect(() => setProviderFolder("ollama", "")).toThrow(ConfigError);
    expect(() => setProviderFolder("ollama", "/tmp/a/../b")).toThrow(ConfigError);
  });

  test("normalizeFolderPath cleans absolute paths", () => {
    const clean = normalizeFolderPath(`${tempDir}${process.platform === "win32" ? "\\" : "/"}models${process.platform === "win32" ? "\\" : "/"}`);
    expect(clean).toBe(`${posixTemp()}/models`);
    expect(clean.endsWith("/")).toBe(false);
    expect(clean.includes("\\")).toBe(false);

    if (process.platform === "win32") {
      expect(normalizeFolderPath("C:\\Users\\me\\models\\")).toBe("C:/Users/me/models");
      expect(normalizeFolderPath("C:/")).toBe("C:/");
    }
  });
});
