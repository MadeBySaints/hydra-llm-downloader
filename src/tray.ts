// Windows system tray icon. Runs a small PowerShell WinForms helper that shows
// a notification-area icon with a menu: "Open Hydra LLM Studio" (asks the
// server to show the app window again) and "Quit Hydra LLM Studio" (asks the
// server to stop fully). No npm packages: Windows PowerShell is part of
// Windows. The helper retries health checks before it stops and puts its icon
// back after an Explorer restart; the supervisor below restarts it after a
// crash (or a clean health-check stop while the server still runs) and logs
// why it exited (console and tray.log).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface TrayHandle {
  pid: number;
  /** Stop the tray helper (used when the server shuts down). */
  close: () => void;
}

export interface TrayOptions {
  /** Base URL of the running server, for example "http://127.0.0.1:18765/". */
  url: string;
  /** Path of the executable, used only as an icon fallback. */
  exePath?: string;
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  /** File that receives timestamped copies of the [tray] log lines (optional). */
  logPath?: string;
}

export interface DesktopWindowResult {
  opened: boolean;
  kind: string;
  browser?: string;
}

export interface DesktopActions {
  /** Open (or reopen) the app window. Returns what happened. */
  openWindow: () => DesktopWindowResult | Promise<DesktopWindowResult>;
  /** Stop the server fully. Must return before the process exits. */
  quit: () => void;
}

let desktopActions: DesktopActions | null = null;

/** Register the desktop controls of the running server (see src/server.ts). */
export function setDesktopActions(actions: DesktopActions | null): void {
  desktopActions = actions;
}

/** Open the app window from the tray menu. Returns null when no desktop controls exist. */
export async function desktopOpenWindow(): Promise<DesktopWindowResult | null> {
  if (!desktopActions) return null;
  const actions = desktopActions;
  try {
    return await actions.openWindow();
  } catch {
    return { opened: false, kind: "none" };
  }
}

