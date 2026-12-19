import { APP_NAME, VERSION } from "../core/version.ts";
import { json, type Route } from "./base.ts";

export const healthRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/health",
    handler: () =>
      json({
        ok: true,
        name: APP_NAME,
        version: VERSION,
        uptime: Math.round(process.uptime() * 100) / 100,
      }),
  },
];
