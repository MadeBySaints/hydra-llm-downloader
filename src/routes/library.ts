import { HttpError, json, readJsonBody, type Route } from "./base.ts";
import { detectDefaultLocations } from "../library/detect.ts";
import { LibraryError, buildLibrary, deleteLibraryFile } from "../library/local.ts";
import {
  OllamaLibraryError,
  getOllamaLibraryTags,
  searchOllamaLibrary,
} from "../providers/ollama-library.ts";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function toHttpError(error: unknown): never {
  if (error instanceof LibraryError) throw new HttpError(error.message, error.status);
  if (error instanceof OllamaLibraryError) throw new HttpError(error.message, error.status);
  throw error;
}

export const libraryRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/library",
    handler: async () => json(await buildLibrary()),
  },
  {
    method: "GET",
    path: "/api/library/detect",
    handler: () => json(detectDefaultLocations()),
  },
  {
    method: "DELETE",
    path: "/api/library/files",
    handler: async ({ req }) => {
      const record = asRecord(await readJsonBody(req));
      if (!record) throw new HttpError("Request body must be a JSON object.", 400);
      for (const key of Object.keys(record)) {
        if (key !== "key") throw new HttpError(`Unknown field: ${key}`, 400);
      }
      try {
        return json(deleteLibraryFile(record.key));
      } catch (error) {
        toHttpError(error);
      }
    },
  },
  {
    method: "GET",
    path: "/api/ollama/library",
    handler: async ({ url }) => {
      const query = url.searchParams.get("q") ?? "";
      if (query.length > 100) throw new HttpError("q must be 100 characters or fewer.", 400);
      const sortRaw = url.searchParams.get("sort");
      if (sortRaw !== null && sortRaw !== "" && sortRaw !== "popular" && sortRaw !== "newest") {
        throw new HttpError("sort must be popular or newest.", 400);
      }
      const sort = sortRaw === "newest" ? "newest" : "popular";
      try {
        const models = await searchOllamaLibrary(query, { sort });
        return json({ models, query: query.trim(), sort });
      } catch (error) {
        toHttpError(error);
      }
    },
  },
  {
    method: "GET",
    path: "/api/ollama/library/:name",
    handler: async ({ params }) => {
      try {
        const name = params.name ?? "";
        const tags = await getOllamaLibraryTags(name);
        return json({ model: name, tags });
      } catch (error) {
        toHttpError(error);
      }
    },
  },
];
