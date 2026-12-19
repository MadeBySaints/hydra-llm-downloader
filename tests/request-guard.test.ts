import { describe, expect, test } from "bun:test";
import {
  allowedHostsFromEnv,
  checkRequest,
  isLoopbackHostname,
  splitHostHeader,
} from "../src/core/request-guard.ts";
import { createApp } from "../src/app.ts";

function makeRequest(
  method: string,
  headers: Record<string, string>,
  body?: string,
): Request {
  const init: RequestInit = { method, headers: { host: "127.0.0.1:8080", ...headers } };
  if (body !== undefined) init.body = body;
  return new Request("http://127.0.0.1:8080/api/health", init);
}

describe("request guard helpers", () => {
  test("recognises loopback host names only", () => {
    for (const host of ["localhost", "LOCALHOST", "app.localhost", "127.0.0.1", "127.9.9.9", "::1", "[::1]"]) {
      expect(isLoopbackHostname(host)).toBe(true);
    }
    for (const host of ["example.com", "localhost.evil.com", "192.168.1.5", "10.0.0.1", "127.0.0.999", "127.0.0", "0.0.0.0", ""]) {
      expect(isLoopbackHostname(host)).toBe(false);
    }
  });

  test("splits Host headers and rejects malformed ones", () => {
    expect(splitHostHeader("127.0.0.1:8080")).toEqual({ hostname: "127.0.0.1", port: "8080", host: "127.0.0.1:8080" });
    expect(splitHostHeader("LocalHost")).toEqual({ hostname: "localhost", port: null, host: "localhost" });
    expect(splitHostHeader("[::1]:9000")).toEqual({ hostname: "::1", port: "9000", host: "[::1]:9000" });
    expect(splitHostHeader("[::1]")).toEqual({ hostname: "::1", port: null, host: "[::1]" });
    for (const bad of [null, undefined, "", "   ", "evil.com/path", "a b", "127.0.0.1:abc", "::1", "[::1", "user@host", "host?x=1", "x".repeat(300)]) {
      expect(splitHostHeader(bad as string | null | undefined)).toBeNull();
    }
  });

  test("parses extra allowed hosts from env", () => {
    expect(allowedHostsFromEnv({})).toEqual([]);
    expect(allowedHostsFromEnv({ HYDRA_ALLOWED_HOSTS: " MyHost.lan , other.lan  myhost.lan " })).toEqual([
      "myhost.lan",
      "other.lan",
    ]);
  });

  test("allows loopback requests and rejects other hosts", () => {
    expect(checkRequest(makeRequest("GET", {}))).toEqual({ ok: true });
    expect(checkRequest(makeRequest("GET", { host: "localhost:8080" }))).toEqual({ ok: true });
    expect(checkRequest(makeRequest("GET", { host: "[::1]:8080" }))).toEqual({ ok: true });

    const evil = checkRequest(makeRequest("GET", { host: "evil.example" }));
    expect(evil.ok).toBe(false);
    if (!evil.ok) expect(evil.status).toBe(403);

    const lan = checkRequest(makeRequest("GET", { host: "192.168.1.20:8080" }));
    expect(lan.ok).toBe(false);

    const extra = checkRequest(makeRequest("GET", { host: "myhost.lan:8080" }), {
      env: { HYDRA_ALLOWED_HOSTS: "myhost.lan" },
    });
    expect(extra).toEqual({ ok: true });
  });

  test("requires Origin to match Host and blocks cross-site requests", () => {
    expect(checkRequest(makeRequest("GET", { origin: "http://127.0.0.1:8080" }))).toEqual({ ok: true });
    expect(checkRequest(makeRequest("POST", { origin: "http://127.0.0.1:8080", "content-type": "application/json" }, "{}"))).toEqual({
      ok: true,
    });
    // Origin host must match the Host header exactly (localhost is not 127.0.0.1).
    expect(checkRequest(makeRequest("POST", { origin: "http://localhost:8080", "content-type": "application/json" }, "{}")).ok).toBe(false);
    expect(checkRequest(makeRequest("GET", { host: "localhost:8080", origin: "http://localhost:8080" }))).toEqual({ ok: true });

    const wrongOrigin = checkRequest(makeRequest("GET", { origin: "http://evil.example" }));
    expect(wrongOrigin.ok).toBe(false);
    if (!wrongOrigin.ok) expect(wrongOrigin.status).toBe(403);

    const wrongPort = checkRequest(makeRequest("GET", { origin: "http://127.0.0.1:9999" }));
    expect(wrongPort.ok).toBe(false);

    expect(checkRequest(makeRequest("POST", { origin: "null", "content-type": "application/json" }, "{}")).ok).toBe(false);
    expect(checkRequest(makeRequest("POST", { origin: "file://", "content-type": "application/json" }, "{}")).ok).toBe(false);

    const crossSite = checkRequest(makeRequest("GET", { "sec-fetch-site": "cross-site" }));
    expect(crossSite.ok).toBe(false);
    if (!crossSite.ok) expect(crossSite.status).toBe(403);
    expect(checkRequest(makeRequest("GET", { "sec-fetch-site": "same-origin" }))).toEqual({ ok: true });

    // Origin for an allowed extra host must match the extra host list too.
    expect(
      checkRequest(makeRequest("POST", { host: "myhost.lan:8080", origin: "http://myhost.lan:8080", "content-type": "application/json" }, "{}"), {
        env: { HYDRA_ALLOWED_HOSTS: "myhost.lan" },
      }),
    ).toEqual({ ok: true });
  });

  test("requires JSON content type for body requests", () => {
    expect(
      checkRequest(makeRequest("POST", { "content-type": "application/json" }, "{}")),
    ).toEqual({ ok: true });
    expect(
      checkRequest(makeRequest("PUT", { "content-type": "application/json; charset=utf-8" }, "{}")),
    ).toEqual({ ok: true });

    const form = checkRequest(makeRequest("POST", { "content-type": "application/x-www-form-urlencoded" }, "a=1"));
    expect(form.ok).toBe(false);
    if (!form.ok) expect(form.status).toBe(415);

    const textPlain = checkRequest(makeRequest("POST", { "content-type": "text/plain" }, "hello"));
    expect(textPlain.ok).toBe(false);
    if (!textPlain.ok) expect(textPlain.status).toBe(415);

    // A real HTTP server sets Content-Length for a body. Without a content type it is refused.
    const noTypeWithBody = checkRequest(makeRequest("POST", { "content-length": "2", host: "127.0.0.1:8080" }, "{}"));
    expect(noTypeWithBody.ok).toBe(false);
    if (!noTypeWithBody.ok) expect(noTypeWithBody.status).toBe(415);

    // Requests without a body do not need a content type.
    expect(checkRequest(makeRequest("POST", {}))).toEqual({ ok: true });
    expect(checkRequest(makeRequest("DELETE", {}))).toEqual({ ok: true });

    // GET with a content type is harmless.
    expect(checkRequest(makeRequest("GET", { "content-type": "text/plain" }))).toEqual({ ok: true });
  });
});

