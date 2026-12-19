export class HttpError extends Error {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly extra: Record<string, unknown>;

  constructor(message: string, status = 400, headers: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.headers = headers;
    this.extra = extra;
  }
}

export interface RouteContext {
  req: Request;
  url: URL;
  params: Record<string, string>;
}

export type RouteHandler = (context: RouteContext) => Response | Promise<Response>;

export interface Route {
  method: string;
  /** Path template, for example "/api/folders/:provider". */
  path: string;
  handler: RouteHandler;
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function errorJson(
  message: string,
  status = 400,
  headers: Record<string, string> = {},
  extra: Record<string, unknown> = {},
): Response {
  return new Response(JSON.stringify({ error: message, ...extra }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
}

export const MAX_BODY_BYTES = 1024 * 1024;

export async function readJsonBody(req: Request): Promise<unknown> {
  let text: string;
  try {
    text = await req.text();
  } catch {
    throw new HttpError("Could not read the request body.", 400);
  }
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) {
    throw new HttpError("Request body is too large.", 413);
  }
  if (!text.trim()) throw new HttpError("Request body is empty.", 400);
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError("Request body must be valid JSON.", 400);
  }
}
