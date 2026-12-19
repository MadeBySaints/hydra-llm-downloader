import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statfsSync } from "node:fs";
import os from "node:os";
import { dirname } from "node:path";
import { getConfig, getDataDir, type AppConfig, type SystemOverrides } from "../core/config.ts";
import { getHostOS, isInDocker } from "../core/mounts.ts";

export interface CpuInfo {
  model: string;
  cores: number;
  cgroupLimited: boolean;
}

export interface RamInfo {
  totalGB: number;
  cgroupLimited: boolean;
  source: "cgroup" | "host" | "manual";
}

export interface GpuInfo {
  name: string;
  vramGB: number;
  backend: string;
  source: "measured" | "manual";
}

export interface DiskInfo {
  path: string;
  freeGB: number;
  totalGB: number;
}

/** One mounted volume or drive on this machine. */
export interface VolumeInfo {
  /** Mount point or drive root, for example "/" or "C:/". */
  path: string;
  /** Short label, for example "C:" or "/home". */
  label: string;
  freeGB: number;
  totalGB: number;
  usedGB: number;
}

export interface SystemInfo {
  inDocker: boolean;
  hostOS: string;
  os: string;
  arch: string;
  cpu: CpuInfo;
  ram: RamInfo;
  gpus: GpuInfo[];
  disk: DiskInfo;
  /** All disks and mounted volumes visible to the app. */
  disks: VolumeInfo[];
  /** Which fields came from manual overrides: "gpu", "ram", "hostOS". */
  overridesApplied: string[];
}

const GIB = 1024 ** 3;
const MIN_CGROUP_MEMORY = 64 * 1024 * 1024;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

// ---------------------------------------------------------------------------
// Pure parsers (unit tested)
// ---------------------------------------------------------------------------

/** Parse cgroup v2 cpu.max ("<quota> <period>" or "max <period>") -> cores or null. */
export function parseCpuMax(text: string | null | undefined): number | null {
  if (!text) return null;
  const parts = text.trim().split(/\s+/);
  if (parts.length < 2) return null;
  const [quotaRaw, periodRaw] = parts;
  if (!quotaRaw || !periodRaw || quotaRaw === "max") return null;
  const quota = Number(quotaRaw);
  const period = Number(periodRaw);
  if (!Number.isFinite(quota) || !Number.isFinite(period) || quota <= 0 || period <= 0) return null;
  return Math.round((quota / period) * 100) / 100;
}

/** Parse cgroup v1 cpu.cfs_quota_us / cpu.cfs_period_us -> cores or null. */
export function parseCpuV1(
  quotaText: string | null | undefined,
  periodText: string | null | undefined,
): number | null {
  if (quotaText == null || periodText == null) return null;
  const quota = Number(String(quotaText).trim());
  const period = Number(String(periodText).trim());
  if (!Number.isFinite(quota) || !Number.isFinite(period) || quota <= 0 || period <= 0) return null;
  return Math.round((quota / period) * 100) / 100;
}

/** Parse cgroup memory.max / memory.limit_in_bytes -> bytes or null ("max" = unlimited). */
export function parseMemoryMax(text: string | null | undefined): number | null {
  if (text == null) return null;
  const raw = String(text).trim();
  if (!raw || raw === "max") return null;
  if (!/^\d+$/.test(raw)) return null;
  const bytes = Number(raw);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) return null;
  return bytes;
}

/** Parse `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits`. */
export function parseNvidiaSmi(text: string | null | undefined): GpuInfo[] {
  if (!text) return [];
  const gpus: GpuInfo[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const comma = trimmed.lastIndexOf(",");
    if (comma <= 0) continue;
    const name = trimmed.slice(0, comma).trim();
    const mib = Number(trimmed.slice(comma + 1).trim());
    if (!name || !Number.isFinite(mib) || mib <= 0) continue;
    gpus.push({ name, vramGB: round1(mib / 1024), backend: "cuda", source: "measured" });
  }
  return gpus;
}

// ---------------------------------------------------------------------------
// Measurement
// ---------------------------------------------------------------------------

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function readCgroupCpu(): number | null {
  const v2 = parseCpuMax(readText("/sys/fs/cgroup/cpu.max"));
  if (v2 !== null) return v2;
  return parseCpuV1(
    readText("/sys/fs/cgroup/cpu/cpu.cfs_quota_us"),
    readText("/sys/fs/cgroup/cpu/cpu.cfs_period_us"),
  );
}

