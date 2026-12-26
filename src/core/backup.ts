import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { getChatStore } from "../chat/store.ts";
import { getConfig, getDataDir, joinPosix, replaceConfig, type AppConfig } from "./config.ts";
import { APP_NAME, VERSION } from "./version.ts";

/**
 * Backups of chats and settings. Model files are not copied — they are large
 * and can be downloaded again. Saved tokens and other secrets are left out of
 * backups on purpose; enter them again after a restore.
 */

export const BACKUP_DIR_NAME = "backups";
export const BACKUP_FORMAT = "hydrallmstudio-backup";
export const BACKUP_VERSION = 1;
export const MAX_BACKUPS = 20;
const BACKUP_NAME_PATTERN = /^backup-[A-Za-z0-9-]+\.json$/;

export class BackupError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "BackupError";
    this.status = status;
  }
}

export interface BackupInfo {
  name: string;
  createdAt: string | null;
  sizeBytes: number;
  chatCount: number | null;
  reason: string | null;
  valid: boolean;
}

export interface BackupPayload {
  format: string;
  version: number;
  createdAt: string;
  app: { name: string; version: string };
  reason: string;
  config: unknown;
  chats: unknown[];
}

export function backupsDir(dataDir: string = getDataDir()): string {
  return joinPosix(dataDir, BACKUP_DIR_NAME);
}

const SECRET_KEY = /token|secret|password|api[_-]?key|^key$/i;

/** Copy settings for a backup without saved tokens, passwords or API keys. */
function backupConfig(config: AppConfig = getConfig()): AppConfig {
  const providerOptions: Record<string, unknown> = {};
  for (const [provider, value] of Object.entries(config.providerOptions)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const clean: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (!SECRET_KEY.test(key)) clean[key] = entry;
      }
      providerOptions[provider] = clean;
    } else {
      providerOptions[provider] = value;
    }
  }
  return { ...config, folders: { ...config.folders }, limits: { ...config.limits }, providerOptions };
}

