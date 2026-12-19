import { lookupSummary } from "../providers/lookup.ts";
import { json, type Route } from "./base.ts";

export const lookupRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/lookups",
    handler: () => json({ providers: lookupSummary() }),
  },
];
