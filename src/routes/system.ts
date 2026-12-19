import { getConfigPath, getDataDir } from "../core/config.ts";
import { probeSystem } from "../system/probe.ts";
import { json, type Route } from "./base.ts";

export const systemRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/system",
    handler: async () => {
      const info = await probeSystem();
      return json({ ...info, dataDir: getDataDir(), configPath: getConfigPath() });
    },
  },
];
