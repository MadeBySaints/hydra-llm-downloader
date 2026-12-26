import { getConfig, removeProviderOption, setProviderOption } from "../core/config.ts";
import {
  ONLINE_PROVIDER_IDS,
  detectLocalApis,
  getOnlineKey,
  getOnlineSnapshot,
  isOnlineProviderId,
  loadOnlineProvider,
  maskOnlineKey,
  normalizeOnlineUrl,
  onlineBaseUrl,
  type OnlineProviderId,
} from "../providers/online.ts";
import { HttpError, json, readJsonBody, type Route } from "./base.ts";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function parseProvider(raw: string | undefined): OnlineProviderId {
  if (!isOnlineProviderId(raw)) {
    throw new HttpError(`Unknown online provider. Use one of: ${ONLINE_PROVIDER_IDS.join(", ")}.`, 404);
  }
  return raw;
}

function validateKey(value: unknown): string {
  if (typeof value !== "string") throw new HttpError("key must be a string.", 400);
  const key = value.trim();
  if (!key) return "";
  if (key.length > 512) throw new HttpError("key is too long (512 characters max).", 400);
  if (/\s/.test(key)) throw new HttpError("key must not contain spaces or line breaks.", 400);
  return key;
}

function keyState(provider: OnlineProviderId): {
  ok: true;
  keyConfigured: boolean;
  keyMasked: string | null;
  url: string;
} {
  const config = getConfig();
  const key = getOnlineKey(provider, config);
  return {
    ok: true,
    keyConfigured: Boolean(key),
    keyMasked: maskOnlineKey(key),
    url: onlineBaseUrl(provider, config),
  };
}

export const onlineRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/online",
    handler: async () => json(await getOnlineSnapshot()),
  },
  {
    method: "GET",
    path: "/api/online/detect",
    handler: async () => json({ detected: await detectLocalApis() }),
  },
  {
    method: "GET",
    path: "/api/online/:provider/models",
    handler: async ({ params }) => {
      const provider = parseProvider(params.provider);
      const snapshot = await loadOnlineProvider(provider);
      return json({
        provider,
        models: snapshot.models,
        status: snapshot.status,
        error: snapshot.error,
      });
    },
  },
  {
    method: "PUT",
    path: "/api/online/:provider",
    handler: async ({ req, params }) => {
      const provider = parseProvider(params.provider);
      const record = asRecord(await readJsonBody(req));
      if (!record) throw new HttpError("Request body must be a JSON object.", 400);
      const allowed = new Set(["key", "url"]);
      for (const key of Object.keys(record)) {
        if (!allowed.has(key)) throw new HttpError(`Unknown field: ${key}`, 400);
      }
      if (!("key" in record) && !("url" in record)) {
        throw new HttpError("Provide key and/or url.", 400);
      }

      // Validate everything before saving anything.
      let nextKey: string | null = null;
      if ("key" in record) {
        nextKey = validateKey(record.key);
      }

      let nextUrl: string | null = null;
      let urlProvided = false;
      if ("url" in record) {
        if (provider !== "freellmapi") {
          throw new HttpError("url can only be changed for FreeLLMAPI.", 400);
        }
        if (typeof record.url !== "string") throw new HttpError("url must be a string.", 400);
        urlProvided = true;
        const raw = record.url.trim();
        if (raw) {
          const normalized = normalizeOnlineUrl(raw);
          if (!normalized) {
            throw new HttpError(
              "url must be an http:// or https:// URL without a user name, password, query or # part (for example http://127.0.0.1:3001).",
              400,
            );
          }
          nextUrl = normalized;
        }
      }

      if ("key" in record) {
        if (nextKey) setProviderOption(provider, "key", nextKey);
        else removeProviderOption(provider, "key");
      }
      if (urlProvided) {
        if (nextUrl) setProviderOption(provider, "url", nextUrl);
        else removeProviderOption(provider, "url");
      }

      return json(keyState(provider));
    },
  },
  {
    method: "DELETE",
    path: "/api/online/:provider/key",
    handler: ({ params }) => {
      const provider = parseProvider(params.provider);
      removeProviderOption(provider, "key");
      return json({ ok: true, keyConfigured: false, keyMasked: null });
    },
  },
];
