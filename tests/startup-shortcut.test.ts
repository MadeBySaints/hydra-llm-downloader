import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getStartupStatus,
  setStartupEnabled,
  startupFolder,
  startupShortcutPath,
  StartupShortcutError,
  type StartupPowerShellCall,
  type StartupShortcutOptions,
} from "../src/core/startup-shortcut.ts";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hydra-startup-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fakeRunner(calls: StartupPowerShellCall[], options: { fail?: string; skipCreate?: boolean } = {}) {
  return (call: StartupPowerShellCall) => {
    calls.push(call);
    if (options.fail) return { exitCode: 1, stderr: options.fail };
    const link = call.env.HYDRA_STARTUP_LINK;
    if (call.script.includes("CreateShortcut")) {
      if (!options.skipCreate) writeFileSync(link, "fake shortcut");
    } else if (call.script.includes("Remove-Item")) {
      rmSync(link, { force: true });
    }
    return { exitCode: 0 };
  };
}

const PACKAGED_EXE = "C:\\Program Files\\Hydra's App\\HydraLLMStudio.exe";

describe("startup shortcut status", () => {
  test("is unsupported on other systems, in Docker and outside the packaged app", () => {
    const startupDir = tempDir();
    expect(getStartupStatus({ platform: "linux", startupDir }).supported).toBe(false);
    expect(getStartupStatus({ platform: "darwin", startupDir }).supported).toBe(false);
    const notPackaged = getStartupStatus({
      platform: "win32",
      execPath: "/usr/bin/bun",
      startupDir,
      env: {},
    });
    expect(notPackaged.supported).toBe(false);
    expect(notPackaged.reason).toContain("installed Windows app");
    const docker = getStartupStatus({
      platform: "win32",
      execPath: PACKAGED_EXE,
      startupDir,
      env: { HYDRA_IN_DOCKER: "1" },
    });
    expect(docker.supported).toBe(false);
    expect(docker.reason).toContain("Docker");
  });

  test("finds the per-user Startup folder from APPDATA", () => {
    const folder = startupFolder({
      platform: "win32",
      env: { APPDATA: "C:\\Users\\me\\AppData\\Roaming" },
    });
    expect(folder.split(/[\\/]/).slice(-5)).toEqual(["Microsoft", "Windows", "Start Menu", "Programs", "Startup"]);
    const link = startupShortcutPath({
      platform: "win32",
      env: { APPDATA: "C:\\Users\\me\\AppData\\Roaming" },
    });
    expect(link.split(/[\\/]/).slice(-1)).toEqual(["Hydra LLM Studio.lnk"]);
    expect(startupShortcutPath({ platform: "linux" })).toBe("");
  });

  test("reports enabled only when the shortcut file exists", () => {
    const startupDir = tempDir();
    const linkPath = join(startupDir, "Hydra LLM Studio.lnk");
    const options: StartupShortcutOptions = {
      platform: "win32",
      execPath: PACKAGED_EXE,
      startupDir,
      env: {},
    };
    expect(getStartupStatus(options)).toEqual({ supported: true, enabled: false, path: linkPath });
    writeFileSync(linkPath, "fake shortcut");
    expect(getStartupStatus(options)).toEqual({ supported: true, enabled: true, path: linkPath });
  });
});

describe("startup shortcut creation and removal", () => {
  test("creates the shortcut through fixed PowerShell using env values for paths", () => {
    const startupDir = tempDir();
    const calls: StartupPowerShellCall[] = [];
    const options: StartupShortcutOptions = {
      platform: "win32",
      execPath: PACKAGED_EXE,
      startupDir,
      env: { SystemRoot: "C:\\Windows" },
      runPowerShell: fakeRunner(calls),
    };

    const on = setStartupEnabled(true, options);
    expect(on.supported).toBe(true);
    expect(on.enabled).toBe(true);
    expect(existsSync(on.path!)).toBe(true);
    expect(calls).toHaveLength(1);

    const call = calls[0]!;
    expect(call.exe.toLowerCase()).toContain("powershell.exe");
    expect(call.script).toContain("WScript.Shell");
    expect(call.script).toContain("$shortcut.Arguments = '--background'");
    expect(call.script).toContain("$shortcut.Save()");
    // User paths are passed only with the environment, never inside the script.
    expect(call.script).not.toContain(PACKAGED_EXE);
    expect(call.script).not.toContain(startupDir);
    expect(call.script).not.toContain("Hydra's");
    expect(call.env.HYDRA_STARTUP_LINK).toBe(join(startupDir, "Hydra LLM Studio.lnk"));
    expect(call.env.HYDRA_STARTUP_TARGET).toBe(PACKAGED_EXE);
    expect(call.env.HYDRA_STARTUP_WORKDIR).toBe("C:\\Program Files\\Hydra's App");

    const off = setStartupEnabled(false, options);
    expect(off.enabled).toBe(false);
    expect(existsSync(off.path!)).toBe(false);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.script).toContain("Remove-Item");
    expect(calls[1]!.script).not.toContain(startupDir);
    expect(calls[1]!.env.HYDRA_STARTUP_LINK).toBe(join(startupDir, "Hydra LLM Studio.lnk"));

    // Turning it off again when the shortcut is already gone does not call PowerShell.
    expect(setStartupEnabled(false, options).enabled).toBe(false);
    expect(calls).toHaveLength(2);
  });

  test("rejects unsupported modes and reports PowerShell failures cleanly", () => {
    const startupDir = tempDir();
    const unsupported: StartupShortcutOptions = { platform: "linux", startupDir, env: {} };
    expect(() => setStartupEnabled(true, unsupported)).toThrow(StartupShortcutError);
    try {
      setStartupEnabled(true, unsupported);
    } catch (error) {
      expect((error as StartupShortcutError).status).toBe(409);
    }

    const calls: StartupPowerShellCall[] = [];
    const failed = setStartupEnabled.bind(null, true, {
      platform: "win32",
      execPath: PACKAGED_EXE,
      startupDir,
      env: {},
      runPowerShell: fakeRunner(calls, { fail: "first line\nAccess is denied." }),
    } as StartupShortcutOptions);
    expect(failed).toThrow(/Access is denied/);
    try {
      failed();
    } catch (error) {
      expect(error).toBeInstanceOf(StartupShortcutError);
      expect((error as StartupShortcutError).status).toBe(500);
    }

    const quietFailure = setStartupEnabled.bind(null, true, {
      platform: "win32",
      execPath: PACKAGED_EXE,
      startupDir,
      env: {},
      runPowerShell: fakeRunner(calls, { skipCreate: true }),
    } as StartupShortcutOptions);
    expect(quietFailure).toThrow(/did not create/);
  });
});
