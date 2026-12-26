import { readdirSync, readFileSync, statSync } from "node:fs";
import type { Dirent } from "node:fs";
import { PROVIDER_IDS, getConfig, type ProviderId } from "../core/config.ts";
import { describeFolder, type FolderLocation } from "../core/mounts.ts";
import { isGguf, isMmproj, parseQuant } from "../providers/huggingface.ts";

/**
 * Read-only scan of the provider folders. Finds GGUF model files and merges
 * the `hydra-model.json` sidecars written by the download engine. Never
 * throws on missing or unreadable folders.
 */

export const SIDECAR_NAME = "hydra-model.json";
export const MAX_SCAN_DEPTH = 6;
export const MAX_SCAN_FILES = 2000;

export interface ScannedModel {
  /** Stable key: `<provider>:<container path>`. */
  key: string;
  /** Display name: sidecar model name when known, otherwise the file name. */
  name: string;
  /** File name (base name, no directories). */
  file: string;
  provider: ProviderId;
  quant: string | null;
  sizeBytes: number;
  /** Path inside the app (container path in Docker). */
  path: string;
  /** Real path on the host when the folder is inside a host mount. */
  hostPath: string | null;
  persistent: boolean;
  isMmproj: boolean;
  sourceRepo: string | null;
  revision: string | null;
  license: string | null;
  sha256: string | null;
  verified: boolean | null;
  modifiedAt: string | null;
}

export interface ScanOptions {
  /** Provider folders to scan. Defaults to the current config folders. */
  folders?: Record<ProviderId, string>;
  /** Maps a file path to its host location. Defaults to `describeFolder`. */
  locationFor?: (path: string) => FolderLocation;
  maxDepth?: number;
  maxFiles?: number;
}

interface RawGguf {
  path: string;
  dir: string;
  file: string;
  size: number;
  modifiedAt: string | null;
}

interface SidecarEntry {
  path: string;
  size: number;
  sha256: string | null;
  verified: boolean | null;
}

interface SidecarInfo {
  dir: string;
  repo: string;
  revision: string;
  model: string;
  license: string | null;
  files: SidecarEntry[];
}

interface WalkResult {
  ggufs: RawGguf[];
  sidecars: Map<string, SidecarInfo>;
}

function cleanRoot(folder: string | undefined | null): string {
  if (typeof folder !== "string") return "";
  return folder.trim().replace(/\\/g, "/").replace(/\/+$/, "");
}

function parseSidecarFile(path: string, dir: string): SidecarInfo | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const value = parsed as Record<string, unknown>;
  if (typeof value.repo !== "string" || !value.repo.trim()) return null;

  const files: SidecarEntry[] = [];
  if (Array.isArray(value.files)) {
    for (const item of value.files) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;
      if (typeof entry.path !== "string" || !entry.path) continue;
      files.push({
        path: entry.path.replace(/\\/g, "/"),
        size: typeof entry.size === "number" && Number.isFinite(entry.size) ? entry.size : 0,
        sha256: typeof entry.sha256 === "string" ? entry.sha256 : null,
        verified: typeof entry.verified === "boolean" ? entry.verified : null,
      });
    }
  }

  return {
    dir,
    repo: value.repo,
    revision: typeof value.revision === "string" && value.revision ? value.revision : "main",
    model: typeof value.model === "string" && value.model ? value.model : value.repo,
    license: typeof value.license === "string" ? value.license : null,
    files,
  };
}

function walkProvider(root: string, maxDepth: number, maxFiles: number): WalkResult {
  const ggufs: RawGguf[] = [];
  const sidecars = new Map<string, SidecarInfo>();
  if (!root) return { ggufs, sidecars };

  let visited = 0;
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    let dirents: Dirent[];
    try {
      dirents = readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dirent of dirents) {
      if (visited >= maxFiles) return { ggufs, sidecars };
      visited++;
      const name = dirent.name;
      const full = `${current.dir}/${name}`;

      if (dirent.isSymbolicLink()) {
        // Follow symlinked GGUF files (Hugging Face cache snapshots link to
        // blobs) but never symlinked folders, so a link loop cannot run away.
        if (!isGguf(name)) continue;
        let stats;
        try {
          stats = statSync(full);
        } catch {
          continue;
        }
        if (!stats.isFile()) continue;
        ggufs.push({ path: full, dir: current.dir, file: name, size: stats.size, modifiedAt: stats.mtime.toISOString() });
        continue;
      }

      if (dirent.isDirectory()) {
        if (current.depth < maxDepth) stack.push({ dir: full, depth: current.depth + 1 });
        continue;
      }
      if (!dirent.isFile()) continue;

      if (name === SIDECAR_NAME) {
        const info = parseSidecarFile(full, current.dir);
        if (info) sidecars.set(current.dir, info);
        continue;
      }
      if (!isGguf(name)) continue;

      let size = 0;
      let modifiedAt: string | null = null;
      try {
        const stats = statSync(full);
        if (!stats.isFile()) continue;
        size = stats.size;
        modifiedAt = stats.mtime.toISOString();
      } catch {
        continue;
      }
      ggufs.push({ path: full, dir: current.dir, file: name, size, modifiedAt });
    }
  }

  return { ggufs, sidecars };
}