describe("app guard wiring", () => {
  test("blocked API and UI requests get the right status and shape", async () => {
    const app = createApp();
    const apiBlocked = await app(new Request("http://127.0.0.1:8080/api/health", { headers: { host: "evil.example" } }));
    expect(apiBlocked.status).toBe(403);
    expect(apiBlocked.headers.get("content-type")).toContain("application/json");
    const body = (await apiBlocked.json()) as { error: string };
    expect(body.error).toContain("localhost");

    const uiBlocked = await app(new Request("http://127.0.0.1:8080/", { headers: { host: "evil.example" } }));
    expect(uiBlocked.status).toBe(403);
    expect(uiBlocked.headers.get("content-type")).toContain("text/plain");

    const wrongSite = await app(
      new Request("http://127.0.0.1:8080/api/health", {
        method: "POST",
        headers: { host: "127.0.0.1:8080", "content-type": "application/json", "sec-fetch-site": "cross-site" },
        body: "{}",
      }),
    );
    expect(wrongSite.status).toBe(403);

    const formPost = await app(
      new Request("http://127.0.0.1:8080/api/backups", {
        method: "POST",
        headers: { host: "127.0.0.1:8080", "content-type": "application/x-www-form-urlencoded" },
        body: "x=1",
      }),
    );
    expect(formPost.status).toBe(415);
  });
});
