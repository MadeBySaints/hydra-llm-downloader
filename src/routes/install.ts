import { buildInstallCatalog, resolveInstallMethod } from "../install/catalog.ts";
import { getInstallJobManager } from "../install/jobs.ts";
import { HttpError, json, readJsonBody, type Route } from "./base.ts";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

async function readObjectBody(req: Request, allowedKeys: string[]): Promise<Record<string, unknown>> {
  const record = asRecord(await readJsonBody(req));
  if (!record) throw new HttpError("Request body must be a JSON object.", 400);
  for (const key of Object.keys(record)) {
    if (!allowedKeys.includes(key)) throw new HttpError(`Unknown field: ${key}`, 400);
  }
  return record;
}

export const installRoutes: Route[] = [
  {
    method: "GET",
    path: "/api/install",
    handler: () => json(buildInstallCatalog()),
  },
  {
    method: "POST",
    path: "/api/install/run",
    handler: async ({ req }) => {
      const record = await readObjectBody(req, ["tool", "method"]);
      if (typeof record.tool !== "string" || !record.tool.trim()) throw new HttpError("tool is required.", 400);
      if (typeof record.method !== "string" || !record.method.trim()) throw new HttpError("method is required.", 400);

      const catalog = buildInstallCatalog();
      if (catalog.inDocker) {
        throw new HttpError(
          "This app runs in Docker. A container cannot install software on your computer. Open Hydra directly on your computer to run installs, or copy the command and run it yourself.",
          400,
        );
      }
      if (!catalog.canRun) {
        throw new HttpError("Automatic installs are not supported on this system. Copy the command and run it yourself.", 400);
      }
      const tool = catalog.tools.find((item) => item.id === record.tool);
      if (!tool) throw new HttpError(`Unknown tool: ${record.tool}`, 400);
      const method = tool.methods.find((item) => item.id === record.method);
      if (!method) throw new HttpError(`Unknown method "${record.method}" for ${tool.name}.`, 400);
      if (method.kind === "gui") throw new HttpError("GUI installs open a download page. Use the download link instead.", 400);
      if (!method.runnable) throw new HttpError("This method must be run in a terminal. Copy the command and run it yourself.", 400);

      const target = resolveInstallMethod(tool.id, method.id);
      if (!target) throw new HttpError("This install method is not available on this system.", 400);

      const manager = getInstallJobManager();
      if (manager.runningForTool(tool.id)) {
        throw new HttpError(`An install is already running for ${tool.name}. Wait for it to finish.`, 409);
      }
      const job = manager.start({
        tool: tool.id,
        toolName: tool.name,
        method: method.id,
        label: method.label,
        command: target.command || method.command || "",
        argv: target.argv,
      });
      return json({ job }, 202);
    },
  },
  {
    method: "GET",
    path: "/api/install/jobs/:id",
    handler: ({ params }) => {
      const job = getInstallJobManager().get(params.id ?? "");
      if (!job) throw new HttpError("Install job not found.", 404);
      return json({ job });
    },
  },
];
