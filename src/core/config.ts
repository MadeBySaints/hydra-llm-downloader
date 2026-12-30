import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

export const PROVIDER_IDS = ["huggingface", "ollama", "llamacpp", "modelscope"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  huggingface: "Hugging Face",
  ollama: "Ollama",
  llamacpp: "llama.cpp",
  modelscope: "ModelScope",
};

export const GPU_BACKENDS = ["cuda", "rocm", "metal", "vulkan", "cpu"] as const;
export type GpuBackend = (typeof GPU_BACKENDS)[number] | "";

export interface Limits {
  /** When true, no bandwidth limit is applied to any download. */
  unlimited: boolean;
  /** Total MB/s across all running downloads. */
  totalMBps: number;
  /** MB/s for each normal download. */
  perDownloadMBps: number;
  /** MB/s for each priority download. Defaults to 2x perDownloadMBps. */
  priorityMBps: number;
}

export interface SystemOverrides {
  enabled: boolean;
  gpuName: string;
  vramGB: number;
  backend: GpuBackend;
  hostRamGB: number;
  hostOS: string;
}

export interface AppConfig {
  /** Base folder for provider folders that use the default path. */
  defaultModelsDir: string;
  folders: Record<ProviderId, string>;
  limits: Limits;
  maxParallel: number;
  /** Resume downloads that were interrupted by a close or crash on the next launch. */
  resumeOnLaunch: boolean;
  systemOverrides: SystemOverrides;
  providerOptions: Record<string, unknown>;
}

export const DEFAULT_LIMITS: Limits = {
  unlimited: true,
  totalMBps: 10,
  perDownloadMBps: 5,
  priorityMBps: 10,
};

export const DEFAULT_MAX_PARALLEL = 3;
export const MIN_PARALLEL = 1;
export const MAX_PARALLEL = 10;
export const MAX_MBPS = 100_000;
export const MAX_MEMORY_GB = 4096;

export class ConfigError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

export function toPosixPath(value: string): string {
  return value.replace(/\\/g, "/");
}

export function joinPosix(dir: string, name: string): string {
  return dir.endsWith("/") ? `${dir}${name}` : `${dir}/${name}`;
}

/**
 * Validate and normalize a user supplied folder path. Stored paths use forward
 * slashes on every OS (Windows accepts them) and have no trailing slash.
 */
export function normalizeFolderPath(input: string): string {
  if (typeof input !== "string") throw new ConfigError("Folder path must be a string.");
  const trimmed = input.trim();
  if (!trimmed) throw new ConfigError("Folder path must not be empty.");
  if (trimmed.includes("\0")) throw new ConfigError("Folder path contains an invalid character.");
  if (!isAbsolute(trimmed)) throw new ConfigError("Folder path must be an absolute path.");
  const parts = trimmed.split(/[\\/]+/);
  if (parts.includes("..")) throw new ConfigError("Folder path must not contain '..'.");
  let out = toPosixPath(resolve(trimmed)).replace(/\/+$/, "");
  if (out === "") out = "/";
  if (/^[A-Za-z]:$/.test(out)) out += "/";
  return out;
}

/** True when the running file is the packaged Hydra LLM Studio exe/binary. */
export function isPackagedExecutable(execPath: string = process.execPath): boolean {
  const base = String(execPath || "").replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
  return base === "hydrallmstudio.exe" || base === "hydrallmstudio";
}

function cleanAbsolute(label: string): string {
  let out = toPosixPath(label.trim()).replace(/\/+$/, "");
  if (out === "") out = "/";
  if (/^[A-Za-z]:$/.test(out)) out += "/";
  return out;
}

/**
 * Per-user data folder for the packaged app, so the install folder stays
 * read-only and updates do not touch user data.
 */
