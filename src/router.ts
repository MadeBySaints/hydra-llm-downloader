import { ConfigError } from "./core/config.ts";
import { HttpError, errorJson, type Route } from "./routes/base.ts";

/**
 * Small path-template router. Supports exact segments and ":param" segments.
 * Later milestones only register routes; this file should rarely change.
 */
export async function handleRoute(routes: Route[], req: Request, url: URL): Promise<Response> {
  const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
  let pathMatched = false;

  for (const route of routes) {
    const routeSegments = route.path.split("/").filter((segment) => segment.length > 0);
    if (routeSegments.length !== segments.length) continue;

    const params: Record<string, string> = {};
    let matches = true;
    for (let index = 0; index < routeSegments.length; index++) {
      const routeSegment = routeSegments[index]!;
      const segment = segments[index]!;
      if (routeSegment.startsWith(":")) {
        try {
          params[routeSegment.slice(1)] = decodeURIComponent(segment);
        } catch {
          matches = false;
          break;
        }
      } else if (routeSegment !== segment) {
        matches = false;
        break;
      }
    }
    if (!matches) continue;

    pathMatched = true;
    if (route.method !== req.method) continue;

    try {
      return await route.handler({ req, url, params });
    } catch (error) {
      if (error instanceof HttpError) return errorJson(error.message, error.status, error.headers, error.extra);
      if (error instanceof ConfigError) return errorJson(error.message, error.status);
      console.error(`[api] ${req.method} ${url.pathname} failed:`, error);
      return errorJson("Internal server error.", 500);
    }
  }

  if (pathMatched) return errorJson("Method not allowed.", 405);
  return errorJson("Not found.", 404);
}
