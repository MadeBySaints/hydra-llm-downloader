import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";

/**
 * Scoped workspace tools. A chat can have one folder as its workspace. The
 * model can list, read and write files through server-side tools. Every path
 * is resolved inside that folder: absolute paths, `..`, and symlinks that
 * point outside the workspace are rejected.
 */

export const MAX_TOOL_READ_BYTES = 64_000;
export const MAX_TOOL_WRITE_BYTES = 128_000;
export const MAX_LIST_ENTRIES = 200;

export class WorkspaceToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceToolError";
  }
}

export interface WorkspaceToolResult {
  ok: boolean;
  /** Text returned to the model. */
  content: string;
  /** Short note shown in the chat UI. */
  summary: string;
}

export interface WorkspaceToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export const WORKSPACE_TOOL_SPECS: WorkspaceToolSpec[] = [
  {
    name: "workspace_list",
    description:
      "List files and subfolders inside the chat workspace. Use an empty path for the workspace root. Folders end with a slash.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Folder path relative to the workspace root. Leave empty for the root." },
      },
      required: [],
    },
  },
  {
    name: "workspace_read",
    description: "Read a text file inside the chat workspace. Files are read as UTF-8 and must be 64 KB or smaller.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to the workspace root." },
      },
      required: ["path"],
    },
  },
  {
    name: "workspace_write",
    description:
      "Create or replace a text file inside the chat workspace. Missing parent folders are created. Content must be 128 KB or smaller.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to the workspace root." },
        content: { type: "string", description: "Complete new file content." },
      },
      required: ["path", "content"],
    },
  },
];

/** True when `candidate` is the same as, or inside, `root`. Both must be absolute. */
export function isPathInside(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  if (rel === "") return true;
  if (isAbsolute(rel)) return false;
  return rel !== ".." && !rel.startsWith(`..${"/"}`) && !rel.startsWith(`..${"\\"}`);
}

function cleanRelativePath(input: unknown, allowEmpty: boolean): string {
  if (input === undefined || input === null) {
    if (allowEmpty) return "";
    throw new WorkspaceToolError("path is required.");
  }
  if (typeof input !== "string") throw new WorkspaceToolError("path must be a string.");
  const raw = input.trim();
  if (raw.includes("\u0000")) throw new WorkspaceToolError("path contains an invalid character.");
  if (!raw) {
    if (allowEmpty) return "";
    throw new WorkspaceToolError("path must not be empty.");
  }
  const unified = raw.replace(/\\/g, "/");
  if (unified.startsWith("/") || /^[A-Za-z]:/.test(unified) || isAbsolute(raw)) {
    throw new WorkspaceToolError("Use a path relative to the workspace folder, not an absolute path.");
  }
  const parts: string[] = [];
  for (const part of unified.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") throw new WorkspaceToolError("Paths must stay inside the workspace folder ('..' is not allowed).");
    parts.push(part);
  }
  if (parts.length === 0) {
    if (allowEmpty) return "";
    throw new WorkspaceToolError("path must point to a file inside the workspace.");
  }
  return parts.join("/");
}

function realRoot(root: string): string {
  let stats;
  try {
    stats = statSync(root);
  } catch {
    throw new WorkspaceToolError(`Workspace folder not found: ${root}`);
  }
  if (!stats.isDirectory()) throw new WorkspaceToolError(`Workspace is not a folder: ${root}`);
  try {
    return realpathSync(root);
  } catch {
    return resolve(root);
  }
}

/**
 * Resolve a relative path inside the real workspace root. Existing paths must
 * resolve (after symlinks) inside the root. New paths must have an existing
 * ancestor inside the root.
 */
