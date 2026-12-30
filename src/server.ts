import { createApp } from "./app.ts";
import { installAppLog } from "./core/app-log.ts";
import { getDataDir, joinPosix } from "./core/config.ts";
import { showStartupErrorDialog } from "./core/error-dialog.ts";
import { APP_TITLE, VERSION } from "./core/version.ts";
import { shutdownManagedLlamaServer } from "./engine/llama-server.ts";
import { getDownloadManager, shutdownDownloadManagerIfStarted } from "./engine/queue.ts";
import { startTunnelFromEnv } from "./engine/tunnel.ts";
import { closeAppWindows, isAppWindowRunning, setDesktopActions, startTray, type DesktopWindowResult, type TrayHandle } from "./tray.ts";
import { openAppWindow, probeExistingInstance, type AppWindowHandle } from "./window.ts";

function parsePort(raw: string | undefined): number {
  const parsed = Number(raw ?? "18765");
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) return 18765;
  return parsed;
}

function appBaseUrl(hostname: string, port: number): string {
  const host = hostname === "localhost" ? "127.0.0.1" : hostname;
  const authority = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `http://${authority}:${port}/`;
}

function isAddressInUse(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { code?: unknown; message?: unknown };
  if (record.code === "EADDRINUSE") return true;
  return /EADDRINUSE|address already in use/i.test(String(record.message ?? error));
}

// Keep a persistent record of console output before the first startup message.
const appLog = installAppLog({ logPath: joinPosix(getDataDir(), "app.log") });

const port = parsePort(process.env.PORT);
const hostname = process.env.HOST?.trim() || "127.0.0.1";
const baseUrl = appBaseUrl(hostname, port);

const isLoopbackBind = hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
// The request guard only accepts loopback Host names. A non-loopback bind
// such as 0.0.0.0 still answers on 127.0.0.1, so probe there first.
const probeUrls = isLoopbackBind ? [baseUrl] : [appBaseUrl("127.0.0.1", port), baseUrl];

async function hasRunningInstance(): Promise<boolean> {
  for (const url of probeUrls) {
    if (await probeExistingInstance(url)) return true;
  }
  return false;
}

// Open the UI in its own app window. Set HYDRA_NO_WINDOW=1 to keep it headless
// (for tests or when the UI is opened by hand). Docker never opens a window.
const noWindow = /^(1|true|yes|on)$/i.test((process.env.HYDRA_NO_WINDOW ?? "").trim());
const inDocker = /^(1|true)$/i.test((process.env.HYDRA_IN_DOCKER ?? "").trim());
// --background starts the server and tray with no app window (used by the
// Windows startup-at-sign-in shortcut). A normal launch still opens the window.
const background = process.argv.slice(1).includes("--background");

// A second launch against a running server opens the app window for that
// server and exits cleanly. No shutdown hook is attached to this short-lived process.
function attachToRunningInstance(): never {
  if (isLoopbackBind && !noWindow && !inDocker && !background) {
    // This process exits right after opening the window, so the window process
    // must be detached to stay alive.
    const handle = openAppWindow(baseUrl, joinPosix(getDataDir(), "window-profile"), { detach: true });
    if (handle.kind === "window") {
      console.log(`${APP_TITLE} is already running. Opened the app window.`);
    } else if (handle.kind === "browser") {
      console.log(`${APP_TITLE} is already running. Opened ${baseUrl} in your default browser.`);
    } else {
      console.log(`${APP_TITLE} is already running at ${baseUrl}. Open that address in a browser.`);
    }
  } else {
    console.log(`${APP_TITLE} is already running at ${baseUrl}.`);
  }
  process.exit(0);
}

if (await hasRunningInstance()) attachToRunningInstance();

let server: ReturnType<typeof Bun.serve>;
try {
  server = Bun.serve({
    port,
    hostname,
    fetch: createApp(),
    maxRequestBodySize: 1024 * 1024,
    // Chat replies can pause while a local model loads or thinks. Bun's default
    // 10 second idle timeout would cut those streams off. 255 seconds is the max.
    idleTimeout: 255,
  });
} catch (error) {
  // A race can start the other instance between the probe and Bun.serve.
  if (isAddressInUse(error) && (await hasRunningInstance())) attachToRunningInstance();
  const message = error instanceof Error ? error.message : String(error);
  console.error(`${APP_TITLE} could not start on http://${hostname}:${port}: ${message}`);
  if (!inDocker && !noWindow) {
    await showStartupErrorDialog({
      title: APP_TITLE,
      message: `${APP_TITLE} could not start on http://${hostname}:${port}.\n\n${message}\n\nLog file: ${appLog.logPath}`,
    });
  }
  process.exit(1);
}

