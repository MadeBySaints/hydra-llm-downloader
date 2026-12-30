import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  APP_LOG_MAX_BYTES,
  appendAppLogLine,
  formatLogLine,
  formatLogValue,
  installAppLog,
} from "../src/core/app-log.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hydra-app-log-test-"));
  tempDirs.push(dir);
  return dir;
}

type LogMethod = "log" | "warn" | "error";

function fakeConsole() {
  const calls: Array<{ method: LogMethod; args: unknown[] }> = [];
  const target = {
    log: (...args: unknown[]) => calls.push({ method: "log", args }),
    warn: (...args: unknown[]) => calls.push({ method: "warn", args }),
    error: (...args: unknown[]) => calls.push({ method: "error", args }),
  };
  return { target: target as unknown as Pick<Console, LogMethod>, calls };
}

describe("app log formatting", () => {
  test("formats strings, errors, objects and odd values", () => {
    expect(formatLogValue("plain")).toBe("plain");
    expect(formatLogValue(new Error("boom"))).toContain("Error: boom");
    expect(formatLogValue({ a: 1, b: true })).toBe('{"a":1,"b":true}');
    expect(formatLogValue(null)).toBe("null");
    expect(formatLogValue(undefined)).toBe("undefined");
    expect(formatLogValue(12n)).toBe("12");
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(formatLogValue(circular)).toBe("[object Object]");
  });

  test("adds an ISO timestamp and caps very long lines", () => {
    const line = formatLogLine(["hello", { a: 1 }], new Date("2026-12-30T12:00:00.000Z"));
    expect(line).toBe('2026-12-30T12:00:00.000Z hello {"a":1}');
    const long = formatLogLine(["x".repeat(20_000)], new Date("2026-12-30T12:00:00.000Z"));
    expect(long.endsWith("...")).toBe(true);
    expect(long.length).toBeLessThanOrEqual("2026-12-30T12:00:00.000Z ".length + 8000 + 3);
  });
});

describe("app log file", () => {
  test("appends entries, keeps complete newest lines and caps the file", () => {
    const logPath = join(tempDir(), "app.log");
    appendAppLogLine(logPath, "2026-01-01T00:00:00.000Z first line");
    expect(readFileSync(logPath, "utf8")).toBe("2026-01-01T00:00:00.000Z first line\n");

    const prefill = Array.from(
      { length: 6000 },
      (_, i) => `2026-01-01T00:00:00.000Z old line ${i} ${"y".repeat(20)}\n`,
    ).join("");
    writeFileSync(logPath, prefill);
    expect(Buffer.byteLength(prefill)).toBeGreaterThan(APP_LOG_MAX_BYTES);

    appendAppLogLine(logPath, "2026-01-02T00:00:00.000Z newest line");
    const after = readFileSync(logPath, "utf8");
    expect(statSync(logPath).size).toBeLessThanOrEqual(APP_LOG_MAX_BYTES);
    expect(after).toContain("2026-01-02T00:00:00.000Z newest line\n");
    expect(after.endsWith("\n")).toBe(true);
    expect(after.startsWith("2026-01-01T00:00:00.000Z old line ")).toBe(true);
  });

  test("write failures never throw", () => {
    const dir = tempDir();
    const blocked = join(dir, "blocked");
    writeFileSync(blocked, "not a folder");
    expect(() => appendAppLogLine(dir, "line")).not.toThrow();
    expect(() => appendAppLogLine(join(blocked, "app.log"), "line")).not.toThrow();
  });
});

describe("console mirror", () => {
  test("mirrors log, warn and error with timestamps and restores console methods on close", () => {
    const logPath = join(tempDir(), "app.log");
    const { target, calls } = fakeConsole();
    const fixed = new Date("2026-12-30T12:00:00.000Z");
    const handle = installAppLog({ logPath, target, now: () => fixed });
    expect(handle.logPath).toBe(logPath);

    target.log("hello", 42);
    target.warn("careful");
    target.error("broken", new Error("boom"));
    expect(calls.map((call) => call.method)).toEqual(["log", "warn", "error"]);
    expect(calls[0]!.args).toEqual(["hello", 42]);

    const saved = readFileSync(logPath, "utf8");
    expect(saved).toContain("2026-12-30T12:00:00.000Z hello 42\n");
    expect(saved).toContain("2026-12-30T12:00:00.000Z careful\n");
    expect(saved).toContain("2026-12-30T12:00:00.000Z broken Error: boom");
    // The original console methods are still called.
    expect(calls).toHaveLength(3);

    handle.close();
    target.log("after close");
    expect(calls).toHaveLength(4);
    expect(readFileSync(logPath, "utf8")).not.toContain("after close");
  });

  test("uses <data dir>/app.log by default", () => {
    const previous = process.env.HYDRA_DATA_DIR;
    const dir = tempDir();
    process.env.HYDRA_DATA_DIR = dir;
    const { target } = fakeConsole();
    let handle: ReturnType<typeof installAppLog> | null = null;
    try {
      handle = installAppLog({ target, now: () => new Date("2026-12-30T12:00:00.000Z") });
      target.log("default path");
      const normalized = handle.logPath.replace(/\\/g, "/").toLowerCase();
      expect(normalized.endsWith("/app.log")).toBe(true);
      expect(normalized.startsWith(dir.replace(/\\/g, "/").toLowerCase())).toBe(true);
      expect(readFileSync(handle.logPath, "utf8")).toContain("default path");
    } finally {
      handle?.close();
      if (previous === undefined) delete process.env.HYDRA_DATA_DIR;
      else process.env.HYDRA_DATA_DIR = previous;
    }
  });

  test("logging still reaches the original console when the file cannot be written", () => {
    const dir = tempDir();
    const blocked = join(dir, "blocked");
    writeFileSync(blocked, "not a folder");
    const { target, calls } = fakeConsole();
    const handle = installAppLog({ logPath: join(blocked, "app.log"), target });
    expect(() => target.error("still visible")).not.toThrow();
    expect(calls.some((call) => call.method === "error" && call.args[0] === "still visible")).toBe(true);
    handle.close();
  });
});
