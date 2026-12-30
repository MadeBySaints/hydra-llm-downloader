import { afterEach, describe, expect, test } from "bun:test";
import { createApp } from "../src/app.ts";
import { setDesktopActions } from "../src/tray.ts";

afterEach(() => {
  setDesktopActions(null);
});

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { host: "127.0.0.1:18765" };
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  const app = createApp();
  const response = await app(new Request(`http://127.0.0.1:18765${path}`, init));
  return { status: response.status, body: await response.json() };
}

describe("startup shortcut API", () => {
  test("GET reports support and state; source runs are cleanly unsupported", async () => {
    const result = await call("GET", "/api/desktop/startup");
    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    expect(typeof result.body.supported).toBe("boolean");
    expect(typeof result.body.enabled).toBe("boolean");
    // Tests run from Bun, never from the packaged HydraLLMStudio.exe.
    expect(result.body.supported).toBe(false);
    expect(result.body.enabled).toBe(false);
    expect(typeof result.body.reason).toBe("string");
    expect(result.body.reason.length).toBeGreaterThan(0);
  });

  test("PUT validates the body and returns 409 when unsupported", async () => {
    const badType = await call("PUT", "/api/desktop/startup", { enabled: "yes" });
    expect(badType.status).toBe(400);
    expect(badType.body.error).toContain("enabled");

    const missing = await call("PUT", "/api/desktop/startup", {});
    expect(missing.status).toBe(400);

    const unsupported = await call("PUT", "/api/desktop/startup", { enabled: true });
    expect(unsupported.status).toBe(409);
    expect(typeof unsupported.body.error).toBe("string");
    expect(unsupported.body.error.length).toBeGreaterThan(0);

    const badJson = await call("PUT", "/api/desktop/startup", "{ not json");
    expect(badJson.status).toBe(400);
  });

  test("existing desktop routes keep their headless 409 behavior", async () => {
    expect((await call("POST", "/api/desktop/open-window")).status).toBe(409);
    expect((await call("POST", "/api/desktop/quit")).status).toBe(409);
  });

  test("quit still works when desktop actions are registered", async () => {
    let quit = 0;
    setDesktopActions({
      openWindow: () => ({ opened: true, kind: "window" }),
      quit: () => {
        quit++;
      },
    });
    const result = await call("POST", "/api/desktop/quit");
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true });
    expect(quit).toBe(1);
  });
});
