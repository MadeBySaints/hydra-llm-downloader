import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

/**
 * Sidecar metadata written next to downloaded model files so later features
 * (harness visibility checks, folder scans) can tell what a file is and where
 * it came from. One `hydra-model.json` per model folder.
 */
export interface SidecarFileEntry {
  /** Path relative to the model folder (repo-relative for Hugging Face). */
  path: string;
  size: number;
  sha256: string | null;
  verified: boolean | null;
}

export interface ModelSidecar {
  provider: string;
  repo: string;
  revision: string;
  model: string;
  license: string | null;
  gated: boolean | string | null;
  files: SidecarFileEntry[];
  completedAt: string;
  updatedAt: string;
}

export const SIDECAR_FILE_NAME = "hydra-model.json";

export interface SidecarUpdate {
  provider: string;
  model: string;
  file: string;
  targetPath: string;
  bytesDone: number;
  sha256?: string | null;
  verified?: boolean | null;
  meta?: { repo?: string; revision?: string; license?: string | null; gated?: boolean | string | null };
}

/** Model root folder: targetPath minus the repo-relative file path. */
function modelFolderFor(targetPath: string, file: string): string {
  const suffix = `/${file}`;
  if (file && targetPath.endsWith(suffix)) return targetPath.slice(0, targetPath.length - suffix.length) || ".";
  const index = targetPath.lastIndexOf("/");
  return index > 0 ? targetPath.slice(0, index) : ".";
}

function readSidecar(path: string): ModelSidecar | null {
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const value = raw as Record<string, unknown>;
    if (typeof value.repo !== "string") return null;
    const files: SidecarFileEntry[] = [];
    if (Array.isArray(value.files)) {
      for (const item of value.files) {
        if (!item || typeof item !== "object") continue;
        const entry = item as Record<string, unknown>;
        if (typeof entry.path !== "string") continue;
        files.push({
          path: entry.path,
          size: typeof entry.size === "number" && Number.isFinite(entry.size) ? entry.size : 0,
          sha256: typeof entry.sha256 === "string" ? entry.sha256 : null,
          verified: typeof entry.verified === "boolean" ? entry.verified : null,
        });
      }
    }
    return {
      provider: typeof value.provider === "string" ? value.provider : "huggingface",
      repo: value.repo,
      revision: typeof value.revision === "string" ? value.revision : "main",
      model: typeof value.model === "string" ? value.model : value.repo,
      license: typeof value.license === "string" ? value.license : null,
      gated: typeof value.gated === "boolean" || typeof value.gated === "string" ? value.gated : null,
      files,
      completedAt: typeof value.completedAt === "string" ? value.completedAt : new Date().toISOString(),
      updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/**
 * Create or update `<model folder>/hydra-model.json` after a job finishes.
 * Only jobs with `meta.repo` (Hugging Face repos) get a sidecar. Errors are
 * swallowed by the caller: a missing sidecar must not fail a download.
 */
export function updateModelSidecar(update: SidecarUpdate): string | null {
  const repo = update.meta?.repo;
  if (!repo) return null;

  const dir = modelFolderFor(update.targetPath, update.file);
  mkdirSync(dir, { recursive: true });
  const path = `${dir}/${SIDECAR_FILE_NAME}`;
  const now = new Date().toISOString();
  const existing = readSidecar(path);

  const files = existing ? [...existing.files] : [];
  const entry: SidecarFileEntry = {
    path: update.file,
    size: update.bytesDone,
    sha256: update.sha256 ?? null,
    verified: typeof update.verified === "boolean" ? update.verified : null,
  };
  const index = files.findIndex((item) => item.path === entry.path);
  if (index >= 0) files[index] = entry;
  else files.push(entry);
  files.sort((a, b) => a.path.localeCompare(b.path));

  const sidecar: ModelSidecar = {
    provider: update.provider,
    repo,
    revision: update.meta?.revision ?? "main",
    model: update.model,
    license: update.meta?.license ?? existing?.license ?? null,
    gated: update.meta?.gated ?? existing?.gated ?? null,
    files,
    completedAt: existing?.completedAt ?? now,
    updatedAt: now,
  };

  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(sidecar, null, 2)}\n`, "utf8");
    renameSync(tmp, path);
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
    throw error;
  }
  return path;
}