function readCgroupMemory(): number | null {
  const v2 = parseMemoryMax(readText("/sys/fs/cgroup/memory.max"));
  if (v2 !== null) return v2;
  return parseMemoryMax(readText("/sys/fs/cgroup/memory/memory.limit_in_bytes"));
}

function measureGpus(): GpuInfo[] {
  try {
    const output = execFileSync(
      "nvidia-smi",
      ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
      {
        encoding: "utf8",
        timeout: 2500,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      },
    );
    return parseNvidiaSmi(output);
  } catch {
    return [];
  }
}

function nearestExistingDir(path: string): string {
  let current = path;
  for (let depth = 0; depth < 32; depth++) {
    if (existsSync(current)) return current;
    const parent = dirname(current);
    if (!parent || parent === current) break;
    current = parent;
  }
  return process.cwd();
}

function measureDisk(path: string): DiskInfo {
  const target = nearestExistingDir(path);
  try {
    const stats = statfsSync(target);
    const total = Number(stats.blocks) * Number(stats.bsize);
    const free = Number(stats.bavail) * Number(stats.bsize);
    if (Number.isFinite(total) && Number.isFinite(free) && total > 0) {
      return { path, freeGB: round1(free / GIB), totalGB: round1(total / GIB) };
    }
  } catch {
    // fall through to zeros
  }
  return { path, freeGB: 0, totalGB: 0 };
}

/** Free and total space for the disk that holds a folder. Used by the library stats. */
export function diskSpaceFor(path: string): DiskInfo {
  return measureDisk(path);
}

/** Parse `df -kP` output into volumes. Pseudo file systems and duplicate mounts are left out. */
export function parseDfOutput(text: string | null | undefined): VolumeInfo[] {
  if (!text) return [];
  const skipFs = new Set([
    "tmpfs",
    "devtmpfs",
    "proc",
    "sysfs",
    "cgroup",
    "cgroup2",
    "devpts",
    "shm",
    "squashfs",
    "nsfs",
    "autofs",
    "efivarfs",
    "overlay",
    "none",
  ]);
  const skipMounts = ["/proc", "/sys", "/dev", "/run", "/snap", "/boot/efi"];
  const volumes: VolumeInfo[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 6) continue;
    const fs = parts[0]!;
    const totalKB = Number(parts[1]);
    const availKB = Number(parts[3]);
    const mount = parts.slice(5).join(" ");
    if (!mount.startsWith("/")) continue;
    if (skipFs.has(fs)) continue;
    if (skipMounts.some((prefix) => mount === prefix || mount.startsWith(`${prefix}/`))) continue;
    if (!Number.isFinite(totalKB) || !Number.isFinite(availKB) || totalKB <= 0 || availKB < 0) continue;
    if (seen.has(mount)) continue;
    seen.add(mount);
    const totalGB = (totalKB * 1024) / GIB;
    const freeGB = Math.min(totalGB, (availKB * 1024) / GIB);
    volumes.push({
      path: mount,
      label: mount,
      freeGB: round1(freeGB),
      totalGB: round1(totalGB),
      usedGB: round1(Math.max(0, totalGB - freeGB)),
    });
  }
  return volumes;
}

function volumeForPath(path: string, label: string): VolumeInfo | null {
  const info = measureDisk(path);
  if (info.totalGB <= 0) return null;
  return {
    path,
    label,
    freeGB: info.freeGB,
    totalGB: info.totalGB,
    usedGB: round1(Math.max(0, info.totalGB - info.freeGB)),
  };
}

function listWindowsVolumes(): VolumeInfo[] {
  const volumes: VolumeInfo[] = [];
  for (let code = 67; code <= 90; code += 1) {
    const letter = String.fromCharCode(code);
    const root = `${letter}:/`;
    try {
      if (!existsSync(root)) continue;
    } catch {
      continue;
    }
    const volume = volumeForPath(root, `${letter}:`);
    if (volume) volumes.push(volume);
  }
  return volumes;
}

