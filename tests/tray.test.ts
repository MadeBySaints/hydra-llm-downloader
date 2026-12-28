import { afterEach, describe, expect, test } from "bun:test";
import { createApp } from "../src/app.ts";
import {
  buildTrayScript,
  closeAppWindows,
  desktopOpenWindow,
  desktopQuit,
  encodePowerShellCommand,
  isAppWindowRunning,
  powershellExePath,
  setDesktopActions,
  startTray,
} from "../src/tray.ts";

afterEach(() => {
  setDesktopActions(null);
});

async function post(path: string): Promise<Response> {
  const app = createApp();
  return app(
    new Request(`http://127.0.0.1:18765${path}`, {
      method: "POST",
      headers: { host: "127.0.0.1:18765" },
    }),
  );
}

describe("system tray helper", () => {
  test("script points at the server, the menu labels and the local endpoints", () => {
    const script = buildTrayScript({
      url: "http://127.0.0.1:18765/",
      exePath: "C:\\Apps\\Hydra's\\HydraLLMStudio.exe",
    });
    // The trailing slash is dropped so '/api/...' paths never become '//api/...'.
    expect(script).toContain("$baseUrl = 'http://127.0.0.1:18765'");
    expect(script).not.toContain("$baseUrl = 'http://127.0.0.1:18765/'");
    expect(script).toContain("$exePath = 'C:\\Apps\\Hydra''s\\HydraLLMStudio.exe'");
    expect(script).toContain("'Open Hydra LLM Studio'");
    expect(script).toContain("'Quit Hydra LLM Studio'");
    expect(script).toContain("'/api/desktop/open-window'");
    expect(script).toContain("'/api/desktop/quit'");
    expect(script).toContain("'/api/health'");
    expect(script).not.toContain("__HYDRA_URL__");
    expect(script).not.toContain("__HYDRA_EXE__");
  });

  test("command is encoded as UTF-16LE base64 for powershell -EncodedCommand", () => {
    const script = "Write-Output 'ok'";
    const encoded = encodePowerShellCommand(script);
    expect(Buffer.from(encoded, "base64").toString("utf16le")).toBe(script);
  });

  test("uses Windows PowerShell under SystemRoot", () => {
    expect(powershellExePath({ SystemRoot: "D:\\Win" }).toLowerCase()).toContain("system32");
    expect(powershellExePath({ SystemRoot: "D:\\Win" }).toLowerCase()).toContain("powershell.exe");
    expect(powershellExePath({})).toContain("powershell.exe");
  });

  test("startTray returns null on other systems and when PowerShell is missing", () => {
    expect(startTray({ url: "http://127.0.0.1:18765/", platform: "linux" })).toBeNull();
    expect(startTray({ url: "http://127.0.0.1:18765/", platform: "win32", env: { SystemRoot: "Z:\\no-such-root" } })).toBeNull();
  });

  test("isAppWindowRunning is false on other systems and without PowerShell", async () => {
    expect(await isAppWindowRunning("C:/data/window-profile", { platform: "linux" })).toBe(false);
    expect(
      await isAppWindowRunning("C:/data/window-profile", { platform: "win32", env: { SystemRoot: "Z:\\no-such-root" } }),
    ).toBe(false);
  });

  test("closeAppWindows does nothing on other systems and without PowerShell", () => {
    expect(closeAppWindows("C:/data/window-profile", { platform: "linux" })).toBe(false);
    expect(
      closeAppWindows("C:/data/window-profile", { platform: "win32", env: { SystemRoot: "Z:\\no-such-root" } }),
    ).toBe(false);
  });
});

describe("desktop controls", () => {
  test("return null/false when no desktop controls are registered", async () => {
    expect(await desktopOpenWindow()).toBeNull();
    expect(desktopQuit()).toBe(false);
  });

  test("call the registered open and quit actions", async () => {
    let opened = 0;
    let quit = 0;
    setDesktopActions({
      openWindow: async () => {
        opened++;
        return { opened: true, kind: "window" };
      },
      quit: () => {
        quit++;
      },
    });
    expect(await desktopOpenWindow()).toEqual({ opened: true, kind: "window" });
    expect(desktopQuit()).toBe(true);
    expect(opened).toBe(1);
    expect(quit).toBe(1);
  });

  test("routes answer 409 without desktop controls (headless mode)", async () => {
    expect((await post("/api/desktop/open-window")).status).toBe(409);
    expect((await post("/api/desktop/quit")).status).toBe(409);
  });

  test("routes open the window and quit through the registered controls", async () => {
    let opened = 0;
    let quit = 0;
    setDesktopActions({
      openWindow: () => {
        opened++;
        return { opened: true, kind: "window" };
      },
      quit: () => {
        quit++;
      },
    });

    const openRes = await post("/api/desktop/open-window");
    expect(openRes.status).toBe(200);
    expect(await openRes.json()).toEqual({ ok: true, opened: true, kind: "window" });

    const quitRes = await post("/api/desktop/quit");
    expect(quitRes.status).toBe(200);
    expect(await quitRes.json()).toEqual({ ok: true });
    expect(opened).toBe(1);
    expect(quit).toBe(1);
  });
});
