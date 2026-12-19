import { json, type Route } from "./base.ts";
import { probeSystem } from "../system/probe.ts";
import { usableMemory } from "../system/recommend.ts";

export const modelRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/models/machine",
    handler: async () => {
      const system = await probeSystem();
      const memory = usableMemory(system);
      return json({
        usableMemoryGB: memory.memoryGB,
        memorySource: memory.source,
        memoryLabel: memory.label,
        ramGB: system.ram.totalGB,
        freeDiskGB: system.disk.freeGB,
        diskTotalGB: system.disk.totalGB,
        overridesApplied: [...system.overridesApplied],
      });
    },
  },
];