/** Quit the app from the tray menu. Returns false when no desktop controls exist. */
export function desktopQuit(): boolean {
  if (!desktopActions) return false;
  const actions = desktopActions;
  try {
    actions.quit();
    return true;
  } catch {
    return false;
  }
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * The PowerShell script that shows the tray icon. It talks only to the local
 * server over HTTP: POST /api/desktop/open-window, POST /api/desktop/quit and
 * GET /api/health (to exit when the server is gone).
 */
export function buildTrayScript(options: { url: string; exePath?: string }): string {
  // Paths are appended to this base, so drop any trailing slashes.
  const baseUrl = options.url.replace(/\/+$/, "");
  const template = `$ErrorActionPreference = 'Stop'
$notify = $null
try {
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$baseUrl = __HYDRA_URL__
$exePath = __HYDRA_EXE__
function New-HydraIcon {
  try {
    $bmp = New-Object System.Drawing.Bitmap -ArgumentList 32, 32
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear([System.Drawing.Color]::Transparent)
    $bgBrush = New-Object System.Drawing.SolidBrush -ArgumentList ([System.Drawing.Color]::FromArgb(255, 16, 32, 46))
    $g.FillEllipse($bgBrush, 1, 1, 30, 30)
    $dropBrush = New-Object System.Drawing.SolidBrush -ArgumentList ([System.Drawing.Color]::FromArgb(255, 45, 212, 191))
    $points = [System.Drawing.Point[]]@(
      (New-Object System.Drawing.Point -ArgumentList 16, 4),
      (New-Object System.Drawing.Point -ArgumentList 24, 19),
      (New-Object System.Drawing.Point -ArgumentList 8, 19)
    )
    $g.FillPolygon($dropBrush, $points)
    $g.FillEllipse($dropBrush, 8, 12, 16, 16)
    $g.Dispose()
    return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
  } catch {
    try {
      if ($exePath -and (Test-Path -LiteralPath $exePath)) {
        $extracted = [System.Drawing.Icon]::ExtractAssociatedIcon($exePath)
        if ($extracted) { return $extracted }
      }
    } catch { }
    return [System.Drawing.SystemIcons]::Application
  }
}
function Send-HydraRequest([string]$method, [string]$path, [int]$timeoutMs) {
  try {
    $request = [System.Net.HttpWebRequest]::Create($baseUrl + $path)
    $request.Method = $method
    $request.Timeout = $timeoutMs
    $request.ReadWriteTimeout = $timeoutMs
    $request.Proxy = $null
    if ($method -eq 'POST') { $request.ContentLength = 0 }
    $response = $request.GetResponse()
    $response.Close()
    return $true
  } catch {
    return $false
  }
}
$watcher = $null
$watcherSource = @'
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public class HydraTaskbarWatcher : NativeWindow, IDisposable {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern uint RegisterWindowMessage(string lpString);
  private readonly uint taskbarCreated;
  public event EventHandler TaskbarRestarted;
  public HydraTaskbarWatcher() {
    taskbarCreated = RegisterWindowMessage("TaskbarCreated");
    CreateHandle(new CreateParams());
  }
  protected override void WndProc(ref Message m) {
    if (taskbarCreated != 0 && m.Msg == (int)taskbarCreated) {
      EventHandler handler = TaskbarRestarted;
      if (handler != null) { handler(this, EventArgs.Empty); }
    }
    base.WndProc(ref m);
  }
  public void Dispose() {
    DestroyHandle();
  }
}
'@
try {
  Add-Type -TypeDefinition $watcherSource -ReferencedAssemblies System.Windows.Forms, System.Drawing
} catch { }
[System.Windows.Forms.Application]::EnableVisualStyles()
$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Icon = New-HydraIcon
$notify.Text = 'Hydra LLM Studio'
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$openItem = New-Object System.Windows.Forms.ToolStripMenuItem
$openItem.Text = 'Open Hydra LLM Studio'
$openItem.Add_Click({ [void](Send-HydraRequest 'POST' '/api/desktop/open-window' 4000) })
$quitItem = New-Object System.Windows.Forms.ToolStripMenuItem
$quitItem.Text = 'Quit Hydra LLM Studio'
$quitItem.Add_Click({
  $script:hydraTrayStopReason = 'quit requested from the tray menu'
  $script:hydraTrayRunning = $false
  try { $notify.Visible = $false; $notify.Dispose() } catch { }
  [void](Send-HydraRequest 'POST' '/api/desktop/quit' 4000)
})
[void]$menu.Items.Add($openItem)
[void]$menu.Items.Add($quitItem)
$notify.ContextMenuStrip = $menu
$notify.Add_DoubleClick({ [void](Send-HydraRequest 'POST' '/api/desktop/open-window' 4000) })
$notify.Visible = $true
try {
  $watcher = New-Object HydraTaskbarWatcher
  $watcher.add_TaskbarRestarted({
    try {
      if ($notify) {
        $notify.Visible = $false
        $notify.Visible = $true
      }
    } catch { }
  })
} catch {
  $watcher = $null
}
$script:hydraTrayRunning = $true
$script:hydraTrayTicks = 0
$script:hydraTrayFailures = 0
$script:hydraTrayStopReason = 'server health check failed after retries'
while ($script:hydraTrayRunning) {
  [System.Windows.Forms.Application]::DoEvents()
  Start-Sleep -Milliseconds 150
  $script:hydraTrayTicks++
  if ($script:hydraTrayTicks -ge 40) {
    $script:hydraTrayTicks = 0
    if (Send-HydraRequest 'GET' '/api/health' 2000) {
      $script:hydraTrayFailures = 0
    } else {
      $script:hydraTrayFailures++
      if ($script:hydraTrayFailures -ge 3) {
        $script:hydraTrayStopReason = 'server health check failed after retries'
        $script:hydraTrayRunning = $false
      }
    }
  }
}
try { if ($watcher) { $watcher.Dispose() } } catch { }
try { if ($notify) { $notify.Visible = $false; $notify.Dispose() } } catch { }
[Console]::Error.WriteLine('Hydra tray helper stopped: ' + $script:hydraTrayStopReason)
exit 0
} catch {
  try { if ($watcher) { $watcher.Dispose() } } catch { }
  try { if ($notify) { $notify.Visible = $false; $notify.Dispose() } } catch { }
  [Console]::Error.WriteLine('Hydra tray helper error: ' + $_.Exception.Message)
  exit 1
}
`;
  return template.replace("__HYDRA_URL__", psQuote(baseUrl)).replace("__HYDRA_EXE__", psQuote(options.exePath ?? ""));
}

/** Windows PowerShell's -EncodedCommand takes base64 of UTF-16LE text. */
export function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

/** Full path of Windows PowerShell (powershell.exe). */
export function powershellExePath(env: Record<string, string | undefined> = process.env): string {
  const root = env.SystemRoot || env.windir || "C:\\Windows";
  return join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/**
 * True when an Edge or Chrome process runs with this app window profile, so
 * the app window is (probably) open. Edge can hand its window to an existing
 * browser process and let the launcher exit at once, so the launcher process
 * is not a reliable sign of the window. Windows only.
 */
export async function isAppWindowRunning(
  profileDir: string,
  options: { platform?: NodeJS.Platform; env?: Record<string, string | undefined> } = {},
): Promise<boolean> {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return false;
  const env = options.env ?? process.env;
  const exe = powershellExePath(env);
  if (!existsSync(exe)) return false;
  const normalized = profileDir.replace(/\//g, "\\");
  const command = [
    `$needle = ${psQuote(normalized)}`,
    `$found = Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" | Where-Object { $_.CommandLine -and ($_.CommandLine -replace '/', '\\').IndexOf($needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } | Select-Object -First 1`,
    `if ($found) { 'yes' } else { 'no' }`,
  ].join("; ");
  let child: { kill: () => void } | null = null;
  try {
    const proc = Bun.spawn([exe, "-NoProfile", "-NonInteractive", "-Command", command], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    child = proc;
    const stream = proc.stdout;
    if (!(stream instanceof ReadableStream)) {
      child.kill();
      return false;
    }
    const timedOut = new Promise<false>((resolve) => setTimeout(() => resolve(false), 5000));
    const probe = (async () => {
      const out = await new Response(stream).text();
      const code = await proc.exited;
      return code === 0 && out.trim().toLowerCase() === "yes";
    })();
    const result = await Promise.race([probe, timedOut]);
    if (!result) {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
    return result;
  } catch {
    try {
      child?.kill();
    } catch {
      // ignore
    }
    return false;
  }
}

/**
 * Close every Edge or Chrome window that runs with this app window profile
 * (Windows). Edge hands the window to an existing browser process and the
 * launcher exits, so killing the launcher alone can miss the real window.
 * Blocks briefly until the helper is done.
 */
export function closeAppWindows(
  profileDir: string,
  options: { platform?: NodeJS.Platform; env?: Record<string, string | undefined> } = {},
): boolean {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return false;
  const exe = powershellExePath(options.env ?? process.env);
  if (!existsSync(exe)) return false;
  const normalized = profileDir.replace(/\//g, "\\");
  const command = [
    `$needle = ${psQuote(normalized)}`,
    `Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" | Where-Object { $_.CommandLine -and ($_.CommandLine -replace '/', '\\').IndexOf($needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
  ].join("; ");
  try {
    const result = Bun.spawnSync([exe, "-NoProfile", "-NonInteractive", "-Command", command], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
      timeout: 6000,
    });
    return result.exitCode === 0;
  } catch {
    return false;
  }
}

export const TRAY_FIRST_RESTART_DELAY_MS = 1000;
export const TRAY_MAX_RESTART_DELAY_MS = 30_000;
export const TRAY_STABLE_UPTIME_MS = 30_000;
export const TRAY_STDERR_TAIL_BYTES = 2048;
export const TRAY_LOG_MAX_BYTES = 64 * 1024;
const TRAY_REASON_MAX_CHARS = 400;

export interface TrayExitInfo {
  /** Exit code of the helper process (null when it is unknown). */
  code: number | null;
  /** Signal name when the process was ended by a signal, if known. */
  signal?: string | null;
  /** Last stderr text of the helper (bounded tail). */
  stderr?: string;
  /** How long the helper ran before it exited, in milliseconds. */
  uptimeMs?: number;
}

export interface TrayProcess {
  pid: number;
  exited: Promise<number>;
  kill: () => void;
  stderr?: ReadableStream<Uint8Array> | null;
}

export interface TraySupervisorDeps {
  /** Spawn one tray helper process. Return null (or throw) when it cannot start. */
  spawnHelper: () => TrayProcess | null;
  /** Console sink for the [tray] log lines. Defaults to console.log. */
  log?: (line: string) => void;
  /** Append timestamped copies of the log lines to this file (optional). */
  logPath?: string;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  logMaxBytes?: number;
  stderrTailBytes?: number;
  firstDelayMs?: number;
  maxDelayMs?: number;
  stableUptimeMs?: number;
}

function formatDuration(ms: number): string {
  const value = Math.max(0, ms);
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60_000) {
    const seconds = value / 1000;
    return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} s`;
  }
  const minutes = value / 60_000;
  return `${Number.isInteger(minutes) ? minutes : minutes.toFixed(1)} min`;
}

/** Decode XML entities and PowerShell _xHHHH_ escapes used in CLIXML text. */
function decodeClixmlText(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, "&")
    .replace(/_x([0-9a-fA-F]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * Split helper stderr into useful non-empty lines. Plain text is split as is.
 * When Windows PowerShell writes its serialized error stream to a redirected
 * stderr ("#< CLIXML" plus XML), the framing is dropped and the error text is
 * decoded; a force-killed helper sends only the CLIXML header, which yields
 * no lines at all.
 */
function isNoiseStderrLine(line: string): boolean {
  // Windows PowerShell sometimes leaves a bare number (for example "-1") on a
  // redirected stderr pipe when it exits. It says nothing about the exit.
  return line.length === 0 || /^[+-]?\d+$/.test(line);
}

function trayStderrLines(stderr: string): string[] {
  const text = stderr.replace(/\r\n?/g, "\n");
  const isClixml = text.includes("#< CLIXML") || /<Objs\b/.test(text) || text.includes('<S S="Error">');
  if (!isClixml) {
    return text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => !isNoiseStderrLine(line));
  }
  const decoded: string[] = [];
  const payload = /<S S="Error">([\s\S]*?)<\/S>/g;
  let match: RegExpExecArray | null;
  while ((match = payload.exec(text)) !== null) decoded.push(decodeClixmlText(match[1]));
  const remainder = decodeClixmlText(
    text
      .replace(/#< CLIXML/g, "\n")
      .replace(/<S S="Error">[\s\S]*?<\/S>/g, "\n")
      .replace(/<[^>]*>/g, "\n"),
  );
  return [...decoded, remainder]
    .join("\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => !isNoiseStderrLine(line));
}

/**
 * Short human-readable reason for a tray helper exit: exit code, uptime, and
 * the last non-empty stderr line (capped) when the helper wrote one. PowerShell
 * CLIXML stderr framing is ignored and its error text decoded.
 */
export function formatTrayExitReason(info: TrayExitInfo): string {
  let base = info.code === null ? "unknown exit code" : `exit code ${info.code}`;
  if (info.signal) base += `, signal ${info.signal}`;
  if (info.uptimeMs !== undefined) base += ` after ${formatDuration(info.uptimeMs)}`;
  const lines = trayStderrLines(info.stderr ?? "");
  let detail = lines.length > 0 ? lines[lines.length - 1] : "";
  if (detail.length > TRAY_REASON_MAX_CHARS) detail = `...${detail.slice(detail.length - TRAY_REASON_MAX_CHARS)}`;
  if (detail) return `${base}: ${detail}`;
  if (info.code === 0) return `${base}, no error output (helper stopped)`;
  return `${base}, no error output (likely terminated)`;
}

/** Extract the clean stop reason written by the helper (for example a tray Quit). */
export function parseTrayStopMessage(stderr: string): string | null {
  const lines = trayStderrLines(stderr);
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = /^Hydra tray helper stopped:\s*(.*)$/i.exec(lines[i]!);
    if (match) return match[1].trim() || "stopped";
  }
  return null;
}

export interface TrayExitClassification {
  /** "quit" and clean "stopped" exits are expected; "health-check" needs a fresh helper while the server runs; "error" is a crash. */
  kind: "quit" | "health-check" | "stopped" | "error";
  /** True when the helper ended without reporting a clean stop. */
  unexpected: boolean;
  /** True when the supervisor should start a new helper. */
  restart: boolean;
  /** Short text for the [tray] log line. */
  detail: string;
}

/**
 * Decide what a tray helper exit means: a tray-menu Quit or another clean stop
 * is expected and stays quiet; a clean health-check stop is expected but the
 * server still runs, so a fresh helper is started; anything else is a crash.
 */
export function classifyTrayExit(info: TrayExitInfo): TrayExitClassification {
  const stderr = info.stderr ?? "";
  const stopMessage = info.code === 0 ? parseTrayStopMessage(stderr) : null;
  if (stopMessage !== null) {
    if (/quit requested/i.test(stopMessage)) {
      return { kind: "quit", unexpected: false, restart: false, detail: stopMessage };
    }
    if (/health check/i.test(stopMessage)) {
      return { kind: "health-check", unexpected: false, restart: true, detail: stopMessage };
    }
    return { kind: "stopped", unexpected: false, restart: false, detail: stopMessage };
  }
  if (info.code === 0 && trayStderrLines(stderr).length === 0) {
    return {
      kind: "stopped",
      unexpected: false,
      restart: true,
      detail: "helper exited cleanly without a stop message",
    };
  }
  return { kind: "error", unexpected: true, restart: true, detail: formatTrayExitReason(info) };
}

/** Append one line to the tray log, keeping the file under maxBytes. Never throws. */
export function appendTrayLogLine(logPath: string, line: string, maxBytes: number = TRAY_LOG_MAX_BYTES): void {
  try {
    mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
    let existing = "";
    try {
      existing = readFileSync(logPath, "utf8");
    } catch {
      existing = "";
    }
    const entry = line.endsWith("\n") ? line : `${line}\n`;
    let content = existing + entry;
    const cap = Math.max(1, maxBytes);
    const size = Buffer.byteLength(content, "utf8");
    if (size > cap) {
      const buffer = Buffer.from(content, "utf8");
      let tail = buffer.subarray(size - cap);
      const newline = tail.indexOf(0x0a);
      if (newline >= 0 && newline < tail.length - 1) tail = tail.subarray(newline + 1);
      content = tail.toString("utf8");
    }
    writeFileSync(logPath, content, { encoding: "utf8", mode: 0o600 });
  } catch {
    // Logging must never break the server (for example when the data folder is read-only).
  }
}

async function readStderrTail(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<string> {
  const reader = stream.getReader();
  let tail = new Uint8Array(0);
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const value = chunk.value;
      if (!value || value.byteLength === 0) continue;
      const combined = new Uint8Array(tail.length + value.byteLength);
      combined.set(tail, 0);
      combined.set(value, tail.length);
      tail = combined.byteLength > maxBytes ? combined.subarray(combined.byteLength - maxBytes) : combined;
    }
  } catch {
    // A broken pipe only loses some stderr text; keep what we have.
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
  return new TextDecoder().decode(tail).trim();
}

/**
 * Supervise the tray helper: restart it with backoff when it exits while the
 * server runs, and log why it exited. Returns null when the first helper
 * cannot start; after that the handle stays valid while helpers restart.
 */
export function createTraySupervisor(deps: TraySupervisorDeps): TrayHandle | null {
  const log = deps.log ?? ((line: string) => console.log(line));
  const logPath = deps.logPath;
  const logMaxBytes = deps.logMaxBytes ?? TRAY_LOG_MAX_BYTES;
  const stderrTailBytes = deps.stderrTailBytes ?? TRAY_STDERR_TAIL_BYTES;
  const firstDelayMs = Math.max(1, deps.firstDelayMs ?? TRAY_FIRST_RESTART_DELAY_MS);
  const maxDelayMs = Math.max(firstDelayMs, deps.maxDelayMs ?? TRAY_MAX_RESTART_DELAY_MS);
  const stableUptimeMs = Math.max(0, deps.stableUptimeMs ?? TRAY_STABLE_UPTIME_MS);
  const now = deps.now ?? (() => Date.now());
  const setTimer =
    deps.setTimer ??
    ((callback: () => void, ms: number) => {
      const timer = setTimeout(callback, ms);
      if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") timer.unref();
      return timer;
    });
  const clearTimer = deps.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  const emit = (message: string): void => {
    try {
      if (logPath) appendTrayLogLine(logPath, `${new Date(now()).toISOString()} ${message}`, logMaxBytes);
    } catch {
      // Logging must never throw.
    }
    try {
      log(message);
    } catch {
      // ignore
    }
  };

  let closed = false;
  let generation = 0;
  let current: TrayProcess | null = null;
  let timer: unknown = null;
  let hasTimer = false;
  let attempt = 0;
  let lastDelayMs = firstDelayMs;
  let initialPid = 0;

  function scheduleNextRestart(): void {
    if (closed) return;
    attempt += 1;
    const delayMs = attempt === 1 ? firstDelayMs : Math.min(maxDelayMs, lastDelayMs * 2);
    lastDelayMs = delayMs;
    emit(`[tray] Restarting the tray helper in ${formatDuration(delayMs)} (attempt ${attempt}).`);
    hasTimer = true;
    timer = setTimer(() => {
      timer = null;
      hasTimer = false;
      if (closed) return;
      launch(true);
    }, delayMs);
  }

  function launch(isRestart: boolean): boolean {
    if (closed) return false;
    let proc: TrayProcess | null = null;
    let failure = "";
    try {
      proc = deps.spawnHelper();
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    if (!proc || !proc.pid) {
      if (!isRestart) return false;
      emit(`[tray] Could not restart the tray helper${failure ? `: ${failure}` : ""}.`);
      scheduleNextRestart();
      return false;
    }
    const pid = proc.pid;
    const startedAt = now();
    const myGeneration = ++generation;
    current = proc;
    if (!isRestart) initialPid = pid;
    let stderrText = "";
    const stderrDone = proc.stderr
      ? readStderrTail(proc.stderr, stderrTailBytes).catch(() => "")
      : Promise.resolve("");
    stderrDone.then((text) => { stderrText = text; }).catch(() => {});
    proc.exited
      .then(async (code) => {
        if (myGeneration !== generation) return;
        try {
          stderrText = (await stderrDone) || stderrText;
        } catch {
          // keep what we have
        }
        if (closed || myGeneration !== generation) return;
        current = null;
        const uptimeMs = Math.max(0, now() - startedAt);
        const exitInfo: TrayExitInfo = { code, stderr: stderrText, uptimeMs };
        const exit = classifyTrayExit(exitInfo);
        if (exit.unexpected) {
          emit(`[tray] Tray helper exited unexpectedly (pid ${pid}): ${exit.detail}`);
        } else {
          emit(`[tray] Tray helper stopped (pid ${pid}): ${exit.detail} (exit code ${code} after ${formatDuration(uptimeMs)}).`);
        }
        if (!exit.restart) return;
        if (uptimeMs >= stableUptimeMs) {
          attempt = 0;
          lastDelayMs = firstDelayMs;
        }
        scheduleNextRestart();
      })
      .catch(() => {});
    if (isRestart) emit(`[tray] Tray helper restarted (pid ${pid}, attempt ${attempt}).`);
    return true;
  }

  if (!launch(false)) return null;
  if (!initialPid) return null;

  return {
    pid: initialPid,
    close: () => {
      if (closed) return;
      closed = true;
      generation += 1;
      if (hasTimer) {
        hasTimer = false;
        const pending = timer;
        timer = null;
        try {
          clearTimer(pending);
        } catch {
          // ignore
        }
      }
      const proc = current;
      current = null;
      if (proc) {
        try {
          proc.kill();
        } catch {
          // ignore
        }
      }
    },
  };
}

/**
 * Show the system tray icon on Windows and keep it alive. Returns null on other
 * systems or when the first helper cannot start; the caller then keeps the old
 * "close the window to quit" behavior. Once started, an unexpected helper exit
 * is logged and the helper is restarted while the server runs.
 */
export function startTray(options: TrayOptions): TrayHandle | null {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return null;
  const env = options.env ?? process.env;
  const exe = powershellExePath(env);
  if (!existsSync(exe)) return null;
  try {
    const script = buildTrayScript({ url: options.url, exePath: options.exePath });
    const command = [
      exe,
      "-NoProfile",
      "-NonInteractive",
      "-Sta",
      "-WindowStyle",
      "Hidden",
      "-EncodedCommand",
      encodePowerShellCommand(script),
    ];
    return createTraySupervisor({
      spawnHelper: () => {
        const child = Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "pipe", windowsHide: true });
        if (!child.pid) return null;
        return {
          pid: child.pid,
          exited: child.exited,
          kill: () => child.kill(),
          stderr: child.stderr ?? null,
        };
      },
      log: (line) => console.log(line),
      logPath: options.logPath,
    });
  } catch {
    return null;
  }
}
