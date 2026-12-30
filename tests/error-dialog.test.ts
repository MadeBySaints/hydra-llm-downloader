import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildErrorDialogScript,
  encodePowerShellCommand,
  showStartupErrorDialog,
  windowsPowerShellPath,
  type ErrorDialogProcess,
} from "../src/core/error-dialog.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fakePowerShellFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "hydra-error-dialog-test-"));
  tempDirs.push(dir);
  const exe = join(dir, "powershell.exe");
  writeFileSync(exe, "placeholder");
  return exe;
}

describe("startup error dialog script", () => {
  test("shows a native error message box and escapes single quotes", () => {
    const script = buildErrorDialogScript("Hydra's App", "It's broken\nLine 2");
    expect(script).toContain("Add-Type -AssemblyName System.Windows.Forms");
    expect(script).toContain("[System.Windows.Forms.MessageBox]::Show(");
    expect(script).toContain("'Hydra''s App'");
    expect(script).toContain("'It''s broken\nLine 2'");
    expect(script).toContain("MessageBoxButtons]::OK");
    expect(script).toContain("MessageBoxIcon]::Error");
  });

  test("encodes UTF-16LE base64 for powershell -EncodedCommand", () => {
    const script = "Write-Output 'ok'";
    const encoded = encodePowerShellCommand(script);
    expect(Buffer.from(encoded, "base64").toString("utf16le")).toBe(script);
  });

  test("finds Windows PowerShell under SystemRoot", () => {
    const path = windowsPowerShellPath({ SystemRoot: "D:\\Win" }).toLowerCase();
    expect(path).toContain("system32");
    expect(path).toContain("powershell.exe");
    expect(windowsPowerShellPath({})).toContain("powershell.exe");
  });
});

describe("startup error dialog launcher", () => {
  test("does nothing on other platforms", async () => {
    let spawns = 0;
    const ok = await showStartupErrorDialog({
      title: "Hydra",
      message: "failed",
      platform: "linux",
      spawn: () => {
        spawns += 1;
        return { exited: Promise.resolve(0) };
      },
    });
    expect(ok).toBe(false);
    expect(spawns).toBe(0);
  });

  test("does nothing when powershell is missing", async () => {
    let spawns = 0;
    const ok = await showStartupErrorDialog({
      title: "Hydra",
      message: "failed",
      platform: "win32",
      powershellPath: "Z:\\no-such-root\\powershell.exe",
      spawn: () => {
        spawns += 1;
        return { exited: Promise.resolve(0) };
      },
    });
    expect(ok).toBe(false);
    expect(spawns).toBe(0);
  });

  test("starts a hidden PowerShell message box and waits for it", async () => {
    const exe = fakePowerShellFile();
    let seenArgv: string[] = [];
    const seenOptions: Array<Record<string, unknown>> = [];
    const ok = await showStartupErrorDialog({
      title: "Hydra LLM Studio",
      message: "Could not start on port 18765.",
      platform: "win32",
      powershellPath: exe,
      spawn: (argv, options) => {
        seenArgv = argv;
        seenOptions.push(options);
        return { pid: 1234, exited: Promise.resolve(0) } satisfies ErrorDialogProcess;
      },
    });
    expect(ok).toBe(true);
    expect(seenArgv[0]).toBe(exe);
    expect(seenArgv).toContain("-WindowStyle");
    expect(seenArgv).toContain("Hidden");
    expect(seenArgv).toContain("-EncodedCommand");
    expect(seenOptions[0]).toEqual({ stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true });
    const encoded = seenArgv[seenArgv.indexOf("-EncodedCommand") + 1]!;
    const script = Buffer.from(encoded, "base64").toString("utf16le");
    expect(script).toContain("Hydra LLM Studio");
    expect(script).toContain("Could not start on port 18765.");
  });

  test("kills a dialog that stays open past the timeout", async () => {
    const exe = fakePowerShellFile();
    let killed = 0;
    const started = Date.now();
    const ok = await showStartupErrorDialog({
      title: "Hydra",
      message: "failed",
      platform: "win32",
      powershellPath: exe,
      timeoutMs: 25,
      spawn: () => ({
        pid: 4321,
        exited: new Promise<number>(() => {}),
        kill: () => {
          killed += 1;
        },
      }),
    });
    expect(ok).toBe(true);
    expect(killed).toBe(1);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  test("returns false and never throws when the spawn fails", async () => {
    const exe = fakePowerShellFile();
    const ok = await showStartupErrorDialog({
      title: "Hydra",
      message: "failed",
      platform: "win32",
      powershellPath: exe,
      spawn: () => {
        throw new Error("access denied");
      },
    });
    expect(ok).toBe(false);
  });
});