function nearestSidecar(dir: string, root: string, sidecars: Map<string, SidecarInfo>): SidecarInfo | null {
  let current = dir;
  while (true) {
    const found = sidecars.get(current);
    if (found) return found;
    if (current === root || current.length <= root.length) return null;
    const index = current.lastIndexOf("/");
    if (index <= 0) return null;
    current = current.slice(0, index);
  }
}

function sidecarEntryFor(sidecar: SidecarInfo | null, relativePath: string, baseName: string): SidecarEntry | null {
  if (!sidecar) return null;
  const exact = sidecar.files.find((entry) => entry.path === relativePath);
  if (exact) return exact;
  const suffix = sidecar.files.find(
    (entry) => relativePath.endsWith(`/${entry.path}`) || entry.path.endsWith(`/${relativePath}`),
  );
  if (suffix) return suffix;
  if (sidecar.files.length === 1) {
    const only = sidecar.files[0];
    if ((only.path.split("/").pop() ?? only.path) === baseName) return only;
  }
  return null;
}

function displayNameFor(sidecar: SidecarInfo | null, fileName: string): string {
  if (sidecar) return sidecar.model;
  return fileName.replace(/\.gguf$/i, "");
}

const PROVIDER_ORDER: Record<ProviderId, number> = {
  huggingface: 0,
  ollama: 1,
  llamacpp: 2,
  modelscope: 3,
};

export function scanModels(options: ScanOptions = {}): ScannedModel[] {
  const folders = options.folders ?? getConfig().folders;
  const locationFor = options.locationFor ?? ((path: string) => describeFolder(path));
  const maxDepth = Math.max(0, Math.floor(options.maxDepth ?? MAX_SCAN_DEPTH));
  const maxFiles = Math.max(1, Math.floor(options.maxFiles ?? MAX_SCAN_FILES));

  const models: ScannedModel[] = [];

  for (const provider of PROVIDER_IDS) {
    const root = cleanRoot(folders[provider]);
    if (!root) continue;
    const { ggufs, sidecars } = walkProvider(root, maxDepth, maxFiles);

    for (const item of ggufs) {
      const sidecar = nearestSidecar(item.dir, root, sidecars);
      const relativePath = sidecar && item.path.startsWith(`${sidecar.dir}/`)
        ? item.path.slice(sidecar.dir.length + 1)
        : item.file;
      const entry = sidecarEntryFor(sidecar, relativePath, item.file);
      const location = locationFor(item.path);
      const displayName = displayNameFor(sidecar, item.file);

      models.push({
        key: `${provider}:${item.path}`,
        name: displayName,
        file: item.file,
        provider,
        quant: parseQuant(item.file),
        sizeBytes: entry && entry.size > 0 ? entry.size : item.size,
        path: item.path,
        hostPath: location.hostPath,
        persistent: location.persistent,
        isMmproj: isMmproj(item.file),
        sourceRepo: sidecar?.repo ?? null,
        revision: sidecar?.revision ?? null,
        license: sidecar?.license ?? null,
        sha256: entry?.sha256 ?? null,
        verified: entry?.verified ?? null,
        modifiedAt: item.modifiedAt,
      });
    }
  }

  models.sort((a, b) => {
    const byProvider = PROVIDER_ORDER[a.provider] - PROVIDER_ORDER[b.provider];
    if (byProvider !== 0) return byProvider;
    if (a.isMmproj !== b.isMmproj) return a.isMmproj ? 1 : -1;
    const byName = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    if (byName !== 0) return byName;
    return a.file.localeCompare(b.file, undefined, { sensitivity: "base" });
  });

  return models;
}
