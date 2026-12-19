import { handleRoute } from "./router.ts";
import { routes } from "./routes/index.ts";
import { serveStatic } from "./static.ts";

/** Builds the fetch handler. Exported so tests can start a server on any port. */
export function createApp(): (req: Request) => Promise<Response> {
  return async function fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      return handleRoute(routes, req, url);
    }
    return serveStatic(req, url);
  };
}
