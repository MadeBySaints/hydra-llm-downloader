import { desktopOpenWindow, desktopQuit } from "../tray.ts";
import { HttpError, json, type Route } from "./base.ts";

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
];
