import { readdirSync, readFileSync, statSync } from "node:fs";
import type { Dirent } from "node:fs";
import os from "node:os";
import { getConfig, type AppConfig, type ProviderId } from "../core/config.ts";
import { parseQuant } from "../providers/huggingface.ts";

/**
 * Find model files in the default folders that common local model tools use
 * (Ollama, Hugging Face, ModelScope, LM Studio, Jan). Read-only: it never
 * changes the config and never throws for missing or unreadable folders.
 */

export interface DetectedFile {
  name: string;
  sizeBytes: number;
  quant: string | null;
}

export interface DetectedLocation {
  provider: ProviderId;
  label: string;
  path: string;
  exists: boolean;
  configured: boolean;
  fileCount: number;
  totalBytes: number;
  /** Up to six sample GGUF files (empty for Ollama's own store). */
  files: DetectedFile[];
  /** Ollama model names found in the manifest store (for example "llama3.2:3b"). */
  ollamaModels?: string[];
  note: string | null;
}

export interface DetectLocationsResult {
  locations: DetectedLocation[];
}

export interface DetectLocationsOptions {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  home?: string;
  config?: AppConfig;
}

const PROVIDER_ORDER: Record<ProviderId, number> = {
  huggingface: 0,
  ollama: 1,
  llamacpp: 2,
  modelscope: 3,
};

const MAX_WALK_DEPTH = 6;
const MAX_WALK_FILES = 400;