function resolveInside(rootReal: string, relativePath: string): string {
  const candidate = resolve(rootReal, relativePath);
  if (!isPathInside(rootReal, candidate)) throw new WorkspaceToolError("Path leaves the workspace folder.");

  if (existsSync(candidate)) {
    let real: string;
    try {
      real = realpathSync(candidate);
    } catch {
      throw new WorkspaceToolError(`Could not resolve path: ${relativePath}`);
    }
    if (!isPathInside(rootReal, real)) throw new WorkspaceToolError("Path leaves the workspace folder.");
    return candidate;
  }

  // For a new path, check the nearest existing ancestor is inside the root.
  let ancestor = dirname(candidate);
  for (let depth = 0; depth < 64; depth += 1) {
    if (existsSync(ancestor)) {
      let real: string;
      try {
        real = realpathSync(ancestor);
      } catch {
        throw new WorkspaceToolError(`Could not resolve path: ${relativePath}`);
      }
      if (!isPathInside(rootReal, real)) throw new WorkspaceToolError("Path leaves the workspace folder.");
      break;
    }
    const parent = dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  return candidate;
}

export interface WorkspaceListEntry {
  name: string;
  type: "dir" | "file";
  sizeBytes: number | null;
  modifiedAt: string | null;
}

export function listWorkspace(root: string, pathInput: unknown = ""): { path: string; entries: WorkspaceListEntry[]; truncated: boolean } {
  const rootReal = realRoot(root);
  const rel = cleanRelativePath(pathInput, true);
  const target = resolveInside(rootReal, rel);
  let stats;
  try {
    stats = statSync(target);
  } catch {
    throw new WorkspaceToolError(`Folder not found: ${rel || "."}`);
  }
  if (!stats.isDirectory()) throw new WorkspaceToolError(`Not a folder: ${rel}`);

  let dirents;
  try {
    dirents = readdirSync(target, { withFileTypes: true });
  } catch (error) {
    throw new WorkspaceToolError(`Could not read folder: ${error instanceof Error ? error.message : String(error)}`);
  }

  const entries: WorkspaceListEntry[] = [];
  for (const dirent of dirents) {
    if (dirent.isSymbolicLink()) continue;
    if (!dirent.isDirectory() && !dirent.isFile()) continue;
    const full = resolve(target, dirent.name);
    let sizeBytes: number | null = null;
    let modifiedAt: string | null = null;
    try {
      const itemStats = statSync(full);
      if (dirent.isFile()) sizeBytes = itemStats.size;
      modifiedAt = itemStats.mtime.toISOString();
    } catch {
      // keep null values
    }
    entries.push({ name: dirent.name, type: dirent.isDirectory() ? "dir" : "file", sizeBytes, modifiedAt });
  }
  entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });
  const truncated = entries.length > MAX_LIST_ENTRIES;
  return { path: rel || ".", entries: entries.slice(0, MAX_LIST_ENTRIES), truncated };
}

export function readWorkspaceFile(root: string, pathInput: unknown): { path: string; text: string; bytes: number } {
  const rootReal = realRoot(root);
  if (typeof pathInput !== "string" || !pathInput.trim()) throw new WorkspaceToolError("path is required.");
  const rel = cleanRelativePath(pathInput, false);
  const target = resolveInside(rootReal, rel);
  let stats;
  try {
    stats = statSync(target);
  } catch {
    throw new WorkspaceToolError(`File not found: ${rel}`);
  }
  if (!stats.isFile()) throw new WorkspaceToolError(`Not a file: ${rel}`);
  if (stats.size > MAX_TOOL_READ_BYTES) {
    throw new WorkspaceToolError(`File is too large to read with tools (${stats.size} bytes; max ${MAX_TOOL_READ_BYTES}).`);
  }
  const buffer = readFileSync(target);
  if (buffer.includes(0)) throw new WorkspaceToolError(`File appears to be binary: ${rel}`);
  return { path: rel, text: buffer.toString("utf8"), bytes: buffer.length };
}

