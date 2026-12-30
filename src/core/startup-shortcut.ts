// Windows "Start when I sign in" shortcut. The shortcut lives in the per-user
// Startup folder and starts the packaged app in the background (--background).
// User paths go to PowerShell through environment variables, so paths with
// spaces or quotes never become part of the script text.
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isPackagedExecutable } from "./config.ts";

export const STARTUP_SHORTCUT_NAME = "Hydra LLM Studio.lnk";
export const STARTUP_ARGUMENT = "--background";

export interface StartupPowerShellCall {
  /** Fixed script text. It reads user values from env only. */
  script: string;
  /** Environment variables added for this call (paths and fixed arguments). */
  env: Record<string, string>;
  /** Full path of powershell.exe. */
  exe: string;
}

export type StartupPowerShellRunner = (call: StartupPowerShellCall) => {
  exitCode: number;
  stderr?: string;
};

export interface StartupShortcutOptions {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  execPath?: string;
  home?: string;
  /** Override the Startup folder (tests only). */
  startupDir?: string;
  /** Override the PowerShell runner (tests only). */
  runPowerShell?: StartupPowerShellRunner;
}

export interface StartupStatus {
  supported: boolean;
  enabled: boolean;
  path?: string;
  reason?: string;
}

export class StartupShortcutError extends Error {
  readonly status: number;

  constructor(message: string, status = 409) {
    super(message);
    this.name = "StartupShortcutError";
    this.status = status;
  }
}

const CREATE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$shell = New-Object -ComObject WScript.Shell",
  "$shortcut = $shell.CreateShortcut($env:HYDRA_STARTUP_LINK)",
  "$shortcut.TargetPath = $env:HYDRA_STARTUP_TARGET",
  "$shortcut.Arguments = '--background'",
  "$shortcut.WorkingDirectory = $env:HYDRA_STARTUP_WORKDIR",
  "$shortcut.Description = 'Hydra LLM Studio'",
  "$shortcut.Save()",
].join("; ");

const REMOVE_SCRIPT =
  "$ErrorActionPreference = 'Stop'; if (Test-Path -LiteralPath $env:HYDRA_STARTUP_LINK) { Remove-Item -LiteralPath $env:HYDRA_STARTUP_LINK -Force }";

function cleanPath(value: string): string {
  return value.trim().replace(/[\\/]+$/, "");
}

function exeDirectory(execPath: string): string {
  const trimmed = cleanPath(execPath);
  const index = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  return index > 0 ? trimmed.slice(0, index) : trimmed;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function shortError(text: string | undefined): string {
  if (!text) return "";
  const line = text.replace(/\r\n?/g, "\n").split("\n").map((part) => part.trim()).filter(Boolean).pop() ?? "";
  return line.length > 200 ? `${line.slice(0, 200)}...` : line;
}

/** Full path of the per-user Windows Startup folder. */
export function startupFolder(options: StartupShortcutOptions = {}): string {
  const platform = options.platform ?? process.platform;
  if (options.startupDir) return options.startupDir;
  if (platform !== "win32") return "";
  const env = options.env ?? process.env;
  const appData = env.APPDATA?.trim();
  if (appData) return join(cleanPath(appData), "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
  const home = options.home ?? homedir();
  return join(home, "AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
}

export function startupShortcutPath(options: StartupShortcutOptions = {}): string {
  const folder = startupFolder(options);
  return folder ? join(folder, STARTUP_SHORTCUT_NAME) : "";
}

export function startupPowerShellPath(env: Record<string, string | undefined> = process.env): string {
  const root = env.SystemRoot || env.windir || "C:\\Windows";
  return join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function defaultRunPowerShell(call: StartupPowerShellCall): { exitCode: number; stderr?: string } {
  try {
    const result = Bun.spawnSync([call.exe, "-NoProfile", "-NonInteractive", "-Command", call.script], {
      env: { ...process.env, ...call.env },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
      timeout: 10_000,
    });
    const stderr = result.stderr ? new TextDecoder().decode(result.stderr) : "";
    return { exitCode: typeof result.exitCode === "number" ? result.exitCode : 1, stderr };
  } catch (error) {
    return { exitCode: 1, stderr: messageOf(error) };
  }
}

/** Current support and state of the sign-in shortcut. Never changes anything. */
export function getStartupStatus(options: StartupShortcutOptions = {}): StartupStatus {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const execPath = options.execPath ?? process.execPath;
  if (platform !== "win32") {
    return { supported: false, enabled: false, reason: "Start at sign-in is only available on Windows." };
  }
  if (/^(1|true)$/i.test((env.HYDRA_IN_DOCKER ?? "").trim())) {
    return { supported: false, enabled: false, reason: "Start at sign-in is not available in Docker." };
  }
  if (!isPackagedExecutable(execPath)) {
    return { supported: false, enabled: false, reason: "Start at sign-in is available in the installed Windows app." };
  }
  const linkPath = startupShortcutPath(options);
  if (!linkPath) {
    return { supported: false, enabled: false, reason: "Could not find the Windows Startup folder." };
  }
  return { supported: true, enabled: existsSync(linkPath), path: linkPath };
}

/**
 * Create or remove the per-user Startup shortcut. Returns the new status.
 * Throws StartupShortcutError for unsupported modes and failed updates.
 */
export function setStartupEnabled(enabled: boolean, options: StartupShortcutOptions = {}): StartupStatus {
  if (typeof enabled !== "boolean") throw new StartupShortcutError("enabled must be true or false.", 400);
  const status = getStartupStatus(options);
  if (!status.supported || !status.path) {
    throw new StartupShortcutError(status.reason ?? "Start at sign-in is not available in this mode.", 409);
  }
  const env = options.env ?? process.env;
  const execPath = options.execPath ?? process.execPath;
  const linkPath = status.path;
  const runner = options.runPowerShell ?? defaultRunPowerShell;
  const exe = startupPowerShellPath(env);

  if (enabled) {
    mkdirSync(dirname(linkPath), { recursive: true, mode: 0o700 });
    const result = runner({
      exe,
      script: CREATE_SCRIPT,
      env: {
        HYDRA_STARTUP_LINK: linkPath,
        HYDRA_STARTUP_TARGET: execPath,
        HYDRA_STARTUP_WORKDIR: exeDirectory(execPath),
      },
    });
    if (result.exitCode !== 0) {
      const detail = shortError(result.stderr);
      throw new StartupShortcutError(`Could not create the startup shortcut${detail ? `: ${detail}` : "."}`, 500);
    }
    if (!existsSync(linkPath)) {
      throw new StartupShortcutError("Windows did not create the startup shortcut.", 500);
    }
  } else if (existsSync(linkPath)) {
    const result = runner({ exe, script: REMOVE_SCRIPT, env: { HYDRA_STARTUP_LINK: linkPath } });
    if (result.exitCode !== 0) {
      const detail = shortError(result.stderr);
      throw new StartupShortcutError(`Could not remove the startup shortcut${detail ? `: ${detail}` : "."}`, 500);
    }
    if (existsSync(linkPath)) {
      throw new StartupShortcutError("Windows did not remove the startup shortcut.", 500);
    }
  }

  return getStartupStatus(options);
}
