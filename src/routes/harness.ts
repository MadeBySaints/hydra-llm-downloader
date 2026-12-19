import { getHostOS, isInDocker } from "../core/mounts.ts";
import { HARNESS_DEFINITIONS, computeVisibility, getOllamaStatus, hostOsToKey } from "../harness/harnesses.ts";
import { scanModels } from "../harness/scan.ts";
import { errorJson, json, type Route } from "./base.ts";

export const harnessRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/harness",
    handler: async () => {
      try {
        const models = scanModels();
        const ollama = await getOllamaStatus();
        const hostOS = getHostOS();
        return json({
          inDocker: isInDocker(),
          hostOS,
          defaultOS: hostOsToKey(hostOS),
          harnesses: HARNESS_DEFINITIONS,
          ollama: { reachable: ollama.reachable, url: ollama.url },
          models: models.map((model) => ({
            ...model,
            visibility: computeVisibility(model, { ollama }),
          })),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return errorJson(`Could not check harness visibility: ${message}`, 500);
      }
    },
  },
];
