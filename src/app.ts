import { checkRequest } from "./core/request-guard.ts";
import { errorJson } from "./routes/base.ts";
import { handleRoute } from "./router.ts";
import { routes } from "./routes/index.ts";
import { serveStatic } from "./static.ts";

function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

function blockedText(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}

/** Builds the fetch handler. Exported so tests can start a server on any port. */
export function createApp(): (req: Request) => Promise<Response> {
  return async function fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const api = isApiPath(url.pathname);

    const guard = checkRequest(req);
    if (!guard.ok) {
      return api ? errorJson(guard.message, guard.status) : blockedText(guard.message, guard.status);
    }

    if (api) return handleRoute(routes, req, url);
    return serveStatic(req, url);
  };
}
