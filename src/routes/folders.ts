import { accessSync, constants, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import type { Dirent } from "node:fs";
import os from "node:os";
import {
  PROVIDER_IDS,
  PROVIDER_LABELS,
  assertProviderId,
  getConfig,
  getDataDir,
  getDefaultProviderFolder,
  normalizeFolderPath,
  resetProviderFolder,
  setDefaultModelsDir,
  setProviderFolder,
  type ProviderId,
} from "../core/config.ts";
import { describeFolder, getHostOS, getMounts, isInDocker } from "../core/mounts.ts";
import { HttpError, json, readJsonBody, type Route } from "./base.ts";

export interface FolderInfo {
  provider: ProviderId;
  label: string;
  path: string;
  defaultPath: string;
  hostPath: string | null;
  persistent: boolean;
  mount: string | null;
  exists: boolean;
  isDefault: boolean;
}

const SKIP_NAMES = new Set([
  "$RECYCLE.BIN",
  "System Volume Information",
  "$WinREAgent",
  "Config.Msi",
  "$SysReset",
  "Recovery",
  "$Extend",
]);

const MAX_ENTRIES = 1000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function canWrite(path: string): boolean {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function childPath(parent: string, name: string): string {
  return parent.endsWith("/") ? `${parent}${name}` : `${parent}/${name}`;
}

function parentOf(path: string): string | null {
  if (path === "/" || /^[A-Za-z]:\/$/.test(path)) return null;
  const index = path.lastIndexOf("/");
  if (index < 0) return null;
  const parent = path.slice(0, index);
  if (parent === "") return "/";
  if (/^[A-Za-z]:$/.test(parent)) return `${parent}/`;
  return parent;
}

function folderInfo(provider: ProviderId): FolderInfo {
  const config = getConfig();
  const path = config.folders[provider];
  const location = describeFolder(path);
  const defaultPath = getDefaultProviderFolder(provider, config.defaultModelsDir);
  return {
    provider,
    label: PROVIDER_LABELS[provider],
    path,
    defaultPath,
    hostPath: location.hostPath,
    persistent: location.persistent,
    mount: location.mount,
    exists: isDirectory(path),
    isDefault: path === defaultPath,
  };
}

function listRoots(): string[] {
  const roots: string[] = [];
  if (!isInDocker()) {
    // Local mode: the app sees the whole machine, so offer drives and home.
    if (os.platform() === "win32") {
      for (let code = 67; code <= 90; code += 1) roots.push(`${String.fromCharCode(code)}:/`);
    } else {
      roots.push("/");
    }
    roots.push(os.homedir().replace(/\\/g, "/"));
  }
  roots.push(getDataDir(), ...getMounts().map((mount) => mount.containerPath));
  const unique: string[] = [];
  for (const root of roots) {
    const path = root.replace(/\\/g, "/");
    if (!unique.includes(path) && isDirectory(path)) unique.push(path);
  }
  return unique;
}

function parseProvider(value: string | undefined): ProviderId {
  try {
    return assertProviderId(value ?? "");
  } catch (error) {
    throw new HttpError(messageOf(error), 404);
  }
}

function prepareFolderPath(rawPath: unknown): string {
  if (typeof rawPath !== "string") {
    throw new HttpError('Request body must be { "path": "<absolute folder>" }.', 400);
  }

  const path = normalizeFolderPath(rawPath);

  if (existsSync(path) && !isDirectory(path)) {
    throw new HttpError(`Path exists but is not a folder: ${path}`, 400);
  }
  try {
    mkdirSync(path, { recursive: true });
  } catch (error) {
    throw new HttpError(`Cannot create folder "${path}": ${messageOf(error)}`, 400);
  }
  if (!canWrite(path)) {
    throw new HttpError(`Folder is not writable: ${path}`, 400);
  }
  return path;
}

function requestPath(body: unknown): unknown {
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>).path
    : undefined;
}

function foldersSnapshot(): { defaultModelsDir: string; providers: FolderInfo[] } {
  return {
    defaultModelsDir: getConfig().defaultModelsDir,
    providers: PROVIDER_IDS.map(folderInfo),
  };
}

export const folderRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/folders",
    handler: () =>
      json({
        inDocker: isInDocker(),
        hostOS: getHostOS(),
        dataDir: getDataDir(),
        mounts: getMounts(),
        roots: listRoots(),
        defaultModelsDir: getConfig().defaultModelsDir,
        providers: PROVIDER_IDS.map(folderInfo),
      }),
  },
  {
    method: "PUT",
    path: "/api/folders/default",
    handler: async ({ req }) => {
      const body = await readJsonBody(req);
      const path = prepareFolderPath(requestPath(body));
      setDefaultModelsDir(path);
      return json(foldersSnapshot());
    },
  },
  {
    method: "POST",
    path: "/api/folders/default/reset",
    handler: () => {
      setDefaultModelsDir(getDataDir());
      return json(foldersSnapshot());
    },
  },
  {
    method: "PUT",
    path: "/api/folders/:provider",
    handler: async ({ req, params }) => {
      const provider = parseProvider(params.provider);
      const body = await readJsonBody(req);
      const path = prepareFolderPath(requestPath(body));
      setProviderFolder(provider, path);
      return json({ folder: folderInfo(provider) });
    },
  },
  {
    method: "POST",
    path: "/api/folders/:provider/reset",
    handler: ({ params }) => {
      const provider = parseProvider(params.provider);
      resetProviderFolder(provider);
      return json({ folder: folderInfo(provider) });
    },
  },
  {
    method: "GET",
    path: "/api/fs/list",
    handler: ({ url }) => {
      const requested = url.searchParams.get("path") ?? getDataDir();
      const path = normalizeFolderPath(requested);

      if (!existsSync(path)) throw new HttpError(`Folder not found: ${path}`, 404);
      if (!isDirectory(path)) throw new HttpError(`Not a folder: ${path}`, 400);

      let dirents: Dirent[];
      try {
        dirents = readdirSync(path, { withFileTypes: true });
      } catch (error) {
        throw new HttpError(`Cannot read folder "${path}": ${messageOf(error)}`, 400);
      }

      const entries: Array<{ name: string; path: string; persistent: boolean; writable: boolean }> = [];
      for (const dirent of dirents) {
        if (SKIP_NAMES.has(dirent.name)) continue;
        const entryPath = childPath(path, dirent.name);
        let directory = dirent.isDirectory();
        if (!directory && dirent.isSymbolicLink()) directory = isDirectory(entryPath);
        if (!directory) continue;

        const location = describeFolder(entryPath);
        entries.push({
          name: dirent.name,
          path: entryPath,
          persistent: location.persistent,
          writable: canWrite(entryPath),
        });
      }

      entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

      return json({
        path,
        parent: parentOf(path),
        roots: listRoots(),
        entries: entries.slice(0, MAX_ENTRIES),
        truncated: entries.length > MAX_ENTRIES,
      });
    },
  },
];
