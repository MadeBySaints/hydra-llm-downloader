import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { resetConfigCache } from "../src/core/config.ts";
import { buildInstallCatalog, detectInstallOs, resolveInstallMethod } from "../src/install/catalog.ts";
import { InstallJobManager, defaultCommandRunner, resetInstallJobManagerForTests } from "../src/install/jobs.ts";

const originalEnv = {
  HYDRA_DATA_DIR: process.env.HYDRA_DATA_DIR,
  HYDRA_IN_DOCKER: process.env.HYDRA_IN_DOCKER,
  HYDRA_HOST_OS: process.env.HYDRA_HOST_OS,
};

let tempDir = "";
let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";

function restoreEnv(): void {
  for (const key of Object.keys(originalEnv) as Array<keyof typeof originalEnv>) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "hydra-install-test-"));
  process.env.HYDRA_DATA_DIR = tempDir;
  process.env.HYDRA_IN_DOCKER = "0";
  delete process.env.HYDRA_HOST_OS;
  resetConfigCache();
  resetInstallJobManagerForTests();

  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: createApp(),
    maxRequestBodySize: 1024 * 1024,
  });
  baseUrl = `http://127.0.0.1:${server.port}`;
});

beforeEach(() => {
  process.env.HYDRA_IN_DOCKER = "0";
  delete process.env.HYDRA_HOST_OS;
  resetInstallJobManagerForTests();
});

