import { probeSystem } from "../system/probe.ts";
import { recommendModels } from "../system/recommend.ts";
import { errorJson, json, type Route } from "./base.ts";

export const suggestionRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/suggestions",
    handler: async () => {
      try {
        const system = await probeSystem();
        return json(recommendModels(system));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return errorJson(`Could not build model suggestions: ${message}`, 500);
      }
    },
  },
];
