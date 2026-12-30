// Visible startup error dialog for the console-free Windows build. Starts a
// hidden PowerShell WinForms message box and waits a bounded time. This module
// never throws and does nothing on platforms other than Windows.
import { existsSync } from "node:fs";
import { join } from "node:path";

export const STARTUP_ERROR_DIALOG_TIMEOUT_MS = 120_000;

export interface ErrorDialogProcess {
  pid?: number;
  exited: Promise<number>;
  kill?: () => void;
}

export type ErrorDialogSpawn = (
  argv: string[],
  options: { stdin: "ignore"; stdout: "ignore"; stderr: "ignore"; windowsHide: true },
) => ErrorDialogProcess;

export interface StartupErrorDialogOptions {
  title: string;
  message: string;
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  spawn?: ErrorDialogSpawn;
  timeoutMs?: number;
  /** Test seam: path of powershell.exe. Defaults to the system Windows PowerShell path. */
  powershellPath?: string;
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** Windows PowerShell's -EncodedCommand takes base64 of UTF-16LE text. */
export function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

/** Full path of Windows PowerShell (powershell.exe). */
export function windowsPowerShellPath(env: Record<string, string | undefined> = process.env): string {
  const root = env.SystemRoot || env.windir || "C:\\Windows";
  return join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/** The PowerShell script that shows one native error message box. */
export function buildErrorDialogScript(title: string, message: string): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    "try {",
    "  Add-Type -AssemblyName System.Windows.Forms",
    `  [System.Windows.Forms.MessageBox]::Show(${psQuote(message)}, ${psQuote(title)}, [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Error) | Out-Null`,
    "} catch { }",
    "",
  ].join("\n");
}

/**
 * Show a startup error dialog on Windows and wait until the user closes it or
 * the timeout ends. Returns true when a dialog process was started.
 */
export async function showStartupErrorDialog(options: StartupErrorDialogOptions): Promise<boolean> {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return false;
  const exe = options.powershellPath ?? windowsPowerShellPath(options.env ?? process.env);
  try {
    if (!existsSync(exe)) return false;
  } catch {
    return false;
  }
  const spawn = options.spawn ?? ((argv, spawnOptions) => Bun.spawn(argv, spawnOptions));
  const timeoutMs = Math.max(1, options.timeoutMs ?? STARTUP_ERROR_DIALOG_TIMEOUT_MS);
  let child: ErrorDialogProcess | null = null;
  try {
    const script = buildErrorDialogScript(options.title, options.message);
    child = spawn(
      [exe, "-NoProfile", "-NonInteractive", "-Sta", "-WindowStyle", "Hidden", "-EncodedCommand", encodePowerShellCommand(script)],
      { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true },
    );
    if (!child || !child.exited) return false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs);
      const handle = timer as unknown as { unref?: () => void };
      if (handle && typeof handle.unref === "function") handle.unref();
    });
    const finished = child.exited.then(
      () => "exited" as const,
      () => "exited" as const,
    );
    const result = await Promise.race([finished, timedOut]);
    if (timer) clearTimeout(timer);
    if (result === "timeout") {
      try {
        child.kill?.();
      } catch {
        // ignore
      }
    }
    return true;
  } catch {
    try {
      child?.kill?.();
    } catch {
      // ignore
    }
    return false;
  }
}
