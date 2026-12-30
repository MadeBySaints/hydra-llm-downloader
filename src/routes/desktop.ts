import { getStartupStatus, setStartupEnabled, StartupShortcutError } from "../core/startup-shortcut.ts";
import { desktopOpenWindow, desktopQuit } from "../tray.ts";
import { HttpError, json, readJsonBody, type Route } from "./base.ts";

export const desktopRoutes: Route[] = [
  {
    method: "POST",
    path: "/api/desktop/open-window",
    handler: async () => {
      const result = await desktopOpenWindow();
      if (!result) throw new HttpError("Desktop window controls are not available in this mode.", 409);
      return json({ ok: true, ...result });
    },
  },
  {
    method: "POST",
    path: "/api/desktop/quit",
    handler: () => {
      if (!desktopQuit()) throw new HttpError("Desktop window controls are not available in this mode.", 409);
      return json({ ok: true });
    },
  },
  {
    method: "GET",
    path: "/api/desktop/startup",
    handler: () => json({ ok: true, ...getStartupStatus() }),
  },
  {
    method: "PUT",
    path: "/api/desktop/startup",
    handler: async ({ req }) => {
      const body = await readJsonBody(req);
      const record = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
      if (!record || typeof record.enabled !== "boolean") {
        throw new HttpError("enabled must be true or false.", 400);
      }
      try {
        const status = setStartupEnabled(record.enabled);
        return json({ ok: true, ...status });
      } catch (error) {
        if (error instanceof StartupShortcutError) throw new HttpError(error.message, error.status);
        throw error;
      }
    },
  },
];