afterAll(() => {
  server.stop(true);
  resetInstallJobManagerForTests();
  restoreEnv();
  resetConfigCache();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

async function getJson(path: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${path}`);
  return { status: response.status, body: await response.json() };
}

async function sendJson(method: string, path: string, body: unknown): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

function methodKinds(tool: any): string[] {
  return tool.methods.map((method: any) => method.kind);
}

function firstRunnable(tool: any): any {
  const method = tool.methods.find((item: any) => item.runnable);
  expect(method).toBeTruthy();
  return method;
}

describe("install catalog", () => {
  test("Windows catalog has GUI, CLI and winget methods with real package IDs", () => {
    const catalog = buildInstallCatalog({ os: "windows", inDocker: false, detect: () => null });
    expect(catalog.os).toBe("windows");
    expect(catalog.osLabel).toBe("Windows");
    expect(catalog.canRun).toBe(true);
    expect(catalog.inDocker).toBe(false);
    expect(catalog.tools.map((tool) => tool.id)).toEqual([
      "ollama",
      "llamacpp",
      "lmstudio",
      "jan",
      "claude-code",
      "codex-cli",
      "freellmapi",
      "buffy",
      "freecode",
      "capy",
    ]);

    const ollama = catalog.tools.find((tool) => tool.id === "ollama")!;
    expect(methodKinds(ollama)).toEqual(["gui", "cli", "winget"]);
    const ollamaGui = ollama.methods.find((method) => method.kind === "gui")!;
    expect(ollamaGui.url).toBe("https://ollama.com/download");
    expect(ollamaGui.runnable).toBe(false);
    const ollamaCli = ollama.methods.find((method) => method.kind === "cli")!;
    expect(ollamaCli.command).toBe("irm https://ollama.com/install.ps1 | iex");
    expect(ollamaCli.runnable).toBe(true);
    const ollamaWinget = ollama.methods.find((method) => method.kind === "winget")!;
    expect(ollamaWinget.command).toContain("--id Ollama.Ollama --exact");
    expect(ollamaWinget.command).toContain("--accept-source-agreements");
    expect(ollamaWinget.command).toContain("--accept-package-agreements");
    expect(ollamaWinget.runnable).toBe(true);

    const llamacpp = catalog.tools.find((tool) => tool.id === "llamacpp")!;
    expect(methodKinds(llamacpp)).toEqual(["gui", "gui", "cli", "winget"]);
    const llamaCli = llamacpp.methods.find((method) => method.kind === "cli")!;
    expect(llamaCli.command).toBe("irm https://llama.app/install.ps1 | iex");
    expect(llamaCli.runnable).toBe(true);
    const llamaWinget = llamacpp.methods.find((method) => method.kind === "winget")!;
    expect(llamaWinget.command).toContain("--id ggml.llamacpp --exact");

    const lmstudio = catalog.tools.find((tool) => tool.id === "lmstudio")!;
    expect(methodKinds(lmstudio)).toEqual(["gui", "winget"]);
    expect(lmstudio.methods.find((method) => method.kind === "winget")!.command).toContain("--id ElementLabs.LMStudio --exact");
    expect(lmstudio.methods.find((method) => method.kind === "gui")!.url).toBe("https://lmstudio.ai/download");

    const jan = catalog.tools.find((tool) => tool.id === "jan")!;
    expect(methodKinds(jan)).toEqual(["gui", "winget"]);
    expect(jan.methods.find((method) => method.kind === "winget")!.command).toContain("--id Jan.Jan --exact");
    expect(jan.methods.find((method) => method.kind === "gui")!.url).toBe("https://jan.ai/download");

    // Public output never includes internal argv arrays.
    for (const tool of catalog.tools) {
      for (const method of tool.methods) {
        expect((method as any).argv).toBeUndefined();
      }
    }
  });

  test("Claude Code, Codex CLI and FreeLLMAPI cards list install and update options", () => {
    const win = buildInstallCatalog({ os: "windows", inDocker: false, detect: () => null });
    const claude = win.tools.find((tool) => tool.id === "claude-code")!;
    expect(claude.installed).toBe(false);
    expect(claude.methods.some((method) => method.kind === "gui" && method.url === "https://claude.com/product/claude-code")).toBe(true);
    expect(claude.methods.find((method) => method.id === "cli")!.command).toBe("irm https://claude.ai/install.ps1 | iex");
    expect(claude.methods.find((method) => method.id === "cli")!.runnable).toBe(true);
    expect(claude.methods.find((method) => method.id === "update")!.command).toBe("irm https://claude.ai/install.ps1 | iex");
    expect(claude.methods.find((method) => method.id === "update")!.runnable).toBe(true);

    const codex = win.tools.find((tool) => tool.id === "codex-cli")!;
    expect(codex.methods.find((method) => method.id === "cli")!.command).toBe("irm https://chatgpt.com/codex/install.ps1 | iex");
    expect(codex.methods.find((method) => method.id === "update")!.runnable).toBe(true);

    const free = win.tools.find((tool) => tool.id === "freellmapi")!;
    expect(free.methods.some((method) => method.url === "https://apps.microsoft.com/detail/9PBN6G8K2B7F")).toBe(true);
    expect(free.methods.some((method) => method.url === "https://github.com/tashfeenahmed/freellmapi/releases/latest")).toBe(true);
    expect(free.methods.find((method) => method.id === "cli")!.runnable).toBe(false);
    expect(free.methods.find((method) => method.id === "update")!.command).toContain("freellmapi.co/install.sh");
    const freeWinget = free.methods.find((method) => method.id === "winget")!;
    expect(freeWinget.runnable).toBe(true);
    expect(freeWinget.command).toContain("--source msstore");
    expect(freeWinget.command).toContain("9PBN6G8K2B7F");
    expect(free.methods.find((method) => method.id === "winget-update")!.runnable).toBe(true);

    for (const os of ["macos", "linux"] as const) {
      const posix = buildInstallCatalog({ os, inDocker: false, detect: () => null });
      const claudePosix = posix.tools.find((tool) => tool.id === "claude-code")!;
      expect(claudePosix.methods.find((method) => method.id === "cli")!.runnable).toBe(true);
      expect(claudePosix.methods.find((method) => method.id === "update")!.runnable).toBe(true);
      const codexPosix = posix.tools.find((tool) => tool.id === "codex-cli")!;
      expect(codexPosix.methods.find((method) => method.id === "cli")!.runnable).toBe(true);
      expect(codexPosix.methods.find((method) => method.id === "update")!.runnable).toBe(true);
      const freePosix = posix.tools.find((tool) => tool.id === "freellmapi")!;
      expect(freePosix.methods.find((method) => method.id === "cli")!.runnable).toBe(true);
      expect(freePosix.methods.find((method) => method.id === "update")!.runnable).toBe(true);
    }
  });

  test("Buffy, FreeCode and Capy cards are link-only and list pros and stats", () => {
    const win = buildInstallCatalog({ os: "windows", inDocker: false, detect: () => null });
    const buffy = win.tools.find((tool) => tool.id === "buffy")!;
    expect(buffy.name).toBe("Buffy");
    expect(buffy.methods).toHaveLength(1);
    expect(buffy.methods[0].id).toBe("share");
    expect(buffy.methods[0].kind).toBe("gui");
    expect(buffy.methods[0].url).toBe("https://freebuff.com/?ref=ref-bacb370d-00d2-4b35-b8c6-76a931529443&via=rewards_link");
    expect(buffy.methods[0].linkLabel).toBe("Open Buffy share link");
    expect(buffy.methods[0].runnable).toBe(false);
    expect(buffy.methods[0].command).toBeNull();

    const free = win.tools.find((tool) => tool.id === "freecode")!;
    expect(free.methods).toHaveLength(1);
    expect(free.methods[0].id).toBe("share");
    expect(free.methods[0].kind).toBe("gui");
    expect(free.methods[0].url).toBe("https://freecode.sh/?ref=fm4WDJWH-Lzg");
    expect(free.methods[0].linkLabel).toBe("Open FreeCode share link");
    expect(free.methods[0].runnable).toBe(false);
    expect(free.methods[0].command).toBeNull();

    const capy = win.tools.find((tool) => tool.id === "capy")!;
    expect(methodKinds(capy)).toEqual(["gui", "gui"]);
    expect(capy.methods.find((method) => method.id === "download")!.url).toBe("https://capy.ai/download");
    expect(capy.methods.find((method) => method.id === "site")!.url).toBe("https://capy.ai/");
    for (const method of capy.methods) {
      expect(method.runnable).toBe(false);
      expect(method.command).toBeNull();
    }

    // No command line options for these three cards on any OS.
    for (const os of ["windows", "macos", "linux"] as const) {
      const catalog = buildInstallCatalog({ os, inDocker: false, detect: () => null });
      for (const id of ["buffy", "freecode", "capy"]) {
        const tool = catalog.tools.find((item) => item.id === id)!;
        expect(tool.methods.every((method) => method.kind === "gui")).toBe(true);
        expect(tool.methods.every((method) => method.url && !method.runnable && method.command === null)).toBe(true);
        expect(tool.pros.length).toBeGreaterThanOrEqual(3);
        expect(tool.stats.length).toBeGreaterThanOrEqual(4);
        expect(tool.pros.every((pro) => typeof pro === "string" && pro.length > 0)).toBe(true);
        expect(tool.stats.every((stat) => stat.label.length > 0 && stat.value.length > 0)).toBe(true);
        expect(tool.stats.some((stat) => /model/i.test(stat.label))).toBe(true);
        expect(tool.stats.some((stat) => /context/i.test(stat.label))).toBe(true);
        expect(tool.stats.some((stat) => /limit|hours|allowance/i.test(stat.label))).toBe(true);
      }
    }
    for (const os of ["windows", "macos", "linux"] as const) {
      expect(resolveInstallMethod("buffy", "npm", { os, inDocker: false })).toBeNull();
      expect(resolveInstallMethod("freecode", "npm", { os, inDocker: false })).toBeNull();
      expect(resolveInstallMethod("capy", "dock", { os, inDocker: false })).toBeNull();
    }
  });

  test("macOS and Linux catalogs have no winget methods", () => {
    for (const os of ["macos", "linux"] as const) {
      const catalog = buildInstallCatalog({ os, inDocker: false, detect: () => null });
      expect(catalog.canRun).toBe(true);
      for (const tool of catalog.tools) {
        expect(tool.methods.some((method) => method.kind === "winget")).toBe(false);
      }
      const ollama = catalog.tools.find((tool) => tool.id === "ollama")!;
      const ollamaCli = ollama.methods.find((method) => method.kind === "cli")!;
      expect(ollamaCli.command).toBe("curl -fsSL https://ollama.com/install.sh | sh");
      // Needs a password prompt, so it is copy-only.
      expect(ollamaCli.runnable).toBe(false);

      const llamacpp = catalog.tools.find((tool) => tool.id === "llamacpp")!;
      const llamaCli = llamacpp.methods.find((method) => method.kind === "cli")!;
      expect(llamaCli.command).toBe("curl -LsSf https://llama.app/install.sh | sh");
      expect(llamaCli.runnable).toBe(true);
      expect(llamacpp.methods.some((method) => method.id === "brew" && method.command === "brew install llama.cpp" && !method.runnable)).toBe(true);
    }
  });

  test("Docker and unknown OS never allow running installs", () => {
    const docker = buildInstallCatalog({ os: "windows", inDocker: true, detect: () => null });
    expect(docker.inDocker).toBe(true);
    expect(docker.canRun).toBe(false);
    expect(docker.note).toContain("Docker");
    for (const tool of docker.tools) {
      for (const method of tool.methods) expect(method.runnable).toBe(false);
    }
    expect(resolveInstallMethod("ollama", "winget", { os: "windows", inDocker: true })).toBeNull();

    const unknown = buildInstallCatalog({ os: null, inDocker: false, detect: () => null });
    expect(unknown.os).toBeNull();
    expect(unknown.canRun).toBe(false);
    expect(unknown.osLabel).toBe("Unknown");
    for (const tool of unknown.tools) {
      expect(tool.methods.length).toBeGreaterThan(0);
      expect(tool.methods.every((method) => method.kind === "gui")).toBe(true);
      expect(tool.methods.every((method) => !method.runnable)).toBe(true);
    }
  });

  test("installed detection fills installed and foundAt", () => {
    const catalog = buildInstallCatalog({
      os: "windows",
      inDocker: false,
      detect: (toolId) => (toolId === "ollama" ? "C:/Tools/ollama.exe" : toolId === "jan" ? "/fake/jan" : null),
    });
    const ollama = catalog.tools.find((tool) => tool.id === "ollama")!;
    expect(ollama.installed).toBe(true);
    expect(ollama.foundAt).toBe("C:/Tools/ollama.exe");
    expect(catalog.tools.find((tool) => tool.id === "llamacpp")!.installed).toBe(false);
    expect(catalog.tools.find((tool) => tool.id === "llamacpp")!.foundAt).toBeNull();
    expect(catalog.tools.find((tool) => tool.id === "jan")!.installed).toBe(true);
  });

  test("detectInstallOs maps platform and Docker host OS", () => {
    expect(detectInstallOs({ inDocker: false, platform: "win32" })).toBe("windows");
    expect(detectInstallOs({ inDocker: false, platform: "darwin" })).toBe("macos");
    expect(detectInstallOs({ inDocker: false, platform: "linux" })).toBe("linux");
    expect(detectInstallOs({ inDocker: false, platform: "freebsd" })).toBeNull();
    expect(detectInstallOs({ inDocker: true, platform: "linux", hostOS: "Windows 11 Pro" })).toBe("windows");
    expect(detectInstallOs({ inDocker: true, platform: "linux", hostOS: "macOS 15" })).toBe("macos");
    expect(detectInstallOs({ inDocker: true, platform: "linux", hostOS: "Ubuntu 24.04" })).toBe("linux");
    expect(detectInstallOs({ inDocker: true, platform: "linux", hostOS: "" })).toBeNull();
  });

  test("resolveInstallMethod returns only fixed commands", () => {
    const winget = resolveInstallMethod("llamacpp", "winget", { os: "windows", inDocker: false });
    expect(winget).toBeTruthy();
    expect(winget!.argv).toEqual([
      "winget",
      "install",
      "--id",
      "ggml.llamacpp",
      "--exact",
      "--accept-source-agreements",
      "--accept-package-agreements",
    ]);
    expect(winget!.command).toContain("ggml.llamacpp");

    const powershell = resolveInstallMethod("ollama", "cli", { os: "windows", inDocker: false });
    expect(powershell!.argv).toEqual([
      "powershell.exe",
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      "irm https://ollama.com/install.ps1 | iex",
    ]);

    const sh = resolveInstallMethod("llamacpp", "cli", { os: "linux", inDocker: false });
    expect(sh!.argv).toEqual(["sh", "-c", "curl -LsSf https://llama.app/install.sh | sh"]);

    const claudeUpdate = resolveInstallMethod("claude-code", "update", { os: "windows", inDocker: false });
    expect(claudeUpdate!.argv).toEqual([
      "powershell.exe",
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      "irm https://claude.ai/install.ps1 | iex",
    ]);
    const codexUpdate = resolveInstallMethod("codex-cli", "update", { os: "linux", inDocker: false });
    expect(codexUpdate!.argv).toEqual(["sh", "-c", "curl -fsSL https://chatgpt.com/codex/install.sh | sh"]);
    // The Windows FreeLLMAPI Docker command is copy-only; the Store app installs and updates with winget.
    expect(resolveInstallMethod("freellmapi", "update", { os: "windows", inDocker: false })).toBeNull();
    const freeWinget = resolveInstallMethod("freellmapi", "winget", { os: "windows", inDocker: false });
    expect(freeWinget!.argv).toEqual([
      "winget",
      "install",
      "--id",
      "9PBN6G8K2B7F",
      "--source",
      "msstore",
      "--exact",
      "--accept-source-agreements",
      "--accept-package-agreements",
    ]);
    const freeWingetUpdate = resolveInstallMethod("freellmapi", "winget-update", { os: "windows", inDocker: false });
    expect(freeWingetUpdate!.argv).toEqual([
      "winget",
      "upgrade",
      "--id",
      "9PBN6G8K2B7F",
      "--source",
      "msstore",
      "--accept-source-agreements",
      "--accept-package-agreements",
    ]);
    expect(resolveInstallMethod("freellmapi", "winget", { os: "linux", inDocker: false })).toBeNull();
    expect(resolveInstallMethod("freellmapi", "update", { os: "linux", inDocker: false })).toBeTruthy();

    // GUI methods, copy-only methods, wrong-OS methods and unknown pairs resolve to null.
    expect(resolveInstallMethod("ollama", "gui", { os: "windows", inDocker: false })).toBeNull();
    expect(resolveInstallMethod("ollama", "winget", { os: "linux", inDocker: false })).toBeNull();
    expect(resolveInstallMethod("ollama", "cli", { os: "linux", inDocker: false })).toBeNull();
    expect(resolveInstallMethod("llamacpp", "brew", { os: "macos", inDocker: false })).toBeNull();
    expect(resolveInstallMethod("ollama; rm -rf /", "winget", { os: "windows", inDocker: false })).toBeNull();
    expect(resolveInstallMethod("ollama", "winget --id Evil", { os: "windows", inDocker: false })).toBeNull();
  });
});

describe("install jobs", () => {
  test("default runner captures stdout, stderr and the exit code", async () => {
    const output: string[] = [];
    const ok = await defaultCommandRunner([process.execPath, "-e", "console.log('job-out'); console.error('job-err')"], (chunk) => output.push(chunk));
    expect(ok.exitCode).toBe(0);
    expect(output.join("")).toContain("job-out");
    expect(output.join("")).toContain("job-err");

    const failed = await defaultCommandRunner([process.execPath, "-e", "process.exit(3)"], () => {});
    expect(failed.exitCode).toBe(3);

    const missing = await defaultCommandRunner(["/definitely/not/a/real/binary-hydra-test"], () => {});
    expect(missing.exitCode).not.toBe(0);
  });

  test("job manager tracks running, done and error states", async () => {
    const outputs: string[] = [];
    const manager = new InstallJobManager(async (argv, onOutput) => {
      expect(argv).toEqual(["fake-tool", "--flag"]);
      onOutput("step 1\n");
      await Bun.sleep(5);
      onOutput("step 2\n");
      return { exitCode: 0 };
    });
    const job = manager.start({ tool: "fake", toolName: "Fake", method: "cli", label: "CLI", command: "fake-tool --flag", argv: ["fake-tool", "--flag"] });
    expect(job.status).toBe("running");
    expect(manager.runningForTool("fake")).toBe(true);
    expect(manager.get("nope")).toBeNull();
    for (let i = 0; i < 50 && manager.get(job.id)!.status === "running"; i += 1) await Bun.sleep(5);
    const done = manager.get(job.id)!;
    expect(done.status).toBe("done");
    expect(done.exitCode).toBe(0);
    expect(done.output).toBe("step 1\nstep 2\n");
    expect(done.finishedAt).toBeTruthy();
    expect(manager.runningForTool("fake")).toBe(false);
    expect(manager.list()).toHaveLength(1);

    const failing = new InstallJobManager(async (_argv, onOutput) => {
      onOutput("oops\n");
      return { exitCode: 1, error: "something broke" };
    });
    const badJob = failing.start({ tool: "fake", toolName: "Fake", method: "cli", label: "CLI", command: "x", argv: ["x"] });
    for (let i = 0; i < 50 && failing.get(badJob.id)!.status === "running"; i += 1) await Bun.sleep(5);
    expect(failing.get(badJob.id)!.status).toBe("error");
    expect(failing.get(badJob.id)!.exitCode).toBe(1);
    expect(failing.get(badJob.id)!.output).toContain("something broke");
  });
});

describe("install API", () => {
  test("catalog endpoint reports the current system", async () => {
    const { status, body } = await getJson("/api/install");
    expect(status).toBe(200);
    expect(body.inDocker).toBe(false);
    expect(body.canRun).toBe(true);
    expect(body.tools).toHaveLength(10);
    const expectedOs = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : process.platform === "linux" ? "linux" : null;
    expect(body.os).toBe(expectedOs);
    for (const tool of body.tools) {
      expect(typeof tool.name).toBe("string");
      expect(typeof tool.summary).toBe("string");
      expect(typeof tool.portHint).toBe("string");
      expect(typeof tool.installed).toBe("boolean");
      expect(Array.isArray(tool.methods)).toBe(true);
      expect(tool.methods.length).toBeGreaterThan(0);
      for (const method of tool.methods) {
        expect((method as any).argv).toBeUndefined();
      }
    }
    const hasWinget = body.tools.some((tool: any) => tool.methods.some((method: any) => method.kind === "winget"));
    expect(hasWinget).toBe(process.platform === "win32");
  });

  test("rejects unknown tools, GUI methods, copy-only methods and free-form commands", async () => {
    const catalog = (await getJson("/api/install")).body;

    const unknownTool = await sendJson("POST", "/api/install/run", { tool: "nope", method: "winget" });
    expect(unknownTool.status).toBe(400);
    expect(unknownTool.body.error).toContain("Unknown tool");

    const unknownMethod = await sendJson("POST", "/api/install/run", { tool: "ollama", method: "nope" });
    expect(unknownMethod.status).toBe(400);
    expect(unknownMethod.body.error).toContain("Unknown method");

    const gui = await sendJson("POST", "/api/install/run", { tool: "ollama", method: "gui" });
    expect(gui.status).toBe(400);
    expect(gui.body.error).toContain("download");

    // A client-supplied command field is refused, never run.
    const injected = await sendJson("POST", "/api/install/run", { tool: "ollama", method: "winget", command: "rm -rf /" });
    expect(injected.status).toBe(400);
    expect(injected.body.error).toContain("Unknown field");

    expect((await sendJson("POST", "/api/install/run", { tool: "", method: "winget" })).status).toBe(400);
    expect((await sendJson("POST", "/api/install/run", {})).status).toBe(400);
    expect((await getJson("/api/install/jobs/nope")).status).toBe(404);

    if (catalog.os !== "windows") {
      const copyOnly = await sendJson("POST", "/api/install/run", { tool: "ollama", method: "cli" });
      expect(copyOnly.status).toBe(400);
      expect(copyOnly.body.error).toContain("Copy the command");
    }
  });

  test("runs a fixed command through the job manager and returns output", async () => {
    const captured: string[][] = [];
    resetInstallJobManagerForTests(async (argv, onOutput) => {
      captured.push(argv);
      onOutput("fake installer started\n");
      await Bun.sleep(5);
      onOutput("fake installer finished\n");
      return { exitCode: 0 };
    });
    const catalog = (await getJson("/api/install")).body;
    const tool = catalog.tools.find((item: any) => item.methods.some((method: any) => method.runnable));
    expect(tool).toBeTruthy();
    const method = firstRunnable(tool);

    const started = await sendJson("POST", "/api/install/run", { tool: tool.id, method: method.id });
    expect(started.status).toBe(202);
    expect(started.body.job.status).toBe("running");
    expect(started.body.job.tool).toBe(tool.id);
    expect(started.body.job.command).toBe(method.command);

    let job: any = started.body.job;
    for (let i = 0; i < 80 && job.status === "running"; i += 1) {
      await Bun.sleep(10);
      const polled = await getJson(`/api/install/jobs/${job.id}`);
      expect(polled.status).toBe(200);
      job = polled.body.job;
    }
    expect(job.status).toBe("done");
    expect(job.exitCode).toBe(0);
    expect(job.output).toContain("fake installer started");
    expect(job.output).toContain("fake installer finished");
    expect(captured).toHaveLength(1);
    expect(Array.isArray(captured[0])).toBe(true);
    if (method.kind === "winget") expect(captured[0][0]).toBe("winget");
    else expect(["powershell.exe", "sh"]).toContain(captured[0][0]);
  });

  test("rejects a second install for the same tool while one is running", async () => {
    let release: (() => void) | null = null;
    resetInstallJobManagerForTests(async (_argv, onOutput) => {
      onOutput("working\n");
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { exitCode: 0 };
    });
    const catalog = (await getJson("/api/install")).body;
    const tool = catalog.tools.find((item: any) => item.methods.some((method: any) => method.runnable));
    const method = firstRunnable(tool);

    const first = await sendJson("POST", "/api/install/run", { tool: tool.id, method: method.id });
    expect(first.status).toBe(202);
    const second = await sendJson("POST", "/api/install/run", { tool: tool.id, method: method.id });
    expect(second.status).toBe(409);
    expect(second.body.error).toContain("already running");
    release!();
    let job: any = first.body.job;
    for (let i = 0; i < 80 && job.status === "running"; i += 1) {
      await Bun.sleep(10);
      job = (await getJson(`/api/install/jobs/${job.id}`)).body.job;
    }
    expect(job.status).toBe("done");
  });

  test("failed install jobs report an error status", async () => {
    resetInstallJobManagerForTests(async (_argv, onOutput) => {
      onOutput("half way\n");
      return { exitCode: 1, error: "installer failed" };
    });
    const catalog = (await getJson("/api/install")).body;
    const tool = catalog.tools.find((item: any) => item.methods.some((method: any) => method.runnable));
    const method = firstRunnable(tool);
    const started = await sendJson("POST", "/api/install/run", { tool: tool.id, method: method.id });
    expect(started.status).toBe(202);
    let job: any = started.body.job;
    for (let i = 0; i < 80 && job.status === "running"; i += 1) {
      await Bun.sleep(10);
      job = (await getJson(`/api/install/jobs/${job.id}`)).body.job;
    }
    expect(job.status).toBe("error");
    expect(job.exitCode).toBe(1);
    expect(job.output).toContain("half way");
    expect(job.output).toContain("installer failed");
  });

  test("Docker mode refuses to run installs", async () => {
    resetInstallJobManagerForTests(async () => ({ exitCode: 0 }));
    const catalogNative = (await getJson("/api/install")).body;
    const tool = catalogNative.tools.find((item: any) => item.methods.some((method: any) => method.runnable));
    const method = firstRunnable(tool);

    process.env.HYDRA_IN_DOCKER = "1";
    try {
      const inDocker = await getJson("/api/install");
      expect(inDocker.status).toBe(200);
      expect(inDocker.body.inDocker).toBe(true);
      expect(inDocker.body.canRun).toBe(false);
      for (const item of inDocker.body.tools) {
        for (const candidate of item.methods) expect(candidate.runnable).toBe(false);
      }
      const run = await sendJson("POST", "/api/install/run", { tool: tool.id, method: method.id });
      expect(run.status).toBe(400);
      expect(run.body.error).toContain("Docker");
    } finally {
      process.env.HYDRA_IN_DOCKER = "0";
    }
  });
});
