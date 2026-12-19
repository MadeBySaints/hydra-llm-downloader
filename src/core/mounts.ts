import { existsSync } from "node:fs";
import os from "node:os";

export interface Mount {
  containerPath: string;
  hostPath: string;
}

export interface FolderLocation {
  path: string;
  hostPath: string | null;
  persistent: boolean;
  mount: string | null;
}

export interface FolderContext {
  inDocker?: boolean;
  mounts?: Mount[];
}

/** Normalize a container path to POSIX form. Returns "" for invalid input. */
export function normalizeContainerPath(input: string): string {
  let path = input.trim().replace(/\\/g, "/");
  path = path.replace(/\/{2,}/g, "/");
  if (!path.startsWith("/")) return "";
  if (path.length > 1) path = path.replace(/\/+$/, "");
  return path;
}

function normalizeAnyPath(input: string): string {
  let path = input.trim().replace(/\\/g, "/");
  path = path.replace(/\/{2,}/g, "/");
  if (path.length > 1 && !/^[A-Za-z]:\/$/.test(path)) path = path.replace(/\/+$/, "");
  return path;
}

function trimHostPath(host: string): string {
  if (host === "/" || /^[A-Za-z]:[\\/]$/.test(host)) return host;
  return host.replace(/[\\/]+$/, "");
}

/**
 * Parse HYDRA_MOUNTS: pairs of "containerPath=hostPath", separated by ";"
 * or newline. Invalid entries are ignored.
 */
export function parseMounts(raw: string | undefined | null): Mount[] {
  if (!raw) return [];
  const mounts: Mount[] = [];
  const seen = new Set<string>();

  for (const chunk of raw.split(/[;\n\r]+/)) {
    const part = chunk.trim();
    if (!part) continue;
    const eq = part.indexOf("=");
    if (eq <= 0) continue;

    const containerPath = normalizeContainerPath(part.slice(0, eq));
    const hostPath = part.slice(eq + 1).trim();
    if (!containerPath || !hostPath) continue;
    if (containerPath === "/") continue;
    if (containerPath.split("/").includes("..")) continue;
    if (seen.has(containerPath)) continue;

    seen.add(containerPath);
    mounts.push({ containerPath, hostPath: trimHostPath(hostPath) });
  }

  return mounts;
}

export function getMounts(): Mount[] {
  return parseMounts(process.env.HYDRA_MOUNTS);
}

function findMount(path: string, mounts: Mount[]): Mount | null {
  let best: Mount | null = null;
  for (const mount of mounts) {
    if (path === mount.containerPath || path.startsWith(`${mount.containerPath}/`)) {
      if (!best || mount.containerPath.length > best.containerPath.length) best = mount;
    }
  }
  return best;
}

/**
 * Join a host base path and a relative suffix with one consistent separator
 * style. Windows host paths always use backslashes, POSIX paths use "/".
 */
export function joinHostPath(base: string, suffix: string): string {
  const windowsStyle = /^[A-Za-z]:/.test(base) || base.includes("\\");
  const separator = windowsStyle ? "\\" : "/";
  const normalizedBase = windowsStyle ? base.replace(/\//g, "\\") : base.replace(/\\/g, "/");
  const cleanedBase = normalizedBase.replace(/[\\/]+$/, "") || separator;
  const tail = suffix.split("/").filter((part) => part.length > 0).join(separator);
  if (!tail) return cleanedBase;
  return cleanedBase === separator ? `${separator}${tail}` : `${cleanedBase}${separator}${tail}`;
}

/** Map a container path to the real host path. Null when no mount matches. */
export function toHostPath(containerPath: string, mounts: Mount[] = getMounts()): string | null {
  const path = normalizeContainerPath(containerPath);
  if (!path) return null;
  const mount = findMount(path, mounts);
  if (!mount) return null;
  const suffix = path === mount.containerPath ? "" : path.slice(mount.containerPath.length + 1);
  return joinHostPath(mount.hostPath, suffix);
}

export function isInDocker(): boolean {
  const flag = process.env.HYDRA_IN_DOCKER?.trim().toLowerCase();
  if (flag === "1" || flag === "true") return true;
  if (flag === "0" || flag === "false") return false;
  if (os.platform() !== "linux" && os.platform() !== "darwin") return false;
  try {
    return existsSync("/.dockerenv");
  } catch {
    return false;
  }
}

export function detectLocalOS(): string {
  const platform = os.platform();
  if (platform === "win32") {
    const version = typeof os.version === "function" ? os.version().trim() : "";
    return version || "Windows";
  }
  if (platform === "darwin") return "macOS";
  if (platform === "linux") return "Linux";
  return platform;
}

export function getHostOS(): string {
  const fromEnv = process.env.HYDRA_HOST_OS?.trim();
  if (fromEnv) return fromEnv;
  if (isInDocker()) return "";
  return detectLocalOS();
}

/**
 * Describe a folder: where it is on the host, and whether it survives a
 * container rebuild. Outside Docker every local folder is persistent.
 */
export function describeFolder(folderPath: string, context: FolderContext = {}): FolderLocation {
  const path = normalizeAnyPath(folderPath);
  const inDocker = context.inDocker ?? isInDocker();
  if (!inDocker) {
    return { path, hostPath: path, persistent: true, mount: null };
  }

  const mounts = context.mounts ?? getMounts();
  const mount = findMount(path, mounts);
  if (!mount) return { path, hostPath: null, persistent: false, mount: null };

  const suffix = path === mount.containerPath ? "" : path.slice(mount.containerPath.length + 1);
  return {
    path,
    hostPath: joinHostPath(mount.hostPath, suffix),
    persistent: true,
    mount: mount.containerPath,
  };
}
