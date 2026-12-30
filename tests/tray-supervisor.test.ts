import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TRAY_LOG_MAX_BYTES,
  appendTrayLogLine,
  buildTrayScript,
  classifyTrayExit,
  createTraySupervisor,
  formatTrayExitReason,
  parseTrayStopMessage,
  type TrayProcess,
  type TraySupervisorDeps,
} from "../src/tray.ts";

class FakeProcess implements TrayProcess {
  pid: number;
  exited: Promise<number>;
  killed = false;
  stderr?: ReadableStream<Uint8Array> | null;
  private settle!: (code: number) => void;

  constructor(pid: number, stderr?: ReadableStream<Uint8Array> | null) {
    this.pid = pid;
    this.stderr = stderr;
    this.exited = new Promise<number>((resolve) => {
      this.settle = resolve;
    });
  }

  kill(): void {
    this.killed = true;
  }

  exit(code: number): void {
    this.settle(code);
  }
}

function stderrStream(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeClock() {
  let current = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => current,
    setTimer: (fn: () => void, ms: number) => {
      const id = nextId++;
      timers.set(id, { at: current + ms, fn });
      return id;
    },
    clearTimer: (handle: unknown) => {
      timers.delete(handle as number);
    },
    pendingDelays: () => [...timers.values()].map((timer) => timer.at - current),
    advance: async (ms: number) => {
      const target = current + ms;
      for (;;) {
        let dueId: number | null = null;
        let dueAt = Number.POSITIVE_INFINITY;
        for (const [id, timer] of timers) {
          if (timer.at <= target && timer.at < dueAt) {
            dueAt = timer.at;
            dueId = id;
          }
        }
        if (dueId === null) break;
        const timer = timers.get(dueId)!;
        timers.delete(dueId);
        current = timer.at;
        timer.fn();
        await flush();
      }
      current = target;
      await flush();
    },
  };
}

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hydra-tray-test-"));
  tempDirs.push(dir);
  return dir;
}