function timestampForName(date: Date = new Date()): string {
  // Sortable to the millisecond: YYYYMMDD-HHMMSS-mmm.
  const iso = date.toISOString();
  const [day, time] = iso.slice(0, -1).split("T");
  const [hms, ms] = (time ?? "").split(".");
  return `${(day ?? "").replace(/-/g, "")}-${(hms ?? "").replace(/:/g, "")}-${ms ?? "000"}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validateName(nameInput: unknown): string {
  if (typeof nameInput !== "string" || !BACKUP_NAME_PATTERN.test(nameInput) || nameInput.includes("..")) {
    throw new BackupError("Invalid backup name.", 400);
  }
  return nameInput;
}

function parseBackupInfo(name: string, fullPath: string): BackupInfo {
  let sizeBytes = 0;
  try {
    sizeBytes = statSync(fullPath).size;
  } catch {
    // leave zero
  }
  try {
    const parsed = JSON.parse(readFileSync(fullPath, "utf8")) as unknown;
    const record = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    if (!record || record.format !== BACKUP_FORMAT) {
      return { name, createdAt: null, sizeBytes, chatCount: null, reason: null, valid: false };
    }
    return {
      name,
      createdAt: typeof record.createdAt === "string" ? record.createdAt : null,
      sizeBytes,
      chatCount: Array.isArray(record.chats) ? record.chats.length : 0,
      reason: typeof record.reason === "string" ? record.reason : null,
      valid: true,
    };
  } catch {
    return { name, createdAt: null, sizeBytes, chatCount: null, reason: null, valid: false };
  }
}

/** Write a backup file with the current settings and chats. Keeps the newest MAX_BACKUPS files. */
export function createBackup(reasonInput: unknown = "manual"): BackupInfo {
  const reason = typeof reasonInput === "string" && reasonInput.trim() ? reasonInput.trim().slice(0, 60) : "manual";
  const dir = backupsDir();
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (error) {
    throw new BackupError(`Could not create the backup folder: ${messageOf(error)}`, 500);
  }

  const now = new Date();
  const name = `backup-${timestampForName(now)}-${randomBytes(3).toString("hex")}.json`;
  const payload: BackupPayload = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: now.toISOString(),
    app: { name: APP_NAME, version: VERSION },
    reason,
    // Saved tokens, passwords and API keys are left out on purpose.
    config: backupConfig(),
    chats: getChatStore().exportAll(),
  };
  const path = joinPosix(dir, name);
  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    // renameSync on the same folder keeps the file atomic.
    renameSync(tmp, path);
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
    throw new BackupError(`Could not write the backup: ${messageOf(error)}`, 500);
  }

  rotateBackups(dir);
  return parseBackupInfo(name, path);
}

function rotateBackups(dir: string): void {
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((name) => BACKUP_NAME_PATTERN.test(name));
  } catch {
    return;
  }
  if (names.length <= MAX_BACKUPS) return;
  // Oldest first: by change time, then by sortable name.
  const stamped = names.map((name) => {
    let mtimeMs = 0;
    try {
      mtimeMs = statSync(joinPosix(dir, name)).mtimeMs;
    } catch {
      // keep zero so unreadable files go first
    }
    return { name, mtimeMs };
  });
  stamped.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
  for (const entry of stamped.slice(0, stamped.length - MAX_BACKUPS)) {
    try {
      rmSync(joinPosix(dir, entry.name), { force: true });
    } catch {
      // ignore
    }
  }
}

export function listBackups(): BackupInfo[] {
  const dir = backupsDir();
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((name) => BACKUP_NAME_PATTERN.test(name));
  } catch {
    return [];
  }
  const backups = names.map((name) => parseBackupInfo(name, joinPosix(dir, name)));
  backups.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || b.name.localeCompare(a.name));
  return backups;
}

function readBackup(nameInput: unknown): { name: string; path: string; payload: BackupPayload } {
  const name = validateName(nameInput);
  const path = joinPosix(backupsDir(), name);
  if (!existsSync(path)) throw new BackupError("Backup not found.", 404);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new BackupError("This backup file is not valid JSON.", 400);
  }
  const record = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  if (!record || record.format !== BACKUP_FORMAT) {
    throw new BackupError("This file is not a Hydra LLM Studio backup.", 400);
  }
  if (typeof record.version !== "number" || record.version > BACKUP_VERSION) {
    throw new BackupError("This backup was made by a newer version of Hydra LLM Studio.", 400);
  }
  if (!Array.isArray(record.chats) || !record.config || typeof record.config !== "object" || Array.isArray(record.config)) {
    throw new BackupError("This backup is incomplete: settings or chats are missing.", 400);
  }
  return {
    name,
    path,
    payload: {
      format: BACKUP_FORMAT,
      version: record.version,
      createdAt: typeof record.createdAt === "string" ? record.createdAt : new Date().toISOString(),
      app: { name: APP_NAME, version: VERSION },
      reason: typeof record.reason === "string" ? record.reason : "",
      config: record.config,
      chats: record.chats,
    },
  };
}

/** Read a backup file's text for download. */
export function readBackupText(nameInput: unknown): { name: string; content: string } {
  const name = validateName(nameInput);
  const path = joinPosix(backupsDir(), name);
  if (!existsSync(path)) throw new BackupError("Backup not found.", 404);
  try {
    return { name, content: readFileSync(path, "utf8") };
  } catch (error) {
    throw new BackupError(`Could not read the backup: ${messageOf(error)}`, 500);
  }
}

export interface RestoreResult {
  ok: true;
  backup: string;
  chats: number;
  safetyBackup: string;
}

/** Restore chats and settings from a backup. A safety backup of the current data is made first. */
export function restoreBackup(nameInput: unknown): RestoreResult {
  const { name, payload } = readBackup(nameInput);
  const safety = createBackup("before-restore");
  try {
    replaceConfig(payload.config);
    const chats = getChatStore().replaceAll(payload.chats);
    return { ok: true, backup: name, chats, safetyBackup: safety.name };
  } catch (error) {
    throw new BackupError(`Could not restore the backup: ${messageOf(error)}`, 500);
  }
}

export function deleteBackup(nameInput: unknown): { ok: true; name: string } {
  const name = validateName(nameInput);
  const path = joinPosix(backupsDir(), name);
  if (!existsSync(path)) throw new BackupError("Backup not found.", 404);
  try {
    rmSync(path);
  } catch (error) {
    throw new BackupError(`Could not delete the backup: ${messageOf(error)}`, 500);
  }
  return { ok: true, name };
}
