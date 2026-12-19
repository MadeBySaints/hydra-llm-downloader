/**
 * Local-only request guard.
 *
 * The browser UI is served from the same loopback origin as the API. This
 * guard stops other web pages and DNS-rebinding tricks from calling the API:
 * only loopback Host names are accepted (unless the user lists extra hosts in
 * HYDRA_ALLOWED_HOSTS), the Origin header must match the Host header, browser
 * cross-site requests are refused, and state-changing requests with a body
 * must use application/json.
 */

export interface RequestGuardOptions {
  /** Extra host names (without port) to accept. Merged with HYDRA_ALLOWED_HOSTS. */
  allowedHosts?: string[];
  /** Override the environment (tests). */
  env?: Record<string, string | undefined>;
}

export type RequestGuardResult = { ok: true } | { ok: false; status: number; message: string };

function fail(status: number, message: string): RequestGuardResult {
  return { ok: false, status, message };
}

export function normalizeHostname(value: string): string {
  return value.trim().toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
}

/** True for localhost, *.localhost, 127.0.0.0/8 and ::1. */
export function isLoopbackHostname(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1") return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) {
    return host.split(".").every((part) => Number(part) >= 0 && Number(part) <= 255);
  }
  return false;
}

/** Parse a Host header into hostname and optional port. Returns null for malformed values. */
export function splitHostHeader(header: string | null | undefined): { hostname: string; port: string | null; host: string } | null {
  if (typeof header !== "string") return null;
  const raw = header.trim().toLowerCase();
  if (!raw || raw.length > 255 || /[\s/\\@?#]/.test(raw)) return null;

  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    if (end < 0) return null;
    const hostname = raw.slice(1, end);
    if (!hostname) return null;
    const rest = raw.slice(end + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) return null;
    return { hostname, port: rest ? rest.slice(1) : null, host: raw };
  }

  const firstColon = raw.indexOf(":");
  const lastColon = raw.lastIndexOf(":");
  // Unbracketed IPv6 addresses are not valid Host headers.
  if (firstColon !== lastColon) return null;
  const hostname = lastColon >= 0 ? raw.slice(0, lastColon) : raw;
  const port = lastColon >= 0 ? raw.slice(lastColon + 1) : null;
  if (!hostname) return null;
  if (port !== null && !/^\d{1,5}$/.test(port)) return null;
  return { hostname, port, host: raw };
}

export function allowedHostsFromEnv(env: Record<string, string | undefined> = process.env): string[] {
  const raw = env.HYDRA_ALLOWED_HOSTS?.trim();
  if (!raw) return [];
  const hosts: string[] = [];
  for (const part of raw.split(/[,\s]+/)) {
    const host = normalizeHostname(part);
    if (host && !hosts.includes(host)) hosts.push(host);
  }
  return hosts;
}

function jsonMediaType(contentType: string): boolean {
  const media = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return media === "application/json";
}

/** Check one request. Never throws. */
export function checkRequest(req: Request, options: RequestGuardOptions = {}): RequestGuardResult {
  const env = options.env ?? process.env;
  const method = req.method.toUpperCase();

  // 1. Host header: blocks DNS rebinding (an attacker domain that resolves to 127.0.0.1).
  const hostHeader = req.headers.get("host");
  const host = splitHostHeader(hostHeader);
  if (!host) {
    return fail(403, "This app only accepts requests addressed to localhost, 127.0.0.1 or [::1].");
  }
  const extraHosts = new Set<string>([...allowedHostsFromEnv(env), ...(options.allowedHosts ?? []).map(normalizeHostname)]);
  if (!isLoopbackHostname(host.hostname) && !extraHosts.has(host.hostname)) {
    return fail(403, "This app only accepts requests addressed to localhost, 127.0.0.1 or [::1].");
  }

  // 2. Browser cross-site signals.
  const fetchSite = (req.headers.get("sec-fetch-site") ?? "").trim().toLowerCase();
  if (fetchSite === "cross-site") {
    return fail(403, "Cross-site requests are not allowed.");
  }

  // 3. Origin, when the browser sends it, must match this server exactly.
  const origin = req.headers.get("origin");
  if (origin !== null) {
    if (origin.trim().toLowerCase() === "null") {
      return fail(403, "Cross-site requests are not allowed.");
    }
    let originUrl: URL;
    try {
      originUrl = new URL(origin);
    } catch {
      return fail(403, "Cross-site requests are not allowed.");
    }
    if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
      return fail(403, "Cross-site requests are not allowed.");
    }
    if (originUrl.host.toLowerCase() !== hostHeader!.trim().toLowerCase()) {
      return fail(403, "Cross-site requests are not allowed.");
    }
    if (!isLoopbackHostname(originUrl.hostname) && !extraHosts.has(normalizeHostname(originUrl.hostname))) {
      return fail(403, "Cross-site requests are not allowed.");
    }
  }

  // 4. Requests with a body must be JSON. Simple HTML forms and text/plain
  //    fetch calls cannot reach state-changing routes.
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    const contentType = req.headers.get("content-type");
    const contentLength = (req.headers.get("content-length") ?? "").trim();
    const hasBody = req.headers.get("transfer-encoding") !== null || (contentLength !== "" && contentLength !== "0");
    if (contentType !== null) {
      if (!jsonMediaType(contentType)) {
        return fail(415, "Requests with a body must use Content-Type: application/json.");
      }
    } else if (hasBody) {
      return fail(415, "Requests with a body must use Content-Type: application/json.");
    }
  }

  return { ok: true };
}