describe("tray exit reasons", () => {
  test("formats exit code, uptime and helper stderr", () => {
    expect(formatTrayExitReason({ code: 1, stderr: "Hydra tray helper error: boom\n", uptimeMs: 450 })).toBe(
      "exit code 1 after 450 ms: Hydra tray helper error: boom",
    );
    expect(
      formatTrayExitReason({ code: 0, stderr: "Hydra tray helper stopped: server health check failed\n", uptimeMs: 6100 }),
    ).toBe("exit code 0 after 6.1 s: Hydra tray helper stopped: server health check failed");
    expect(formatTrayExitReason({ code: 1, stderr: "", uptimeMs: 2000 })).toBe(
      "exit code 1 after 2 s, no error output (likely terminated)",
    );
    expect(formatTrayExitReason({ code: 1 })).toBe("exit code 1, no error output (likely terminated)");
    expect(formatTrayExitReason({ code: 0, stderr: "   \n" })).toBe("exit code 0, no error output (helper stopped)");
    expect(formatTrayExitReason({ code: null })).toBe("unknown exit code, no error output (likely terminated)");
    expect(formatTrayExitReason({ code: 1, signal: "SIGKILL", uptimeMs: 1000 })).toBe(
      "exit code 1, signal SIGKILL after 1 s, no error output (likely terminated)",
    );
  });

  test("ignores PowerShell CLIXML framing when the helper is force-killed", () => {
    expect(formatTrayExitReason({ code: 255, stderr: "#< CLIXML\r\n", uptimeMs: 27200 })).toBe(
      "exit code 255 after 27.2 s, no error output (likely terminated)",
    );
    expect(formatTrayExitReason({ code: 0, stderr: "#< CLIXML\r\n" })).toBe(
      "exit code 0, no error output (helper stopped)",
    );
    // CLIXML frame without error text (for example a truncated tail) is not a reason.
    expect(
      formatTrayExitReason({ code: 255, stderr: '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"></Objs>\r\n' }),
    ).toBe("exit code 255, no error output (likely terminated)");
  });

  test("decodes CLIXML error payloads into the exit reason", () => {
    const stderr =
      '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><S S="Error">The pipeline has been stopped._x000D__x000A_</S></Objs>\r\n';
    expect(formatTrayExitReason({ code: 255, stderr, uptimeMs: 27200 })).toBe(
      "exit code 255 after 27.2 s: The pipeline has been stopped.",
    );
    expect(
      formatTrayExitReason({
        code: 1,
        stderr: '#< CLIXML\r\n<Objs><S S="Error">&lt;tag&gt; &amp; things_x0009_ok</S></Objs>',
      }),
    ).toBe("exit code 1: <tag> & things\tok");
  });

  test("ignores bare numeric stderr noise such as -1 and keeps real reasons", () => {
    expect(formatTrayExitReason({ code: 0, stderr: "-1\r\n", uptimeMs: 1500 })).toBe(
      "exit code 0 after 1.5 s, no error output (helper stopped)",
    );
    expect(formatTrayExitReason({ code: 1, stderr: "-1\nHydra tray helper error: boom\n" })).toBe(
      "exit code 1: Hydra tray helper error: boom",
    );
    expect(formatTrayExitReason({ code: 255, stderr: "#< CLIXML\r\n-1\r\n" })).toBe(
      "exit code 255, no error output (likely terminated)",
    );
  });

  test("parses clean stop messages and classifies expected stops", () => {
    const quit = "Hydra tray helper stopped: quit requested from the tray menu\n";
    expect(parseTrayStopMessage(quit)).toBe("quit requested from the tray menu");
    expect(classifyTrayExit({ code: 0, stderr: quit })).toEqual({
      kind: "quit",
      unexpected: false,
      restart: false,
      detail: "quit requested from the tray menu",
    });

    const health = "Hydra tray helper stopped: server health check failed after retries\n";
    expect(classifyTrayExit({ code: 0, stderr: health })).toEqual({
      kind: "health-check",
      unexpected: false,
      restart: true,
      detail: "server health check failed after retries",
    });

    const stopped = "Hydra tray helper stopped: server shut down\n";
    expect(classifyTrayExit({ code: 0, stderr: stopped })).toEqual({
      kind: "stopped",
      unexpected: false,
      restart: false,
      detail: "server shut down",
    });

    // Old helpers could leave only "-1" on stderr with exit code 0. Treat it as a
    // clean stop (not a crash) and start a fresh helper.
    expect(parseTrayStopMessage("-1\r\n")).toBeNull();
    expect(classifyTrayExit({ code: 0, stderr: "-1\r\n", uptimeMs: 6000 })).toEqual({
      kind: "stopped",
      unexpected: false,
      restart: true,
      detail: "helper exited cleanly without a stop message",
    });

    expect(classifyTrayExit({ code: 1, stderr: "Hydra tray helper error: boom\n", uptimeMs: 500 })).toEqual({
      kind: "error",
      unexpected: true,
      restart: true,
      detail: "exit code 1 after 500 ms: Hydra tray helper error: boom",
    });
    expect(classifyTrayExit({ code: 255, stderr: "#< CLIXML\r\n", uptimeMs: 2000 }).unexpected).toBe(true);
  });

  test("keeps only the last non-empty stderr line and caps oversized text", () => {
    expect(formatTrayExitReason({ code: 1, stderr: "first line\r\n  second line  \n\nthird line\n" })).toBe(
      "exit code 1: third line",
    );
    const long = `${"x".repeat(1000)}TAIL-END`;
    const reason = formatTrayExitReason({ code: 1, stderr: long });
    expect(reason.endsWith("TAIL-END")).toBe(true);
    expect(reason).toContain("...");
    expect(reason.length).toBeLessThanOrEqual("exit code 1: ".length + 3 + 400);
  });
});

describe("tray helper script exit reporting", () => {
  test("wraps the body in try/catch and reports why it stopped", () => {
    const script = buildTrayScript({ url: "http://127.0.0.1:18765/", exePath: "C:\\Apps\\HydraLLMStudio.exe" });
    expect(script.indexOf("try {")).toBeGreaterThanOrEqual(0);
    expect(script.indexOf("try {")).toBeLessThan(script.indexOf("Add-Type -AssemblyName System.Windows.Forms"));
    expect(script).toContain("[Console]::Error.WriteLine('Hydra tray helper error: ' + $_.Exception.Message)");
    expect(script).toContain("exit 1");
    expect(script).toContain("[Console]::Error.WriteLine('Hydra tray helper stopped: ' + $script:hydraTrayStopReason)");
    expect(script).toContain("$script:hydraTrayStopReason = 'server health check failed after retries'");
    expect(script).toContain("$script:hydraTrayStopReason = 'quit requested from the tray menu'");
    expect(script).toContain("$script:hydraTrayFailures -ge 3");
    expect(script).toContain("$script:hydraTrayFailures = 0");
    expect(script).toContain('"TaskbarCreated"');
    expect(script).toContain("HydraTaskbarWatcher");
    expect(script).toContain("$watcher.Dispose()");
    expect(script).toContain("exit 0");
    // Braces are balanced in the generated script.
    const opens = (script.match(/\{/g) ?? []).length;
    const closes = (script.match(/\}/g) ?? []).length;
    expect(opens).toBe(closes);
  });
});

