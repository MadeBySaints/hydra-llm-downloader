// Windows system tray icon. Runs a small PowerShell WinForms helper that shows
// a notification-area icon with a menu: "Open Hydra LLM Studio" (asks the
// server to show the app window again) and "Quit Hydra LLM Studio" (asks the
// server to stop fully). No npm packages: Windows PowerShell is part of
// Windows. The helper exits on its own when the server stops answering.
import { existsSync } from "node:fs";
import { join } from "node:path";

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
  const template = `Add-Type -AssemblyName System.Windows.Forms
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
  $script:hydraTrayRunning = $false
  try { $notify.Visible = $false; $notify.Dispose() } catch { }
  [void](Send-HydraRequest 'POST' '/api/desktop/quit' 4000)
})
[void]$menu.Items.Add($openItem)
[void]$menu.Items.Add($quitItem)
$notify.ContextMenuStrip = $menu
$notify.Add_DoubleClick({ [void](Send-HydraRequest 'POST' '/api/desktop/open-window' 4000) })
$notify.Visible = $true
$script:hydraTrayRunning = $true
$script:hydraTrayTicks = 0
while ($script:hydraTrayRunning) {
  [System.Windows.Forms.Application]::DoEvents()
  Start-Sleep -Milliseconds 150
  $script:hydraTrayTicks++
  if ($script:hydraTrayTicks -ge 40) {
    $script:hydraTrayTicks = 0
    if (-not (Send-HydraRequest 'GET' '/api/health' 2000)) {
      $script:hydraTrayRunning = $false
    }
  }
}
try { $notify.Visible = $false; $notify.Dispose() } catch { }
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

/**
 * Show the system tray icon on Windows. Returns null on other systems or when
 * the helper cannot start; the caller then keeps the old "close the window to
 * quit" behavior.
 */
export function startTray(options: TrayOptions): TrayHandle | null {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return null;
  const env = options.env ?? process.env;
  const exe = powershellExePath(env);
  if (!existsSync(exe)) return null;
  try {
    const script = buildTrayScript({ url: options.url, exePath: options.exePath });
    const child = Bun.spawn(
      [exe, "-NoProfile", "-NonInteractive", "-Sta", "-WindowStyle", "Hidden", "-EncodedCommand", encodePowerShellCommand(script)],
      { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true },
    );
    if (!child.pid) return null;
    let closed = false;
    return {
      pid: child.pid,
      close: () => {
        if (closed) return;
        closed = true;
        try {
          child.kill();
        } catch {
          // ignore
        }
      },
    };
  } catch {
    return null;
  }
}
