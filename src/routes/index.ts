import type { Route } from "./base.ts";
import { backupRoutes } from "./backups.ts";
import { chatRoutes } from "./chat.ts";
import { configRoutes } from "./config.ts";
import { desktopRoutes } from "./desktop.ts";
import { downloadRoutes } from "./downloads.ts";
import { folderRoutes } from "./folders.ts";
import { harnessRoutes } from "./harness.ts";
import { healthRoutes } from "./health.ts";
import { huggingFaceRoutes } from "./huggingface.ts";
import { installRoutes } from "./install.ts";
import { libraryRoutes } from "./library.ts";
import { llamaServerRoutes } from "./llama-server.ts";
import { lookupRoutes } from "./lookups.ts";
import { modelScopeRoutes } from "./modelscope.ts";
import { modelRoutes } from "./models.ts";
import { ollamaRoutes } from "./ollama.ts";
import { onlineRoutes } from "./online.ts";
import { suggestionRoutes } from "./suggestions.ts";
import { systemRoutes } from "./system.ts";

/**
 * All API routes. Later milestones add their own route file and spread it here.
 */
export const routes: Route[] = [
  ...healthRoutes,
  ...configRoutes,
  ...desktopRoutes,
  ...systemRoutes,
  ...folderRoutes,
  ...huggingFaceRoutes,
  ...lookupRoutes,
  ...modelScopeRoutes,
  ...modelRoutes,
  ...onlineRoutes,
  ...suggestionRoutes,
  ...downloadRoutes,
  ...harnessRoutes,
  ...ollamaRoutes,
  ...chatRoutes,
  ...installRoutes,
  ...libraryRoutes,
  ...llamaServerRoutes,
  ...backupRoutes,
];