describe("tray supervisor", () => {
  test("returns null when the first helper cannot start", () => {
    const logs: string[] = [];
    let timers = 0;
    const base: TraySupervisorDeps = {
      spawnHelper: () => null,
      log: (line) => logs.push(line),
      setTimer: () => {
        timers++;
        return 1;
      },
      clearTimer: () => {},
    };
    expect(createTraySupervisor(base)).toBeNull();
    expect(
      createTraySupervisor({
        ...base,
        spawnHelper: () => {
          throw new Error("no powershell");
        },
      }),
    ).toBeNull();
    expect(logs).toEqual([]);
    expect(timers).toBe(0);
  });

  test("restarts the helper after an unexpected exit and logs why it exited", async () => {
    const clock = makeClock();
    const logPath = join(tempDir(), "tray.log");
    const processes: FakeProcess[] = [];
    const logs: string[] = [];
    const handle = createTraySupervisor({
      spawnHelper: () => {
        const proc = new FakeProcess(100 + processes.length + 1);
        if (processes.length === 0) proc.stderr = stderrStream("Hydra tray helper error: icon load failed\n");
        processes.push(proc);
        return proc;
      },
      log: (line) => logs.push(line),
      logPath,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    expect(handle).not.toBeNull();
    expect(handle!.pid).toBe(101);
    expect(processes).toHaveLength(1);

    await clock.advance(5000);
    processes[0].exit(1);
    await flush();

    expect(
      logs.some(
        (line) =>
          line.includes("[tray]") &&
          line.includes("pid 101") &&
          line.includes("exit code 1") &&
          line.includes("after 5 s") &&
          line.includes("icon load failed"),
      ),
    ).toBe(true);
    expect(logs.some((line) => line.includes("Restarting the tray helper in 1 s (attempt 1)."))).toBe(true);
    expect(clock.pendingDelays()).toEqual([1000]);
    expect(processes).toHaveLength(1);

    await clock.advance(999);
    expect(processes).toHaveLength(1);
    await clock.advance(1);
    expect(processes).toHaveLength(2);
    expect(processes[1].pid).toBe(102);
    expect(logs.some((line) => line.includes("Tray helper restarted (pid 102, attempt 1)."))).toBe(true);

    const saved = readFileSync(logPath, "utf8");
    expect(saved).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \[tray\] /);
    expect(saved).toContain("Tray helper exited unexpectedly (pid 101)");
    expect(saved).toContain("Restarting the tray helper in 1 s (attempt 1).");
    expect(saved).toContain("Tray helper restarted (pid 102, attempt 1).");

    handle!.close();
    expect(processes[1].killed).toBe(true);
  });

  test("a tray-menu Quit is logged as a clean stop and never restarts", async () => {
    const clock = makeClock();
    const processes: FakeProcess[] = [];
    const logs: string[] = [];
    const handle = createTraySupervisor({
      spawnHelper: () => {
        const proc = new FakeProcess(700 + processes.length);
        if (processes.length === 0) {
          proc.stderr = stderrStream("Hydra tray helper stopped: quit requested from the tray menu\n");
        }
        processes.push(proc);
        return proc;
      },
      log: (line) => logs.push(line),
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    expect(handle).not.toBeNull();

    await clock.advance(4000);
    processes[0].exit(0);
    await flush();

    expect(logs.some((line) => line.includes("Tray helper stopped (pid 700): quit requested from the tray menu"))).toBe(true);
    expect(logs.some((line) => line.includes("exited unexpectedly"))).toBe(false);
    expect(logs.some((line) => line.includes("Restarting"))).toBe(false);
    expect(clock.pendingDelays()).toEqual([]);
    await clock.advance(60_000);
    expect(processes).toHaveLength(1);
    handle!.close();
  });

  test("a clean health-check stop is not a crash and starts one fresh helper", async () => {
    const clock = makeClock();
    const processes: FakeProcess[] = [];
    const logs: string[] = [];
    const handle = createTraySupervisor({
      spawnHelper: () => {
        const proc = new FakeProcess(800 + processes.length);
        if (processes.length === 0) {
          proc.stderr = stderrStream("Hydra tray helper stopped: server health check failed after retries\n");
        }
        processes.push(proc);
        return proc;
      },
      log: (line) => logs.push(line),
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    expect(handle).not.toBeNull();

    await clock.advance(20_000);
    processes[0].exit(0);
    await flush();

    expect(
      logs.some(
        (line) =>
          line.includes("Tray helper stopped (pid 800): server health check failed after retries") &&
          line.includes("after 20 s"),
      ),
    ).toBe(true);
    expect(logs.some((line) => line.includes("exited unexpectedly"))).toBe(false);
    expect(clock.pendingDelays()).toEqual([1000]);
    await clock.advance(1000);
    expect(processes).toHaveLength(2);
    expect(processes[1].pid).toBe(801);
    handle!.close();
  });

  test("exit code 0 with only -1 on stderr is not reported as an unexpected crash", async () => {
    const clock = makeClock();
    const processes: FakeProcess[] = [];
    const logs: string[] = [];
    const handle = createTraySupervisor({
      spawnHelper: () => {
        const proc = new FakeProcess(900 + processes.length);
        if (processes.length === 0) proc.stderr = stderrStream("-1\r\n");
        processes.push(proc);
        return proc;
      },
      log: (line) => logs.push(line),
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    expect(handle).not.toBeNull();

    await clock.advance(6000);
    processes[0].exit(0);
    await flush();

    expect(logs.some((line) => line.includes("Tray helper stopped (pid 900)"))).toBe(true);
    expect(logs.some((line) => line.includes("exited unexpectedly"))).toBe(false);
    expect(logs.some((line) => line.includes(": -1"))).toBe(false);
    expect(clock.pendingDelays()).toEqual([1000]);
    await clock.advance(1000);
    expect(processes).toHaveLength(2);
    handle!.close();
  });

  test("close() kills a live helper, cancels a pending restart and never restarts", async () => {
    const clock = makeClock();
    const processes: FakeProcess[] = [];
    const logs: string[] = [];
    const handle = createTraySupervisor({
      spawnHelper: () => {
        const proc = new FakeProcess(200 + processes.length + 1);
        processes.push(proc);
        return proc;
      },
      log: (line) => logs.push(line),
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    expect(handle).not.toBeNull();

    handle!.close();
    handle!.close();
    expect(processes[0].killed).toBe(true);
    expect(clock.pendingDelays()).toEqual([]);
    processes[0].exit(0);
    await flush();
    expect(logs).toEqual([]);
    await clock.advance(60_000);
    expect(processes).toHaveLength(1);

    // close() while a restart timer is pending cancels the timer.
    const clock2 = makeClock();
    const processes2: FakeProcess[] = [];
    const logs2: string[] = [];
    const handle2 = createTraySupervisor({
      spawnHelper: () => {
        const proc = new FakeProcess(300 + processes2.length + 1);
        processes2.push(proc);
        return proc;
      },
      log: (line) => logs2.push(line),
      now: clock2.now,
      setTimer: clock2.setTimer,
      clearTimer: clock2.clearTimer,
    });
    await clock2.advance(1000);
    processes2[0].exit(1);
    await flush();
    expect(clock2.pendingDelays()).toEqual([1000]);
    handle2!.close();
    expect(clock2.pendingDelays()).toEqual([]);
    await clock2.advance(120_000);
    expect(processes2).toHaveLength(1);
    expect(logs2.filter((line) => line.includes("Restarting")).length).toBe(1);
  });

  test("doubles the restart delay up to 30 s and resets after 30 s of stable running", async () => {
    const clock = makeClock();
    const processes: FakeProcess[] = [];
    const logs: string[] = [];
    const handle = createTraySupervisor({
      spawnHelper: () => {
        const proc = new FakeProcess(400 + processes.length + 1);
        processes.push(proc);
        return proc;
      },
      log: (line) => logs.push(line),
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    expect(handle).not.toBeNull();

    const delays: number[] = [];
    for (let i = 0; i < 7; i++) {
      const proc = processes[processes.length - 1];
      await clock.advance(500);
      const before = processes.length;
      proc.exit(1);
      await flush();
      const pending = clock.pendingDelays();
      expect(pending).toHaveLength(1);
      delays.push(pending[0]);
      await clock.advance(pending[0]);
      expect(processes).toHaveLength(before + 1);
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);

    const stable = processes[processes.length - 1];
    await clock.advance(30_000);
    expect(clock.pendingDelays()).toEqual([]);
    stable.exit(1);
    await flush();
    expect(clock.pendingDelays()).toEqual([1000]);
    expect(logs[logs.length - 1]).toContain("Restarting the tray helper in 1 s (attempt 1).");
    handle!.close();
  });

  test("logs a failed restart spawn and retries with backoff", async () => {
    const clock = makeClock();
    const processes: FakeProcess[] = [];
    const logs: string[] = [];
    let spawnCalls = 0;
    const handle = createTraySupervisor({
      spawnHelper: () => {
        spawnCalls++;
        if (spawnCalls === 1) {
          const proc = new FakeProcess(501);
          processes.push(proc);
          return proc;
        }
        if (spawnCalls === 2) return null;
        if (spawnCalls === 3) throw new Error("access denied");
        const proc = new FakeProcess(502);
        processes.push(proc);
        return proc;
      },
      log: (line) => logs.push(line),
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    expect(handle).not.toBeNull();

    await clock.advance(1000);
    processes[0].exit(1);
    await flush();
    expect(clock.pendingDelays()).toEqual([1000]);

    await clock.advance(1000); // spawn call 2 returns null
    expect(spawnCalls).toBe(2);
    expect(processes).toHaveLength(1);
    expect(logs.some((line) => line.includes("Could not restart the tray helper."))).toBe(true);
    expect(clock.pendingDelays()).toEqual([2000]);

    await clock.advance(2000); // spawn call 3 throws
    expect(spawnCalls).toBe(3);
    expect(logs.some((line) => line.includes("Could not restart the tray helper: access denied."))).toBe(true);
    expect(clock.pendingDelays()).toEqual([4000]);

    await clock.advance(4000); // spawn call 4 succeeds
    expect(spawnCalls).toBe(4);
    expect(processes.map((proc) => proc.pid)).toEqual([501, 502]);
    expect(logs.some((line) => line.includes("Tray helper restarted (pid 502, attempt 3)."))).toBe(true);
    handle!.close();
  });
});

describe("tray log file", () => {
  test("appends lines, keeps the newest entries and caps the file at 64 KB", () => {
    const logPath = join(tempDir(), "tray.log");
    appendTrayLogLine(logPath, "2026-01-01T00:00:00.000Z [tray] first line");
    expect(readFileSync(logPath, "utf8")).toBe("2026-01-01T00:00:00.000Z [tray] first line\n");

    const prefill = Array.from(
      { length: 3000 },
      (_, i) => `2026-01-01T00:00:00.000Z [tray] old line ${i} ${"y".repeat(20)}\n`,
    ).join("");
    writeFileSync(logPath, prefill);
    expect(Buffer.byteLength(prefill)).toBeGreaterThan(TRAY_LOG_MAX_BYTES);

    appendTrayLogLine(logPath, "2026-01-02T00:00:00.000Z [tray] newest line");
    const after = readFileSync(logPath, "utf8");
    expect(statSync(logPath).size).toBeLessThanOrEqual(TRAY_LOG_MAX_BYTES);
    expect(after).toContain("2026-01-02T00:00:00.000Z [tray] newest line\n");
    expect(after.endsWith("\n")).toBe(true);
    // The trimmed file starts at a complete line, not mid-line.
    expect(after.startsWith("2026-01-01T00:00:00.000Z [tray] old line ")).toBe(true);
    expect(Buffer.byteLength(after)).toBeLessThanOrEqual(TRAY_LOG_MAX_BYTES);
  });

  test("write failures never throw and do not stop the supervisor", async () => {
    const dir = tempDir();
    const blocked = join(dir, "blocked");
    writeFileSync(blocked, "not a folder");
    expect(() => appendTrayLogLine(dir, "line")).not.toThrow();
    expect(() => appendTrayLogLine(join(blocked, "tray.log"), "line")).not.toThrow();

    const clock = makeClock();
    const processes: FakeProcess[] = [];
    const logs: string[] = [];
    const handle = createTraySupervisor({
      spawnHelper: () => {
        const proc = new FakeProcess(601 + processes.length);
        processes.push(proc);
        return proc;
      },
      log: (line) => logs.push(line),
      logPath: join(blocked, "tray.log"),
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    expect(handle).not.toBeNull();
    processes[0].exit(1);
    await flush();
    expect(logs.some((line) => line.includes("Tray helper exited unexpectedly"))).toBe(true);
    expect(clock.pendingDelays()).toEqual([1000]);
    handle!.close();
  });
});