export function userDataDir(
  options: { platform?: NodeJS.Platform; env?: Record<string, string | undefined>; home?: string } = {},
): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  if (platform === "win32") {
    const local = env.LOCALAPPDATA?.trim();
    const base = local ? cleanAbsolute(local) : joinPosix(cleanAbsolute(home), "AppData/Local");
    return joinPosix(base, "HydraLLMStudio");
  }
  if (platform === "darwin") {
    return joinPosix(cleanAbsolute(home), "Library/Application Support/HydraLLMStudio");
  }
  const xdg = env.XDG_DATA_HOME?.trim();
  const base = xdg ? cleanAbsolute(xdg) : joinPosix(cleanAbsolute(home), ".local/share");
  return joinPosix(base, "hydrallmstudio");
}

export function getDataDir(): string {
  const raw = process.env.HYDRA_DATA_DIR?.trim();
  if (raw && raw.length > 0) return toPosixPath(resolve(raw));
  if (isPackagedExecutable()) return userDataDir();
  return toPosixPath(resolve("./hydrallmstudio-data"));
}

export function getConfigPath(): string {
  return joinPosix(getDataDir(), "config.json");
}

export function getDefaultProviderFolder(provider: ProviderId, baseDir: string = getDataDir()): string {
  return joinPosix(baseDir, provider);
}

export function defaultFolders(baseDir: string = getDataDir()): Record<ProviderId, string> {
  const folders = {} as Record<ProviderId, string>;
  for (const id of PROVIDER_IDS) folders[id] = getDefaultProviderFolder(id, baseDir);
  return folders;
}

export function defaultConfig(dataDir: string = getDataDir()): AppConfig {
  return {
    defaultModelsDir: dataDir,
    folders: defaultFolders(dataDir),
    limits: { ...DEFAULT_LIMITS },
    maxParallel: DEFAULT_MAX_PARALLEL,
    resumeOnLaunch: true,
    systemOverrides: defaultSystemOverrides(),
    providerOptions: {},
  };
}

export function defaultSystemOverrides(): SystemOverrides {
  return { enabled: false, gpuName: "", vramGB: 0, backend: "", hostRamGB: 0, hostOS: "" };
}

