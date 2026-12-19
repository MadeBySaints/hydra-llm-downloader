import { getConfig, updateConfig } from "../core/config.ts";
import { json, readJsonBody, type Route } from "./base.ts";

export const configRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/config",
    handler: () => json(getConfig()),
  },
  {
    method: "PATCH",
    path: "/api/config",
    handler: async ({ req }) => {
      const patch = await readJsonBody(req);
      return json(updateConfig(patch));
    },
  },
];