console.log(`${APP_TITLE} v${VERSION} listening on http://${hostname}:${server.port}`);

if (!isLoopbackBind) {
  console.warn(
    `[security] HOST=${hostname} is not loopback. The request guard still accepts loopback Host names only ` +
      "unless HYDRA_ALLOWED_HOSTS lists other host names. Do not expose this app to the internet.",
  );
}

// Optional local tunnel for Ollama pulls (compose sets HYDRA_TUNNEL_PORT=8888).
// It is not started unless that variable is set and its port is never published.
const tunnel = await startTunnelFromEnv();
if (tunnel) {
  console.log(`[tunnel] Ollama throttling tunnel listening on ${tunnel.host}:${tunnel.port}`);
}

// Desktop and background launches load the saved download queue right away so
// interrupted downloads can resume without waiting for the UI to open.
if (isLoopbackBind && !noWindow && !inDocker) {
  try {
    getDownloadManager();
  } catch (error) {
    console.warn("[downloads] Could not load the download queue:", error);
  }
}

let appWindow: AppWindowHandle | null = null;
let tray: TrayHandle | null = null;
let shuttingDown = false;

function windowProfileDir(): string {
  return joinPosix(getDataDir(), "window-profile");
}

function shutdown(): void {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    appWindow?.close();
  } catch {
    // ignore
  }
  try {
    // A full quit closes the app window too, even after an Edge handoff.
    closeAppWindows(windowProfileDir());
  } catch {
    // ignore
  }
  try {
    tray?.close();
  } catch {
    // ignore
  }
  tray = null;
  setDesktopActions(null);
  try {
    shutdownManagedLlamaServer();
  } catch {
    // ignore
  }
  try {
    shutdownDownloadManagerIfStarted();
  } catch {
    // ignore
  }
  try {
    tunnel?.close();
  } catch {
    // ignore
  }
  try {
    server.stop(true);
  } catch {
    // ignore
  }
  process.exit(0);
}

/** Open the app window. */
function openMainWindow(): DesktopWindowResult {
  const handle = openAppWindow(baseUrl, windowProfileDir(), { onWindowClosed: handleWindowClosed });
  appWindow = handle.kind === "none" ? null : handle;
  return { opened: handle.kind !== "none", kind: handle.kind, browser: handle.browser };
}

/** The app window closed. Keep running in the tray when one is shown. */
function handleWindowClosed(): void {
  appWindow = null;
  if (!tray) {
    shutdown();
    return;
  }
  console.log(`The app window closed. ${APP_TITLE} is still running in the system tray. Use the tray menu to open the window or to quit.`);
}

if (isLoopbackBind && !noWindow && !inDocker) {
  // Windows gets a tray icon, so closing the window keeps downloads running.
  // Elsewhere (or if the tray helper does not start), closing the window quits.
  tray = startTray({ url: baseUrl, exePath: process.execPath, logPath: joinPosix(getDataDir(), "tray.log") });
  if (background) {
    // Startup at sign-in: keep the server and tray running with no app window.
    if (tray) {
      console.log(`${APP_TITLE} started in the background. Use the tray menu to open Hydra LLM Studio or to quit fully.`);
    } else {
      console.log(`${APP_TITLE} started in the background at ${baseUrl}.`);
    }
  } else {
    const opened = openMainWindow();
    if (opened.kind === "window") {
      const closeHint = tray ? "Close the window to keep it running in the system tray." : "Close the window to quit.";
      console.log(`${APP_TITLE} opened in its own window (${opened.browser}). ${closeHint}`);
    } else if (opened.kind === "browser") {
      console.log(`${APP_TITLE} opened in your default browser: ${baseUrl}`);
    } else {
      console.log(`Open ${baseUrl} in a browser to use ${APP_TITLE}.`);
    }
    if (tray) {
      console.log("System tray icon is active. Use the tray menu to open Hydra LLM Studio or to quit fully.");
    }
  }
  if (tray) {
    setDesktopActions({
      openWindow: async () => {
        // The launcher process can exit early after handing the window to an
        // existing Edge process, so ask Windows whether the app profile is in use.
        if (await isAppWindowRunning(windowProfileDir())) return { opened: false, kind: "already-open" };
        return openMainWindow();
      },
      // Give the HTTP reply a moment to leave before stopping the server.
      quit: () => {
        setTimeout(() => shutdown(), 250);
      },
    });
  }
}

process.on("uncaughtException", (error) => {
  console.error("[fatal] Uncaught exception:", error);
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  console.error("[fatal] Unhandled promise rejection:", reason);
});

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