export function writeWorkspaceFile(root: string, pathInput: unknown, contentInput: unknown): { path: string; bytes: number } {
  const rootReal = realRoot(root);
  if (typeof pathInput !== "string" || !pathInput.trim()) throw new WorkspaceToolError("path is required.");
  if (typeof contentInput !== "string") throw new WorkspaceToolError("content must be a string.");
  if (contentInput.includes("\u0000")) throw new WorkspaceToolError("content contains an invalid character.");
  const bytes = Buffer.byteLength(contentInput, "utf8");
  if (bytes > MAX_TOOL_WRITE_BYTES) {
    throw new WorkspaceToolError(`Content is too large to write with tools (${bytes} bytes; max ${MAX_TOOL_WRITE_BYTES}).`);
  }
  const rel = cleanRelativePath(pathInput, false);
  const target = resolveInside(rootReal, rel);
  if (existsSync(target)) {
    let stats;
    try {
      stats = lstatSync(target);
    } catch {
      throw new WorkspaceToolError(`Could not inspect path: ${rel}`);
    }
    if (stats.isSymbolicLink()) throw new WorkspaceToolError("Writing through a symbolic link is not allowed.");
    if (stats.isDirectory()) throw new WorkspaceToolError(`Path is a folder: ${rel}`);
  }
  try {
    mkdirSync(dirname(target), { recursive: true });
    // Re-check the parent after creating folders so a symlinked parent cannot redirect the write.
    const parentReal = realpathSync(dirname(target));
    if (!isPathInside(rootReal, parentReal)) throw new WorkspaceToolError("Path leaves the workspace folder.");
    writeFileSync(target, contentInput, { encoding: "utf8" });
  } catch (error) {
    if (error instanceof WorkspaceToolError) throw error;
    throw new WorkspaceToolError(`Could not write file: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { path: rel, bytes };
}

function parseArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== "string" || !raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new WorkspaceToolError("Tool arguments must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new WorkspaceToolError("Tool arguments must be a JSON object.");
  return parsed as Record<string, unknown>;
}

/** Run one workspace tool and always return a result the model can read. */
export function executeWorkspaceTool(root: string, name: string, rawArguments: unknown): WorkspaceToolResult {
  const safeArgs = (() => {
    try {
      return parseArguments(rawArguments);
    } catch {
      return null;
    }
  })();
  const fail = (message: string, summary: string): WorkspaceToolResult => ({ ok: false, content: `Error: ${message}`, summary });

  if (!safeArgs) return fail("Tool arguments must be a valid JSON object.", `${name} failed`);

  try {
    if (name === "workspace_list") {
      const result = listWorkspace(root, safeArgs.path ?? "");
      const lines = result.entries.map((entry) => {
        const kind = entry.type === "dir" ? "dir " : "file";
        const size = entry.type === "file" && entry.sizeBytes !== null ? ` (${entry.sizeBytes} bytes)` : "";
        return `${kind}  ${entry.name}${entry.type === "dir" ? "/" : ""}${size}`;
      });
      const body = lines.length ? lines.join("\n") : "(empty folder)";
      const suffix = result.truncated ? `\n(showing the first ${MAX_LIST_ENTRIES} entries)` : "";
      return {
        ok: true,
        content: `Workspace folder ${result.path}:\n${body}${suffix}`,
        summary: `list ${result.path} (${result.entries.length} ${result.entries.length === 1 ? "entry" : "entries"})`,
      };
    }
    if (name === "workspace_read") {
      const result = readWorkspaceFile(root, safeArgs.path);
      return { ok: true, content: result.text, summary: `read ${result.path} (${result.bytes} bytes)` };
    }
    if (name === "workspace_write") {
      const result = writeWorkspaceFile(root, safeArgs.path, safeArgs.content);
      return { ok: true, content: `Wrote ${result.bytes} bytes to ${result.path}.`, summary: `write ${result.path} (${result.bytes} bytes)` };
    }
    return fail(`Unknown tool: ${name}`, `${name} failed`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const path = typeof safeArgs.path === "string" ? safeArgs.path.slice(0, 80) : "";
    return fail(message, `${name.replace(/^workspace_/, "")} ${path ? `${path} ` : ""}failed`.trim());
  }
}

/** True when a folder exists and is a directory. */
export function isWorkspaceFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** System prompt note added when a chat has a workspace. */
export function workspaceSystemNote(root: string): string {
  return [
    `This chat is scoped to the workspace folder: ${root}`,
    "You can use the workspace_list, workspace_read and workspace_write tools to inspect and change files in that folder.",
    "Tool paths are relative to the workspace folder. Files must be small (64 KB to read, 128 KB to write). Do not try to access files outside the workspace.",
  ].join(" ");
}
