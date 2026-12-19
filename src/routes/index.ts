import type { Route } from "./base.ts";
import { configRoutes } from "./config.ts";
import { folderRoutes } from "./folders.ts";
import { healthRoutes } from "./health.ts";
import { systemRoutes } from "./system.ts";

/**
 * All API routes. Later milestones add their own route file and spread it here.
 */
export const routes: Route[] = [
  ...healthRoutes,
  ...configRoutes,
  ...systemRoutes,
  ...folderRoutes,
];
