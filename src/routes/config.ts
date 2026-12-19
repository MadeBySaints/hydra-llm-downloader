import { getConfig, updateConfig, type AppConfig } from "../core/config.ts";
import { json, readJsonBody, type Route } from "./base.ts";

const SECRET_KEY = /token|secret|password|api[_-]?key|^key$/i;

function redactOptions(options: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [provider, value] of Object.entries(options)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const clean: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (SECRET_KEY.test(key) && typeof entry === "string" && entry.length > 0) clean[key] = "set";
        else clean[key] = entry;
      }
      out[provider] = clean;
    } else {
      out[provider] = value;
    }
  }
  return out;
}

/**
 * Config as sent to API clients: per-provider secrets (tokens) never leave the
 * server in clear text. Use the dedicated token routes to manage them.
 */
export function publicConfig(config: AppConfig): AppConfig {
  return { ...config, providerOptions: redactOptions(config.providerOptions) };
}

export const configRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/config",
    handler: () => json(publicConfig(getConfig())),
  },
  {
    method: "PATCH",
    path: "/api/config",
    handler: async ({ req }) => {
      const patch = await readJsonBody(req);
      return json(publicConfig(updateConfig(patch)));
    },
  },
];
