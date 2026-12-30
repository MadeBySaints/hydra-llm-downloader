// Desktop window launcher. Opens the app in its own Chromium app window
// (Microsoft Edge or Google Chrome) with a private profile in the data folder,
// so there are no browser tabs or address bar. Falls back to the default
// browser when no Chromium-based browser is installed.
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface BrowserCandidate {
  name: string;
  path: string;
}

/** Find a Chromium-based browser that supports the `--app=` window mode. */
export function findAppWindowBrowser(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): BrowserCandidate | null {
  const candidates: BrowserCandidate[] = [];
  if (platform === "win32") {
    const roots = [env.LOCALAPPDATA, env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramW6432].filter(
      (root): root is string => Boolean(root && root.trim()),
    );
    for (const root of roots) {
      candidates.push({ name: "Microsoft Edge", path: join(root, "Microsoft", "Edge", "Application", "msedge.exe") });
      candidates.push({ name: "Google Chrome", path: join(root, "Google", "Chrome", "Application", "chrome.exe") });
    }
  } else if (platform === "darwin") {
    for (const dir of ["/Applications", join(home, "Applications")]) {
      candidates.push({ name: "Microsoft Edge", path: join(dir, "Microsoft Edge.app/Contents/MacOS/Microsoft Edge") });
      candidates.push({ name: "Google Chrome", path: join(dir, "Google Chrome.app/Contents/MacOS/Google Chrome") });
    }
  } else {
    for (const name of ["microsoft-edge", "microsoft-edge-stable", "google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
      const found = Bun.which(name);
      if (found) candidates.push({ name, path: found });
    }
  }
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate.path)) return candidate;
    } catch {
      // ignore unreadable candidate paths
    }
  }
  return null;
}

/** Default time a browser launcher process must stay alive before its exit
 * counts as the app window closing. Edge/Chrome can hand off to an existing
 * browser process and exit almost at once; that early exit is not a window close. */
export const DEFAULT_WINDOW_MIN_LIFETIME_MS = 4000;

/** True when a spawned window process lived long enough that its exit means
 * the real app window closed, not a launcher handoff. */
export function shouldNotifyWindowClosed(
  startedAt: number,
  exitedAt: number,
  minLifetimeMs: number = DEFAULT_WINDOW_MIN_LIFETIME_MS,
): boolean {
  return exitedAt - startedAt >= minLifetimeMs;
}

export interface AppWindowOptions {
  /** Called when the app window closes, so the server can stop with it. */
  onWindowClosed?: () => void;
  /** Start the window process detached so it outlives a short-lived caller
   * (used when a second launch hands the window to an already running server). */
  detach?: boolean;
  /** Minimum launcher lifetime before an exit counts as the window closing. */
  minLifetimeMs?: number;
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  home?: string;
}

export interface AppWindowHandle {
  /** "window" = own app window; "browser" = default browser fallback; "none" = nothing opened. */
  kind: "window" | "browser" | "none";
  browser: string;
  /** Close the window process (used when the server shuts down first). */
  close: () => void;
}

export interface DefaultBrowserLaunch {
  command: string[];
  windowsHide: boolean;
}

/** Command that opens a URL in the default browser. On Windows, hide cmd's console window. */
export function defaultBrowserLaunch(url: string, platform: NodeJS.Platform): DefaultBrowserLaunch {
  if (platform === "win32") return { command: ["cmd", "/c", "start", "", url], windowsHide: true };
  if (platform === "darwin") return { command: ["open", url], windowsHide: false };
  return { command: ["xdg-open", url], windowsHide: false };
}

function openDefaultBrowser(url: string, platform: NodeJS.Platform): boolean {
  try {
    const launch = defaultBrowserLaunch(url, platform);
    const child = Bun.spawn(launch.command, {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      ...(launch.windowsHide ? { windowsHide: true } : {}),
    });
    return Boolean(child.pid);
  } catch {
    return false;
  }
}

/**
 * Open the app UI in its own window. Returns a handle so the caller can close
 * it on shutdown and stop the server when the window is closed.
 */
export function openAppWindow(url: string, profileDir: string, options: AppWindowOptions = {}): AppWindowHandle {
  const platform = options.platform ?? process.platform;
  const browser = findAppWindowBrowser(platform, options.env, options.home);
  if (browser) {
    try {
      mkdirSync(profileDir, { recursive: true, mode: 0o700 });
      const startedAt = Date.now();
      const minLifetimeMs = options.minLifetimeMs ?? DEFAULT_WINDOW_MIN_LIFETIME_MS;
      const child = Bun.spawn(
        [
          browser.path,
          `--app=${url}`,
          `--user-data-dir=${profileDir}`,
          "--no-first-run",
          "--no-default-browser-check",
          "--window-size=1400,920",
        ],
        { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: options.detach ?? false },
      );
      if (child.pid) {
        child.exited.then(() => {
          // An early exit is the browser launcher handing off to the real
          // window process. Only a long-lived child closing means the window closed.
          if (!shouldNotifyWindowClosed(startedAt, Date.now(), minLifetimeMs)) return;
          try {
            options.onWindowClosed?.();
          } catch {
            // ignore
          }
        });
        return {
          kind: "window",
          browser: browser.name,
          close: () => {
            try {
              child.kill();
            } catch {
              // ignore
            }
          },
        };
      }
    } catch {
      // fall through to the default browser
    }
  }
  const opened = openDefaultBrowser(url, platform);
  return {
    kind: opened ? "browser" : "none",
    browser: browser ? browser.name : "default browser",
    close: () => {},
  };
}

/** True when a JSON body is the health reply of a Hydra LLM Studio server. */
export function isHydraHealthResponse(body: unknown): boolean {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const record = body as Record<string, unknown>;
  return record.ok === true && typeof record.name === "string" && record.name.toLowerCase() === "hydrallmstudio";
}

/** Check whether a Hydra LLM Studio server already answers at this base URL. */
export async function probeExistingInstance(
  baseUrl: string,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<boolean> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 1500;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${baseUrl.replace(/\/+$/, "")}/api/health`;
    const response = await fetchImpl(url, { method: "GET", headers: { Accept: "application/json" }, signal: controller.signal });
    if (!response.ok) return false;
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return false;
    }
    return isHydraHealthResponse(body);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
