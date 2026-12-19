import { statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";

const UI_ROOT = resolve(import.meta.dir, "..", "ui");

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

// Scripts come only from our own origin. Inline styles stay allowed because
// panel modules set style attributes in templates.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

function textResponse(message: string, status: number, extraHeaders: Record<string, string> = {}): Response {
  return new Response(message, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

/** Serve files from ui/ for GET and HEAD. Safe against path traversal. */
export function serveStatic(req: Request, url: URL, uiRoot: string = UI_ROOT): Response {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return textResponse("Method not allowed", 405, { Allow: "GET, HEAD" });
  }

  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return textResponse("Bad request", 400);
  }

  if (pathname.includes("\0")) return textResponse("Bad request", 400);
  if (pathname === "/") pathname = "/index.html";

  const relative = pathname.replace(/^\/+/, "");
  const filePath = resolve(uiRoot, relative);
  if (filePath !== uiRoot && !filePath.startsWith(uiRoot + sep)) {
    return textResponse("Not found", 404);
  }

  let stats;
  try {
    stats = statSync(filePath);
  } catch {
    return textResponse("Not found", 404);
  }
  if (!stats.isFile()) return textResponse("Not found", 404);

  const extension = extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[extension] ?? "application/octet-stream";
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Content-Length": String(stats.size),
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
  };
  if (extension === ".html") headers["Content-Security-Policy"] = CONTENT_SECURITY_POLICY;

  if (req.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }

  try {
    return new Response(Bun.file(filePath), { status: 200, headers });
  } catch {
    return textResponse("Not found", 404);
  }
}