function cleanPath(value: string): string {
  let out = String(value ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");
  if (!out) out = "/";
  if (/^[A-Za-z]:$/.test(out)) out += "/";
  return out;
}

function joinPath(base: string, ...parts: string[]): string {
  const cleanBase = cleanPath(base);
  const rest = parts.join("/").replace(/^\/+|\/+$/g, "");
  if (!rest) return cleanBase;
  if (cleanBase === "/") return `/${rest}`;
  return `${cleanBase.replace(/\/+$/, "")}/${rest}`;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function envPath(env: Record<string, string | undefined>, key: string): string {
  const raw = env[key];
  return typeof raw === "string" && raw.trim() ? cleanPath(raw) : "";
}

function appendHub(path: string): string {
  if (!path) return "";
  return /\/hub$/i.test(path) ? path : joinPath(path, "hub");
}

interface GgufScan {
  fileCount: number;
  totalBytes: number;
  files: DetectedFile[];
}

function scanGgufFolder(root: string): GgufScan {
  const found: Array<{ name: string; sizeBytes: number; quant: string | null; isMmproj: boolean }> = [];
  let visited = 0;
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];

  while (stack.length > 0 && visited < MAX_WALK_FILES) {
    const current = stack.pop();
    if (!current) break;
    let dirents: Dirent[];
    try {
      dirents = readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const dirent of dirents) {
      if (visited >= MAX_WALK_FILES) break;
      visited += 1;
      const name = dirent.name;
      const full = joinPath(current.dir, name);
      let directory = dirent.isDirectory();
      let file = dirent.isFile();
      if (dirent.isSymbolicLink()) {
        // Hugging Face cache snapshots are symlinks to blobs. Follow symlinked
        // files, never symlinked folders, so loops cannot make the scan run away.
        try {
          const stats = statSync(full);
          if (stats.isDirectory()) continue;
          if (!stats.isFile()) continue;
          directory = false;
          file = true;
        } catch {
          continue;
        }
      }
      if (directory) {
        if (current.depth < MAX_WALK_DEPTH) stack.push({ dir: full, depth: current.depth + 1 });
        continue;
      }
      if (!file) continue;
      if (!name.toLowerCase().endsWith(".gguf")) continue;
      let sizeBytes = 0;
      try {
        const stats = statSync(full);
        if (!stats.isFile()) continue;
        sizeBytes = stats.size;
      } catch {
        continue;
      }
      found.push({ name, sizeBytes, quant: parseQuant(name), isMmproj: /^mmproj/i.test(name) });
    }
  }

  found.sort((a, b) => Number(a.isMmproj) - Number(b.isMmproj) || a.name.localeCompare(b.name));
  return {
    fileCount: found.length,
    totalBytes: found.reduce((sum, item) => sum + item.sizeBytes, 0),
    files: found.slice(0, 6).map((item) => ({ name: item.name, sizeBytes: item.sizeBytes, quant: item.quant })),
  };
}

function ollamaNameFromManifest(relativePath: string): string | null {
  const parts = relativePath.split("/").filter(Boolean);
  if (parts.length < 3) return null;
  // First segment is the registry host (registry.ollama.ai), last is the tag.
  let rest = parts.slice(1);
  const tag = rest[rest.length - 1];
  rest = rest.slice(0, -1);
  if (rest[0] === "library" && rest.length > 1) rest = rest.slice(1);
  const base = rest.join("/");
  if (!base || !tag) return null;
  return `${base}:${tag}`;
}

interface OllamaScan {
  models: string[];
  totalBytes: number;
}

function scanOllamaManifests(root: string): OllamaScan {
  const manifestsRoot = joinPath(root, "manifests");
  if (!isDirectory(manifestsRoot)) return { models: [], totalBytes: 0 };

  const byName = new Map<string, number>();
  let visited = 0;
  const stack: Array<{ dir: string; rel: string; depth: number }> = [{ dir: manifestsRoot, rel: "", depth: 0 }];

  while (stack.length > 0 && visited < MAX_WALK_FILES) {
    const current = stack.pop();
    if (!current) break;
    let dirents: Dirent[];
    try {
      dirents = readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const dirent of dirents) {
      if (visited >= MAX_WALK_FILES) break;
      visited += 1;
      if (dirent.isSymbolicLink()) continue;
      const full = joinPath(current.dir, dirent.name);
      const rel = current.rel ? `${current.rel}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) {
        if (current.depth < MAX_WALK_DEPTH) stack.push({ dir: full, rel, depth: current.depth + 1 });
        continue;
      }
      if (!dirent.isFile()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(full, "utf8"));
      } catch {
        continue;
      }
      const record = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
      if (!record || !Array.isArray(record.layers)) continue;
      const name = ollamaNameFromManifest(rel);
      if (!name) continue;
      let bytes = 0;
      for (const layer of record.layers) {
        if (!layer || typeof layer !== "object" || Array.isArray(layer)) continue;
        const size = (layer as Record<string, unknown>).size;
        if (typeof size === "number" && Number.isFinite(size) && size > 0) bytes += size;
      }
      byName.set(name, Math.max(byName.get(name) ?? 0, bytes));
    }
  }

  const models = [...byName.keys()].sort((a, b) => a.localeCompare(b));
  return {
    models,
    totalBytes: models.reduce((sum, name) => sum + (byName.get(name) ?? 0), 0),
  };
}

interface Candidate {
  provider: ProviderId;
  label: string;
  path: string;
  kind: "gguf" | "ollama";
  note: string;
}

function buildCandidates(home: string, platform: NodeJS.Platform, env: Record<string, string | undefined>): Candidate[] {
  const candidates: Candidate[] = [];
  const localAppData = envPath(env, "LOCALAPPDATA") || (platform === "win32" ? joinPath(home, "AppData/Local") : "");

  // Ollama keeps its models in its own content-addressed store.
  candidates.push({
    provider: "ollama",
    label: "Ollama models",
    path: joinPath(home, ".ollama/models"),
    kind: "ollama",
    note: "Ollama keeps models in its own store. Start Ollama to list, pull and delete them in the Ollama tab.",
  });
  if (platform === "linux") {
    for (const path of ["/usr/share/ollama/.ollama/models", "/var/lib/ollama/.ollama/models"]) {
      candidates.push({
        provider: "ollama",
        label: "Ollama models (system)",
        path: cleanPath(path),
        kind: "ollama",
        note: "Ollama keeps models in its own store. Start Ollama to list, pull and delete them in the Ollama tab.",
      });
    }
  }

  // Hugging Face caches.
  const hfHome = envPath(env, "HF_HOME");
  if (hfHome) {
    candidates.push({
      provider: "huggingface",
      label: "Hugging Face cache",
      path: appendHub(hfHome),
      kind: "gguf",
      note: "Hugging Face stores models in a cache. If you use this folder, new Hugging Face downloads are saved here too.",
    });
  }
  const hfHubCache = envPath(env, "HUGGINGFACE_HUB_CACHE");
  if (hfHubCache) {
    candidates.push({
      provider: "huggingface",
      label: "Hugging Face cache",
      path: hfHubCache,
      kind: "gguf",
      note: "Hugging Face stores models in a cache. If you use this folder, new Hugging Face downloads are saved here too.",
    });
  }
  candidates.push({
    provider: "huggingface",
    label: "Hugging Face cache",
    path: joinPath(home, ".cache/huggingface/hub"),
    kind: "gguf",
    note: "Hugging Face stores models in a cache. If you use this folder, new Hugging Face downloads are saved here too.",
  });
  if (localAppData) {
    candidates.push({
      provider: "huggingface",
      label: "Hugging Face cache",
      path: joinPath(localAppData, "huggingface/hub"),
      kind: "gguf",
      note: "Hugging Face stores models in a cache. If you use this folder, new Hugging Face downloads are saved here too.",
    });
  }

  // ModelScope cache.
  const msCache = envPath(env, "MODELSCOPE_CACHE");
  if (msCache) {
    candidates.push({
      provider: "modelscope",
      label: "ModelScope cache",
      path: appendHub(msCache),
      kind: "gguf",
      note: "ModelScope stores models in a cache. If you use this folder, new ModelScope downloads are saved here too.",
    });
  }
  candidates.push({
    provider: "modelscope",
    label: "ModelScope cache",
    path: joinPath(home, ".cache/modelscope/hub"),
    kind: "gguf",
    note: "ModelScope stores models in a cache. If you use this folder, new ModelScope downloads are saved here too.",
  });

  // LM Studio and Jan use the llama.cpp provider folder in Hydra.
  candidates.push({
    provider: "llamacpp",
    label: "LM Studio models",
    path: joinPath(home, ".lmstudio/models"),
    kind: "gguf",
    note: "LM Studio's default models folder. If you use this folder, it becomes your llama.cpp download folder.",
  });
  candidates.push({
    provider: "llamacpp",
    label: "LM Studio models (legacy cache)",
    path: joinPath(home, ".cache/lm-studio/models"),
    kind: "gguf",
    note: "LM Studio's older models cache. If you use this folder, it becomes your llama.cpp download folder.",
  });
  if (localAppData) {
    candidates.push({
      provider: "llamacpp",
      label: "LM Studio models",
      path: joinPath(localAppData, "LM Studio/models"),
      kind: "gguf",
      note: "LM Studio's default models folder. If you use this folder, it becomes your llama.cpp download folder.",
    });
  }
  for (const path of [joinPath(home, "jan/models"), joinPath(home, ".jan/models")]) {
    candidates.push({
      provider: "llamacpp",
      label: "Jan models",
      path,
      kind: "gguf",
      note: "Jan's default models folder. If you use this folder, it becomes your llama.cpp download folder.",
    });
  }

  return candidates;
}

/** Scan the default model folders and report what exists and what was found. */
export function detectDefaultLocations(options: DetectLocationsOptions = {}): DetectLocationsResult {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = cleanPath(options.home ?? os.homedir());
  let config: AppConfig;
  try {
    config = options.config ?? getConfig();
  } catch {
    config = { folders: { huggingface: "", ollama: "", llamacpp: "", modelscope: "" } } as unknown as AppConfig;
  }

  const seen = new Set<string>();
  const locations: DetectedLocation[] = [];

  for (const candidate of buildCandidates(home, platform, env)) {
    const path = cleanPath(candidate.path);
    const key = `${candidate.provider}\u0000${path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!isDirectory(path)) continue;

    const configuredFolder = cleanPath(config.folders[candidate.provider] ?? "");
    const configured = configuredFolder === path;

    if (candidate.kind === "ollama") {
      const scan = scanOllamaManifests(path);
      const note = scan.models.length === 0 ? "Folder exists, but no Ollama model manifests were found." : candidate.note;
      locations.push({
        provider: candidate.provider,
        label: candidate.label,
        path,
        exists: true,
        configured,
        fileCount: scan.models.length,
        totalBytes: scan.totalBytes,
        files: [],
        ollamaModels: scan.models,
        note,
      });
      continue;
    }

    const scan = scanGgufFolder(path);
    locations.push({
      provider: candidate.provider,
      label: candidate.label,
      path,
      exists: true,
      configured,
      fileCount: scan.fileCount,
      totalBytes: scan.totalBytes,
      files: scan.files,
      note: scan.fileCount === 0 ? "Folder exists, but no GGUF files were found." : candidate.note,
    });
  }

  locations.sort(
    (a, b) =>
      PROVIDER_ORDER[a.provider] - PROVIDER_ORDER[b.provider] ||
      a.label.localeCompare(b.label) ||
      a.path.localeCompare(b.path),
  );
  return { locations };
}
