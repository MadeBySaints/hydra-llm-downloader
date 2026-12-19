import { rmSync, statSync } from "node:fs";
import { PROVIDER_IDS, PROVIDER_LABELS, getConfig, type AppConfig, type ProviderId } from "../core/config.ts";
import { describeFolder } from "../core/mounts.ts";
import { getLlamaServerManager } from "../engine/llama-server.ts";
import { scanModels, type ScannedModel } from "../harness/scan.ts";
import { listOllamaModels, ollamaBaseUrl, type OllamaModel } from "../providers/ollama.ts";
import { diskSpaceFor } from "../system/probe.ts";

/** Local model library: GGUF files in provider folders plus Ollama models, with space stats. */

export class LibraryError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "LibraryError";
    this.status = status;
  }
}

export interface LibraryFile extends ScannedModel {
  /** True when the managed llama-server is serving this file. */
  inUse: boolean;
}

export interface LibraryFolderStat {
  provider: ProviderId;
  label: string;
  path: string;
  hostPath: string | null;
  persistent: boolean;
  exists: boolean;
  fileCount: number;
  totalBytes: number;
  freeGB: number;
  totalGB: number;
}

export interface LibraryOllama {
  reachable: boolean;
  url: string;
  error: string | null;
  models: OllamaModel[];
  totalBytes: number;
}

export interface LibrarySnapshot {
  files: LibraryFile[];
  ollama: LibraryOllama;
  folders: LibraryFolderStat[];
  totals: {
    fileCount: number;
    fileBytes: number;
    ollamaCount: number;
    ollamaBytes: number;
    totalBytes: number;
  };
}

export interface LibraryOptions {
  config?: AppConfig;
  scan?: () => ScannedModel[];
  listOllama?: () => Promise<OllamaModel[]>;
  inUseKey?: string | null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The model key locked by the managed server, only while it starts or runs. */
function activeLlamaModelKey(): string | null {
  const state = getLlamaServerManager().getState();
  if (state.status !== "starting" && state.status !== "running") return null;
  return state.modelKey ?? null;
}

export async function buildLibrary(options: LibraryOptions = {}): Promise<LibrarySnapshot> {
  const config = options.config ?? getConfig();
  const scanned = (options.scan ?? (() => scanModels({ folders: config.folders })))();
  const inUseKey = options.inUseKey !== undefined ? options.inUseKey : activeLlamaModelKey();
  const files: LibraryFile[] = scanned.map((model) => ({ ...model, inUse: Boolean(inUseKey && model.key === inUseKey) }));

  const ollamaUrl = ollamaBaseUrl(config);
  let ollama: LibraryOllama;
  try {
    const loader = options.listOllama ?? (() => listOllamaModels({ config }));
    const models = await loader();
    ollama = {
      reachable: true,
      url: ollamaUrl,
      error: null,
      models,
      totalBytes: models.reduce((sum, model) => sum + model.sizeBytes, 0),
    };
  } catch (error) {
    ollama = { reachable: false, url: ollamaUrl, error: messageOf(error), models: [], totalBytes: 0 };
  }

  const folders: LibraryFolderStat[] = PROVIDER_IDS.map((provider) => {
    const path = config.folders[provider];
    const location = describeFolder(path);
    const own = files.filter((file) => file.provider === provider);
    const space = diskSpaceFor(path);
    return {
      provider,
      label: PROVIDER_LABELS[provider],
      path,
      hostPath: location.hostPath,
      persistent: location.persistent,
      exists: isDirectory(path),
      fileCount: own.length,
      totalBytes: own.reduce((sum, file) => sum + file.sizeBytes, 0),
      freeGB: space.freeGB,
      totalGB: space.totalGB,
    };
  });

  const fileBytes = files.reduce((sum, file) => sum + file.sizeBytes, 0);
  return {
    files,
    ollama,
    folders,
    totals: {
      fileCount: files.length,
      fileBytes,
      ollamaCount: ollama.models.length,
      ollamaBytes: ollama.totalBytes,
      totalBytes: fileBytes + ollama.totalBytes,
    },
  };
}

export interface DeleteLibraryResult {
  ok: true;
  key: string;
  path: string;
  name: string;
  freedBytes: number;
}

export interface DeleteLibraryOptions {
  scan?: () => ScannedModel[];
  inUseKey?: string | null;
}

/**
 * Delete one GGUF file from the library. Only files found by the server-side
 * folder scan can be deleted; the browser cannot name an arbitrary path.
 */
export function deleteLibraryFile(keyInput: unknown, options: DeleteLibraryOptions = {}): DeleteLibraryResult {
  if (typeof keyInput !== "string" || !keyInput.trim()) {
    throw new LibraryError("key is required. Pick a model from the local library.", 400);
  }
  const key = keyInput.trim();
  const scanned = (options.scan ?? (() => scanModels()))();
  const model = scanned.find((item) => item.key === key);
  if (!model) throw new LibraryError("Model file not found in the library. Refresh the library and try again.", 404);

  const inUseKey = options.inUseKey !== undefined ? options.inUseKey : activeLlamaModelKey();
  if (inUseKey && inUseKey === model.key) {
    throw new LibraryError("This model is loaded in llama-server. Stop llama-server before you delete it.", 409);
  }

  let freedBytes = model.sizeBytes;
  try {
    const stats = statSync(model.path);
    freedBytes = stats.size;
    rmSync(model.path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new LibraryError("Model file was already removed from disk. Refresh the library.", 404);
    }
    throw new LibraryError(`Could not delete the model file: ${messageOf(error)}`, 500);
  }
  return { ok: true, key: model.key, path: model.path, name: model.file, freedBytes };
}
