import { describe, expect, test } from "bun:test";
import {
  DEFAULT_WINDOW_MIN_LIFETIME_MS,
  defaultBrowserLaunch,
  isHydraHealthResponse,
  probeExistingInstance,
  shouldNotifyWindowClosed,
} from "../src/window.ts";

describe("Hydra LLM Studio instance probe", () => {
  test("recognises the Hydra LLM Studio health reply only", () => {
    expect(isHydraHealthResponse({ ok: true, name: "hydrallmstudio", version: "0.2.0", uptime: 1.5 })).toBe(true);
    expect(isHydraHealthResponse({ ok: true, name: "HydraLLMStudio" })).toBe(true);
    expect(isHydraHealthResponse({ ok: false, name: "hydrallmstudio" })).toBe(false);
    expect(isHydraHealthResponse({ ok: true, name: "other-app" })).toBe(false);
    expect(isHydraHealthResponse({ ok: true })).toBe(false);
    expect(isHydraHealthResponse({ name: "hydrallmstudio" })).toBe(false);
    expect(isHydraHealthResponse(null)).toBe(false);
    expect(isHydraHealthResponse("hydrallmstudio")).toBe(false);
    expect(isHydraHealthResponse([{ ok: true, name: "hydrallmstudio" }])).toBe(false);
  });

  test("probe finds a running Hydra LLM Studio server", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => Response.json({ ok: true, name: "hydrallmstudio", version: "0.2.0", uptime: 3 }),
    });
    try {
      expect(await probeExistingInstance(`http://127.0.0.1:${server.port}`)).toBe(true);
      expect(await probeExistingInstance(`http://127.0.0.1:${server.port}/`)).toBe(true);
    } finally {
      server.stop(true);
    }
  });

  test("probe rejects other servers, bad replies and closed ports", async () => {
    const other = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => Response.json({ ok: true, name: "not-hydra" }),
    });
    const htmlOnly = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response("<html>hello</html>", { headers: { "content-type": "text/html" } }),
    });
    const missing = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response("not found", { status: 404 }),
    });
    let otherPort: number | undefined;
    try {
      expect(await probeExistingInstance(`http://127.0.0.1:${other.port}`)).toBe(false);
      expect(await probeExistingInstance(`http://127.0.0.1:${htmlOnly.port}`)).toBe(false);
      expect(await probeExistingInstance(`http://127.0.0.1:${missing.port}`)).toBe(false);
      otherPort = missing.port;
    } finally {
      other.stop(true);
      htmlOnly.stop(true);
      missing.stop(true);
    }
    // Nothing listens on the stopped port now.
    expect(await probeExistingInstance(`http://127.0.0.1:${otherPort}`, { timeoutMs: 300 })).toBe(false);
  });

  test("probe gives up after its timeout", async () => {
    const slow = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch() {
        await Bun.sleep(400);
        return Response.json({ ok: true, name: "hydrallmstudio" });
      },
    });
    try {
      const started = Date.now();
      expect(await probeExistingInstance(`http://127.0.0.1:${slow.port}`, { timeoutMs: 80 })).toBe(false);
      expect(Date.now() - started).toBeLessThan(350);
    } finally {
      slow.stop(true);
    }
  });

  test("probe accepts an injected fetch implementation", async () => {
    const seen: string[] = [];
    const fakeFetch = (async (input: string | URL | Request) => {
      seen.push(String(input));
      return Response.json({ ok: true, name: "hydrallmstudio" });
    }) as typeof fetch;
    expect(await probeExistingInstance("http://127.0.0.1:9999/", { fetchImpl: fakeFetch })).toBe(true);
    expect(seen).toEqual(["http://127.0.0.1:9999/api/health"]);
  });
});

describe("default browser fallback launch", () => {
  test("hides the command prompt window on Windows", () => {
    const win = defaultBrowserLaunch("http://127.0.0.1:18765/", "win32");
    expect(win.command).toEqual(["cmd", "/c", "start", "", "http://127.0.0.1:18765/"]);
    expect(win.windowsHide).toBe(true);
  });

  test("keeps open and xdg-open on other systems", () => {
    expect(defaultBrowserLaunch("http://127.0.0.1:18765/", "darwin")).toEqual({
      command: ["open", "http://127.0.0.1:18765/"],
      windowsHide: false,
    });
    expect(defaultBrowserLaunch("http://127.0.0.1:18765/", "linux")).toEqual({
      command: ["xdg-open", "http://127.0.0.1:18765/"],
      windowsHide: false,
    });
  });
});

describe("app window close detection", () => {
  test("an early launcher exit does not count as the window closing", () => {
    const started = 1_000;
    expect(DEFAULT_WINDOW_MIN_LIFETIME_MS).toBeGreaterThanOrEqual(3000);
    expect(shouldNotifyWindowClosed(started, started + 50)).toBe(false);
    expect(shouldNotifyWindowClosed(started, started + DEFAULT_WINDOW_MIN_LIFETIME_MS - 1)).toBe(false);
    expect(shouldNotifyWindowClosed(started, started + DEFAULT_WINDOW_MIN_LIFETIME_MS)).toBe(true);
    expect(shouldNotifyWindowClosed(started, started + 60_000)).toBe(true);
    expect(shouldNotifyWindowClosed(started, started + 500, 250)).toBe(true);
    expect(shouldNotifyWindowClosed(started, started + 100, 250)).toBe(false);
  });
});