// ---------------------------------------------------------------------------
// Validation helpers (pure)
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function roundRate(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function roundGB(value: number): number {
  return Math.round(value * 10) / 10;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assertRate(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new ConfigError(`${field} must be a number.`);
  if (value <= 0 || value > MAX_MBPS) throw new ConfigError(`${field} must be greater than 0 and at most ${MAX_MBPS}.`);
  return roundRate(value);
}

export function isProviderId(value: string): value is ProviderId {
  return (PROVIDER_IDS as readonly string[]).includes(value);
}

export function assertProviderId(value: string): ProviderId {
  if (!isProviderId(value)) throw new ConfigError(`Unknown provider: ${value}`);
  return value;
}

const LIMIT_KEYS = new Set(["unlimited", "totalMBps", "perDownloadMBps", "priorityMBps"]);

/**
 * Apply a partial limits patch. Priority follows 2x the normal per-download
 * rate until the user sets it explicitly (or sets it to something other than
 * 2x), then it stays where the user put it.
 */
export function applyLimitsPatch(current: Limits, patch: unknown): Limits {
  if (!isPlainObject(patch)) throw new ConfigError("limits must be an object.");
  for (const key of Object.keys(patch)) {
    if (!LIMIT_KEYS.has(key)) throw new ConfigError(`Unknown limits field: ${key}`);
  }

  const next: Limits = { ...current };
  let perDownloadChanged = false;
  let priorityProvided = false;

  if ("unlimited" in patch) {
    if (typeof patch.unlimited !== "boolean") throw new ConfigError("limits.unlimited must be true or false.");
    next.unlimited = patch.unlimited;
  }
  if ("totalMBps" in patch) {
    next.totalMBps = assertRate(patch.totalMBps, "limits.totalMBps");
  }
  if ("perDownloadMBps" in patch) {
    next.perDownloadMBps = assertRate(patch.perDownloadMBps, "limits.perDownloadMBps");
    perDownloadChanged = next.perDownloadMBps !== current.perDownloadMBps;
  }
  if ("priorityMBps" in patch) {
    next.priorityMBps = assertRate(patch.priorityMBps, "limits.priorityMBps");
    priorityProvided = true;
  }

  if (
    perDownloadChanged &&
    !priorityProvided &&
    Math.abs(current.priorityMBps - 2 * current.perDownloadMBps) < 1e-9
  ) {
    const doubled = roundRate(2 * next.perDownloadMBps);
    if (doubled > MAX_MBPS) {
      throw new ConfigError(
        `limits.perDownloadMBps is too high: priorityMBps (2x) would exceed ${MAX_MBPS}. Set limits.priorityMBps explicitly.`,
      );
    }
    next.priorityMBps = doubled;
  }

  return next;
}

const OVERRIDE_KEYS = new Set(["enabled", "gpuName", "vramGB", "backend", "hostRamGB", "hostOS"]);

export function applySystemOverridesPatch(current: SystemOverrides, patch: unknown): SystemOverrides {
  if (!isPlainObject(patch)) throw new ConfigError("systemOverrides must be an object.");
  for (const key of Object.keys(patch)) {
    if (!OVERRIDE_KEYS.has(key)) throw new ConfigError(`Unknown systemOverrides field: ${key}`);
  }

  const next: SystemOverrides = { ...current };

  if ("enabled" in patch) {
    if (typeof patch.enabled !== "boolean") throw new ConfigError("systemOverrides.enabled must be true or false.");
    next.enabled = patch.enabled;
  }
  if ("gpuName" in patch) {
    if (typeof patch.gpuName !== "string") throw new ConfigError("systemOverrides.gpuName must be a string.");
    const name = patch.gpuName.trim();
    if (name.length > 120) throw new ConfigError("systemOverrides.gpuName must be 120 characters or fewer.");
    next.gpuName = name;
  }
  if ("vramGB" in patch) {
    next.vramGB = assertGigabytes(patch.vramGB, "systemOverrides.vramGB");
  }
  if ("backend" in patch) {
    if (typeof patch.backend !== "string") throw new ConfigError("systemOverrides.backend must be a string.");
    const backend = patch.backend.trim().toLowerCase();
    if (backend !== "" && !(GPU_BACKENDS as readonly string[]).includes(backend)) {
      throw new ConfigError(`systemOverrides.backend must be one of: ${GPU_BACKENDS.join(", ")} (or empty).`);
    }
    next.backend = backend as GpuBackend;
  }
  if ("hostRamGB" in patch) {
    next.hostRamGB = assertGigabytes(patch.hostRamGB, "systemOverrides.hostRamGB");
  }
  if ("hostOS" in patch) {
    if (typeof patch.hostOS !== "string") throw new ConfigError("systemOverrides.hostOS must be a string.");
    const value = patch.hostOS.trim();
    if (value.length > 80) throw new ConfigError("systemOverrides.hostOS must be 80 characters or fewer.");
    next.hostOS = value;
  }

  return next;
}

function assertGigabytes(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new ConfigError(`${field} must be a number.`);
  if (value < 0 || value > MAX_MEMORY_GB) throw new ConfigError(`${field} must be from 0 to ${MAX_MEMORY_GB}.`);
  return roundGB(value);
}

const CONFIG_PATCH_KEYS = new Set(["limits", "maxParallel", "resumeOnLaunch", "systemOverrides"]);

export function applyConfigPatch(current: AppConfig, patch: unknown): AppConfig {
  if (!isPlainObject(patch)) throw new ConfigError("Request body must be a JSON object.");
  for (const key of Object.keys(patch)) {
    if (!CONFIG_PATCH_KEYS.has(key)) {
      throw new ConfigError(`Unknown config field: ${key}. Use /api/folders to change folders.`);
    }
  }

  const next: AppConfig = {
    ...current,
    folders: { ...current.folders },
    limits: { ...current.limits },
    systemOverrides: { ...current.systemOverrides },
    providerOptions: { ...current.providerOptions },
  };

  if ("limits" in patch) next.limits = applyLimitsPatch(current.limits, patch.limits);

  if ("maxParallel" in patch) {
    const value = patch.maxParallel;
    if (typeof value !== "number" || !Number.isInteger(value) || value < MIN_PARALLEL || value > MAX_PARALLEL) {
      throw new ConfigError(`maxParallel must be a whole number from ${MIN_PARALLEL} to ${MAX_PARALLEL}.`);
    }
    next.maxParallel = value;
  }

  if ("resumeOnLaunch" in patch) {
    if (typeof patch.resumeOnLaunch !== "boolean") {
      throw new ConfigError("resumeOnLaunch must be true or false.");
    }
    next.resumeOnLaunch = patch.resumeOnLaunch;
  }

  if ("systemOverrides" in patch) {
    next.systemOverrides = applySystemOverridesPatch(current.systemOverrides, patch.systemOverrides);
  }

  return next;
}

/**
 * Lenient reader for a config file: bad or missing fields fall back to
 * defaults instead of stopping the server.
 */
export function sanitizeStoredConfig(raw: unknown, dataDir: string = getDataDir()): AppConfig {
  const config = defaultConfig(dataDir);
  if (!isPlainObject(raw)) return config;

  if (typeof raw.defaultModelsDir === "string") {
    try {
      config.defaultModelsDir = normalizeFolderPath(raw.defaultModelsDir);
      config.folders = defaultFolders(config.defaultModelsDir);
    } catch {
      // keep the data folder default
    }
  }

  if (isPlainObject(raw.folders)) {
    for (const id of PROVIDER_IDS) {
      const value = raw.folders[id];
      if (typeof value === "string") {
        try {
          config.folders[id] = normalizeFolderPath(value);
        } catch {
          // keep the default for this provider
        }
      }
    }
  }

  if (isPlainObject(raw.limits)) {
    const limits = raw.limits;
    if (typeof limits.unlimited === "boolean") config.limits.unlimited = limits.unlimited;
    for (const key of ["totalMBps", "perDownloadMBps", "priorityMBps"] as const) {
      const value = limits[key];
      if (typeof value === "number" && Number.isFinite(value) && value > 0 && value <= MAX_MBPS) {
        config.limits[key] = roundRate(value);
      }
    }
  }

  if (
    typeof raw.maxParallel === "number" &&
    Number.isInteger(raw.maxParallel) &&
    raw.maxParallel >= MIN_PARALLEL &&
    raw.maxParallel <= MAX_PARALLEL
  ) {
    config.maxParallel = raw.maxParallel;
  }

  if (typeof raw.resumeOnLaunch === "boolean") {
    config.resumeOnLaunch = raw.resumeOnLaunch;
  }

  if (isPlainObject(raw.systemOverrides)) {
    const overrides: Record<string, unknown> = {};
    for (const key of OVERRIDE_KEYS) {
      if (key in raw.systemOverrides) overrides[key] = raw.systemOverrides[key];
    }
    try {
      config.systemOverrides = applySystemOverridesPatch(defaultSystemOverrides(), overrides);
    } catch {
      config.systemOverrides = defaultSystemOverrides();
    }
  }

  if (isPlainObject(raw.providerOptions)) {
    config.providerOptions = { ...raw.providerOptions };
  }

  return config;
}

// ---------------------------------------------------------------------------
// Store (file backed, cached per config path)
// ---------------------------------------------------------------------------

interface CacheEntry {
  path: string;
  config: AppConfig;
}

let cache: CacheEntry | null = null;

export function resetConfigCache(): void {
  cache = null;
}

function ensureDataDir(): string {
  const dir = getDataDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function loadConfig(): AppConfig {
  const dataDir = ensureDataDir();
  const path = joinPosix(dataDir, "config.json");

  if (!existsSync(path)) {
    const config = defaultConfig(dataDir);
    cache = { path, config };
    return config;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    // Keep the broken file for inspection and start from defaults.
    try {
      renameSync(path, `${path}.corrupt-${Date.now()}`);
    } catch {
      // ignore
    }
    const config = defaultConfig(dataDir);
    cache = { path, config };
    return config;
  }

  const config = sanitizeStoredConfig(raw, dataDir);
  cache = { path, config };
  return config;
}

export function getConfig(): AppConfig {
  const path = getConfigPath();
  if (cache && cache.path === path) return cache.config;
  return loadConfig();
}

function persist(config: AppConfig): void {
  const dataDir = ensureDataDir();
  const path = joinPosix(dataDir, "config.json");
  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, path);
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
    throw new Error(`Could not save config: ${messageOf(error)}`);
  }
  cache = { path, config };
}

export function updateConfig(patch: unknown): AppConfig {
  const next = applyConfigPatch(getConfig(), patch);
  persist(next);
  return next;
}

/** Replace the saved config with another config object (backup restore). Secrets sanitize to defaults. */
export function replaceConfig(raw: unknown): AppConfig {
  const dataDir = ensureDataDir();
  const config = sanitizeStoredConfig(raw, dataDir);
  persist(config);
  return config;
}

export function setProviderFolder(provider: string, folderPath: string): AppConfig {
  const id = assertProviderId(provider);
  const normalized = normalizeFolderPath(folderPath);
  const current = getConfig();
  const next: AppConfig = {
    ...current,
    folders: { ...current.folders, [id]: normalized },
  };
  persist(next);
  return next;
}

export function resetProviderFolder(provider: string): AppConfig {
  const id = assertProviderId(provider);
  const current = getConfig();
  const next: AppConfig = {
    ...current,
    folders: { ...current.folders, [id]: getDefaultProviderFolder(id, current.defaultModelsDir) },
  };
  persist(next);
  return next;
}

/**
 * Change the default base folder for models. Provider folders that still point
 * at the old default follow the new base; custom provider folders stay put.
 */
export function setDefaultModelsDir(folderPath: string): AppConfig {
  const normalized = normalizeFolderPath(folderPath);
  const current = getConfig();
  const folders: Record<ProviderId, string> = { ...current.folders };
  for (const id of PROVIDER_IDS) {
    if (folders[id] === getDefaultProviderFolder(id, current.defaultModelsDir)) {
      folders[id] = getDefaultProviderFolder(id, normalized);
    }
  }
  const next: AppConfig = { ...current, defaultModelsDir: normalized, folders };
  persist(next);
  return next;
}

const OPTION_PROVIDER_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function assertOptionProvider(provider: string): string {
  if (typeof provider !== "string" || !OPTION_PROVIDER_PATTERN.test(provider)) {
    throw new ConfigError("Unknown provider.");
  }
  return provider;
}

/**
 * Store a per-provider option (for example an access token or API key).
 * Values are saved in config.json; routes must never return or log them in
 * clear text. This works for folder providers and online chat providers.
 */
export function setProviderOption(provider: string, key: string, value: unknown): AppConfig {
  provider = assertOptionProvider(provider);
  const current = getConfig();
  const existingRaw = current.providerOptions[provider];
  const existing = isPlainObject(existingRaw) ? { ...existingRaw } : {};
  existing[key] = value;
  const next: AppConfig = {
    ...current,
    providerOptions: { ...current.providerOptions, [provider]: existing },
  };
  persist(next);
  return next;
}

/** Remove a per-provider option. Returns the unchanged config when it was absent. */
export function removeProviderOption(provider: string, key: string): AppConfig {
  provider = assertOptionProvider(provider);
  const current = getConfig();
  const existingRaw = current.providerOptions[provider];
  if (!isPlainObject(existingRaw) || !(key in existingRaw)) return current;
  const existing = { ...existingRaw };
  delete existing[key];
  const providerOptions: Record<string, unknown> = { ...current.providerOptions };
  if (Object.keys(existing).length === 0) delete providerOptions[provider];
  else providerOptions[provider] = existing;
  const next: AppConfig = { ...current, providerOptions };
  persist(next);
  return next;
}