/**
 * List every disk or mounted volume this process can see. On Windows that is
 * each drive letter; on macOS and Linux it is parsed from `df -kP`. In Docker
 * only mounted volumes are visible, so the data folder is always included as
 * a fallback.
 */
export function listDisks(dataDir: string = getDataDir(), platform: NodeJS.Platform = process.platform): VolumeInfo[] {
  let volumes: VolumeInfo[] = [];
  if (platform === "win32") {
    volumes = listWindowsVolumes();
  } else {
    try {
      const output = execFileSync("df", ["-kP"], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
      volumes = parseDfOutput(output);
    } catch {
      volumes = [];
    }
  }

  // Always include the disk that holds the data folder (useful in Docker and
  // if `df` is unavailable or the mount list is unusual).
  try {
    const target = nearestExistingDir(dataDir);
    const hasSameLocation = volumes.some((volume) => {
      if (volume.path === "/" && target.startsWith("/")) return true;
      return target === volume.path || target.startsWith(`${volume.path.replace(/\/$/, "")}/`);
    });
    if (!hasSameLocation || volumes.length === 0) {
      const fallback = volumeForPath(target, platform === "win32" ? target.slice(0, 2) : target);
      if (fallback && !volumes.some((volume) => volume.path === fallback.path)) volumes.push(fallback);
    }
  } catch {
    // leave the list as it is
  }
  return volumes;
}

/** Apply manual overrides to measured values. Pure; used by probeSystem and tests. */
export function applyOverrides(measured: SystemInfo, overrides: SystemOverrides | undefined): SystemInfo {
  const result: SystemInfo = {
    ...measured,
    cpu: { ...measured.cpu },
    ram: { ...measured.ram },
    gpus: measured.gpus.map((gpu) => ({ ...gpu })),
    disk: { ...measured.disk },
    disks: (measured.disks ?? []).map((volume) => ({ ...volume })),
    overridesApplied: [],
  };

  if (!overrides || !overrides.enabled) return result;

  const gpuName = overrides.gpuName.trim();
  if (gpuName || overrides.vramGB > 0) {
    result.gpus = [
      {
        name: gpuName || "Manual GPU",
        vramGB: round1(overrides.vramGB),
        backend: overrides.backend || "cpu",
        source: "manual",
      },
    ];
    result.overridesApplied.push("gpu");
  }

  if (overrides.hostRamGB > 0) {
    result.ram = { totalGB: round1(overrides.hostRamGB), cgroupLimited: false, source: "manual" };
    result.overridesApplied.push("ram");
  }

  const hostOS = overrides.hostOS.trim();
  if (hostOS) {
    result.hostOS = hostOS;
    result.overridesApplied.push("hostOS");
  }

  return result;
}

export async function probeSystem(config: AppConfig = getConfig()): Promise<SystemInfo> {
  const hostCpus = Math.max(1, os.availableParallelism());
  const hostRamBytes = os.totalmem();

  let cores = hostCpus;
  let cpuLimited = false;
  const cgroupCores = readCgroupCpu();
  if (cgroupCores !== null && cgroupCores < hostCpus) {
    cores = cgroupCores;
    cpuLimited = true;
  }

  let ramBytes = hostRamBytes;
  let ramLimited = false;
  const cgroupMemory = readCgroupMemory();
  // Ignore cgroup "unlimited" values and anything not actually below host RAM.
  if (cgroupMemory !== null && cgroupMemory < hostRamBytes && cgroupMemory >= MIN_CGROUP_MEMORY) {
    ramBytes = cgroupMemory;
    ramLimited = true;
  }

  const measured: SystemInfo = {
    inDocker: isInDocker(),
    hostOS: getHostOS(),
    os: os.platform(),
    arch: os.arch(),
    cpu: {
      model: os.cpus()[0]?.model?.trim() || "Unknown CPU",
      cores,
      cgroupLimited: cpuLimited,
    },
    ram: {
      totalGB: round1(ramBytes / GIB),
      cgroupLimited: ramLimited,
      source: ramLimited ? "cgroup" : "host",
    },
    gpus: measureGpus(),
    disk: measureDisk(getDataDir()),
    disks: listDisks(getDataDir()),
    overridesApplied: [],
  };

  return applyOverrides(measured, config.systemOverrides);
}
