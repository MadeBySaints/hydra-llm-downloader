import { getConfig, type AppConfig } from "../core/config.ts";
import { isInDocker } from "../core/mounts.ts";
import type { ScannedModel } from "./scan.ts";

/**
 * Harness knowledge base and visibility rules.
 *
 * Hydra can see files and folder locations, not another app's index. So each
 * harness gets one of three states per downloaded model:
 *  - "visible":     the file is where that harness looks, or it loads any path.
 *  - "action":      the file is on the host, but the harness needs a step
 *                   (import, link, or loading by path). Commands are included.
 *  - "unavailable": the file is not on the host (temporary in Docker) or the
 *                   harness cannot use this kind of file.
 */

export type HarnessId = "llamacpp" | "ollama" | "lmstudio" | "jan" | "gpt4all" | "textgen" | "transformers";
export type HostOSKey = "windows" | "macos" | "linux";
export type VisibilityState = "visible" | "action" | "unavailable";

export const HOST_OS_KEYS: HostOSKey[] = ["windows", "macos", "linux"];

export interface OSStrings {
  windows: string;
  macos: string;
  linux: string;
}

export interface HarnessDefinition {
  id: HarnessId;
  name: string;
  kind: "cli" | "runtime" | "app" | "library";
  envVar: string | null;
  defaultFolders: OSStrings;
  notes: string;
}

export interface OllamaStatus {
  reachable: boolean;
  url: string;
  models: string[];
  error?: string;
}

export interface VisibilityContext {
  ollama?: OllamaStatus | null;
  /** Optional host folders set by the user (for app harnesses or the HF cache). */
  harnessFolders?: Partial<Record<HarnessId, string | null>>;
}

export interface HarnessVisibility {
  harnessId: HarnessId;
  harnessName: string;
  state: VisibilityState;
  reason: string;
  commands: OSStrings;
}

export interface ModelVisibility extends ScannedModel {
  visibility: HarnessVisibility[];
}

export const HARNESS_DEFINITIONS: HarnessDefinition[] = [
  {
    id: "llamacpp",
    name: "llama.cpp",
    kind: "cli",
    envVar: "LLAMA_CACHE",
    defaultFolders: {
      windows: "Any host folder with -m (cache: %USERPROFILE%\\.cache\\llama.cpp or LLAMA_CACHE)",
      macos: "Any host folder with -m (cache: ~/.cache/llama.cpp or LLAMA_CACHE)",
      linux: "Any host folder with -m (cache: ~/.cache/llama.cpp or LLAMA_CACHE)",
    },
    notes: "llama.cpp loads any GGUF file by path. llama-cli and llama-server read that path directly; no central folder is needed.",
  },
  {
    id: "ollama",
    name: "Ollama",
    kind: "runtime",
    envVar: "OLLAMA_MODELS",
    defaultFolders: {
      windows: "%USERPROFILE%\\.ollama\\models",
      macos: "~/.ollama/models",
      linux: "/usr/share/ollama/.ollama/models (service) or ~/.ollama/models",
    },
    notes: "Ollama keeps models in its own store. Import a GGUF once with ollama create, or pull models in the Downloads tab. GGUF files are not picked up from a folder.",
  },
  {
    id: "lmstudio",
    name: "LM Studio",
    kind: "app",
    envVar: null,
    defaultFolders: {
      windows: "%USERPROFILE%\\.lmstudio\\models",
      macos: "~/.lmstudio/models (older: ~/.cache/lm-studio/models)",
      linux: "~/.lmstudio/models (older: ~/.cache/lm-studio/models)",
    },
    notes: "LM Studio lists GGUF files under its models folder, including subfolders. Change the folder in LM Studio (My Models) if yours is different.",
  },
  {
    id: "jan",
    name: "Jan",
    kind: "app",
    envVar: null,
    defaultFolders: {
      windows: "%USERPROFILE%\\jan\\models",
      macos: "~/jan/models",
      linux: "~/jan/models",
    },
    notes: "Jan lists models under its models folder. Point Jan at your download folder in its settings if yours is different.",
  },
  {
    id: "gpt4all",
    name: "GPT4All",
    kind: "app",
    envVar: null,
    defaultFolders: {
      windows: "%LOCALAPPDATA%\\nomic.ai\\GPT4All",
      macos: "~/Library/Application Support/nomic.ai/GPT4All",
      linux: "~/.local/share/nomic.ai/GPT4All (CLI cache: ~/.cache/gpt4all)",
    },
    notes: "The GPT4All desktop app keeps its own models folder. Check the Models folder in its settings if your path is different.",
  },
  {
    id: "textgen",
    name: "text-generation-webui",
    kind: "app",
    envVar: null,
    defaultFolders: {
      windows: "%USERPROFILE%\\text-generation-webui\\models (or your install folder)",
      macos: "~/text-generation-webui/models (or your install folder)",
      linux: "~/text-generation-webui/models (or your install folder)",
    },
    notes: "text-generation-webui reads models from its models folder or from the model path you set in its Model tab.",
  },
  {
    id: "transformers",
    name: "Transformers / vLLM",
    kind: "library",
    envVar: "HF_HOME",
    defaultFolders: {
      windows: "%USERPROFILE%\\.cache\\huggingface\\hub",
      macos: "~/.cache/huggingface/hub",
      linux: "~/.cache/huggingface/hub",
    },
    notes: "Transformers and vLLM can load a local folder or GGUF file by path. The shared Hugging Face cache uses a different folder layout.",
  },
];

const HARNESS_BY_ID = new Map<HarnessId, HarnessDefinition>(HARNESS_DEFINITIONS.map((item) => [item.id, item]));

/** Folder-name patterns (lowercase, forward slashes) that mean "inside this app's library". */
const FOLDER_PATTERNS: Partial<Record<HarnessId, string[]>> = {
  lmstudio: ["/.lmstudio/models/", "/.cache/lm-studio/models/"],
  jan: ["/jan/models/"],
  gpt4all: ["/.cache/gpt4all/", "/nomic.ai/gpt4all/"],
  textgen: ["/text-generation-webui/models/"],
  transformers: ["/.cache/huggingface/hub/"],
};

/** Where each app keeps its models, as shell expressions for link commands. */
const LINK_TARGETS: Partial<Record<HarnessId, OSStrings>> = {
  lmstudio: {
    windows: "$env:USERPROFILE\\.lmstudio\\models",
    macos: "$HOME/.lmstudio/models",
    linux: "$HOME/.lmstudio/models",
  },
  jan: {
    windows: "$env:USERPROFILE\\jan\\models",
    macos: "$HOME/jan/models",
    linux: "$HOME/jan/models",
  },
  gpt4all: {
    windows: "$env:LOCALAPPDATA\\nomic.ai\\GPT4All",
    macos: "$HOME/Library/Application Support/nomic.ai/GPT4All",
    linux: "$HOME/.local/share/nomic.ai/GPT4All",
  },
  textgen: {
    windows: "$env:USERPROFILE\\text-generation-webui\\models",
    macos: "$HOME/text-generation-webui/models",
    linux: "$HOME/text-generation-webui/models",
  },
};

const DEFAULT_OLLAMA_LOCAL = "http://127.0.0.1:11434";
const DEFAULT_OLLAMA_DOCKER = "http://ollama:11434";
const OLLAMA_TIMEOUT_MS = 1200;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function emptyCommands(): OSStrings {
  return { windows: "", macos: "", linux: "" };
}

// ---------------------------------------------------------------------------
// Small helpers (exported for tests)
// ---------------------------------------------------------------------------

export function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/** A safe Ollama model name for `ollama create`, e.g. "hydra-qwen2-5-7b-instruct-q4-k-m". */
export function suggestOllamaName(model: Pick<ScannedModel, "name" | "file" | "quant">): string {
  const fallback = model.file.replace(/\.gguf$/i, "");
  let base = (model.name || fallback).split("/").pop() ?? fallback;
  const quant = model.quant;
  if (quant) {
    const escaped = quant.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    base = base.replace(new RegExp(`[-_.]?${escaped}[-_.]?`, "i"), " ");
  }
  base = base.replace(/[-_.]?gguf$/i, "");
  const slug = `hydra-${slugify(base)}${quant ? `-${slugify(quant)}` : ""}`
    .replace(/-+/g, "-")
    .slice(0, 60)
    .replace(/-+$/, "");
  return slug.length > "hydra-".length ? slug : `hydra-model${quant ? `-${slugify(quant)}` : ""}`;
}

/** Common Linux distribution names used in HYDRA_HOST_OS (lowercase substrings). */
const LINUX_HINTS = [
  "linux",
  "ubuntu",
  "debian",
  "fedora",
  "mint",
  "arch",
  "manjaro",
  "centos",
  "rhel",
  "red hat",
  "rocky",
  "alma",
  "suse",
  "nixos",
  "kali",
  "elementary",
  "pop!_os",
  "pop os",
  "wsl",
];

export function hostOsToKey(value: string): HostOSKey | null {
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return null;
  // Check macOS first: "darwin" contains "win".
  if (text.includes("mac") || text.includes("darwin") || text.includes("os x")) return "macos";
  if (text.includes("win")) return "windows";
  if (LINUX_HINTS.some((hint) => text.includes(hint))) return "linux";
  return null;
}

/** Quote a value for a POSIX shell (single quotes, embedded quotes escaped). */
export function quotePosix(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Quote a value for PowerShell (single-quoted string, embedded quotes doubled). */
export function quotePowerShell(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function dirnameHost(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (slash < 0) return trimmed;
  if (slash === 0) return trimmed.slice(0, 1);
  if (/^[A-Za-z]:$/.test(trimmed.slice(0, slash))) return trimmed.slice(0, slash + 1);
  return trimmed.slice(0, slash);
}

function normalizeHost(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function isPathInsideHostFolder(hostPath: string, hostFolder: string): boolean {
  const target = normalizeHost(hostFolder);
  if (!target) return false;
  const candidate = normalizeHost(hostPath);
  if (!candidate) return false;
  return candidate.startsWith(`${target}/`);
}

function matchesHarnessFolder(hostPath: string, harnessId: HarnessId, context: VisibilityContext): boolean {
  const override = context.harnessFolders?.[harnessId];
  if (override && isPathInsideHostFolder(hostPath, override)) return true;
  const patterns = FOLDER_PATTERNS[harnessId];
  if (!patterns) return false;
  const normalized = `/${hostPath.replace(/\\/g, "/").replace(/^\/+/, "")}/`.toLowerCase();
  return patterns.some((pattern) => normalized.includes(pattern));
}

export function parseOllamaTags(data: unknown): string[] {
  if (!data || typeof data !== "object") return [];
  const models = (data as { models?: unknown }).models;
  if (!Array.isArray(models)) return [];
  const names: string[] = [];
  for (const item of models) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const raw = typeof record.name === "string" ? record.name : typeof record.model === "string" ? record.model : "";
    const name = raw.trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

function hasOllamaModel(tags: string[], suggested: string): boolean {
  const wanted = suggested.toLowerCase();
  return tags.some((tag) => {
    let name = tag.trim().toLowerCase();
    if (name.endsWith(":latest")) name = name.slice(0, -":latest".length);
    return name === wanted;
  });
}

// ---------------------------------------------------------------------------
// Ollama connection (read-only live check; never throws)
// ---------------------------------------------------------------------------

function httpUrlOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s/]+/i.test(raw)) return null;
  return raw;
}

export function resolveOllamaUrl(config: AppConfig = getConfig()): string {
  const fromEnv = httpUrlOrNull(process.env.HYDRA_OLLAMA_URL);
  if (fromEnv) return fromEnv;
  const options = config.providerOptions?.ollama;
  if (options && typeof options === "object" && !Array.isArray(options)) {
    const configured = httpUrlOrNull((options as Record<string, unknown>).url);
    if (configured) return configured;
  }
  return isInDocker() ? DEFAULT_OLLAMA_DOCKER : DEFAULT_OLLAMA_LOCAL;
}

export interface OllamaStatusOptions {
  url?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export async function getOllamaStatus(options: OllamaStatusOptions = {}): Promise<OllamaStatus> {
  let url: string;
  try {
    url = httpUrlOrNull(options.url) ?? resolveOllamaUrl();
  } catch {
    url = DEFAULT_OLLAMA_LOCAL;
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? OLLAMA_TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${url}/api/tags`, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      return { reachable: false, url, models: [], error: `Ollama answered with HTTP ${response.status}.` };
    }
    const data: unknown = await response.json();
    return { reachable: true, url, models: parseOllamaTags(data) };
  } catch (error) {
    return { reachable: false, url, models: [], error: messageOf(error) };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Visibility per harness
// ---------------------------------------------------------------------------

function makeVisibility(
  def: HarnessDefinition,
  state: VisibilityState,
  reason: string,
  commands: OSStrings = emptyCommands(),
): HarnessVisibility {
  return { harnessId: def.id, harnessName: def.name, state, reason, commands };
}

function quoteForOS(hostPath: string): { windows: string; posix: string } {
  return { windows: quotePowerShell(hostPath), posix: quotePosix(hostPath) };
}

function llamaCppVisibility(def: HarnessDefinition, model: ScannedModel, host: string): HarnessVisibility {
  const quoted = quoteForOS(host);
  if (model.isMmproj) {
    const template = (quote: string) => `llama-server -m <main-model.gguf> --mmproj ${quote}\nllama-cli -m <main-model.gguf> --mmproj ${quote}`;
    return makeVisibility(
      def,
      "visible",
      "Vision projector (mmproj) file. Pass it with --mmproj together with the matching main model file.",
      { windows: template(quoted.windows), macos: template(quoted.posix), linux: template(quoted.posix) },
    );
  }
  const template = (quote: string) => `llama-cli -m ${quote}\nllama-server -m ${quote}`;
  return makeVisibility(
    def,
    "visible",
    "llama.cpp loads any GGUF by path, so this file is ready to run from the host.",
    { windows: template(quoted.windows), macos: template(quoted.posix), linux: template(quoted.posix) },
  );
}

function ollamaCreateCommands(hostFile: string, name: string): OSStrings {
  const fromLine = `FROM "${hostFile.replace(/"/g, '\\"')}"`;
  const windows = `Set-Content -Path Modelfile -Value ${quotePowerShell(fromLine)}\nollama create ${name} -f Modelfile`;
  const posix = `cat > Modelfile <<'EOF'\n${fromLine}\nEOF\nollama create ${name} -f Modelfile`;
  return { windows, macos: posix, linux: posix };
}

function ollamaVisibility(
  def: HarnessDefinition,
  model: ScannedModel,
  host: string,
  context: VisibilityContext,
): HarnessVisibility {
  if (model.isMmproj) {
    return makeVisibility(
      def,
      "unavailable",
      "Vision projector (mmproj) files are helper files for llama.cpp and similar runtimes. Ollama cannot import them on their own.",
    );
  }
  const name = suggestOllamaName(model);
  const status = context.ollama ?? null;

  if (status && status.reachable && hasOllamaModel(status.models, name)) {
    const command = `ollama run ${name}`;
    return makeVisibility(
      def,
      "visible",
      `Ollama is reachable and has a model named "${name}".`,
      { windows: command, macos: command, linux: command },
    );
  }

  const reason = status && status.reachable
    ? `Ollama is reachable at ${status.url}, but it has its own model store. Import this file once with ollama create to register it as "${name}".`
    : `Ollama keeps models in its own store and was not reachable for a live check. Import this file once with ollama create to register it as "${name}", or pull models in the Downloads tab.`;
  return makeVisibility(def, "action", reason, ollamaCreateCommands(host, name));
}

function transformersVisibility(
  def: HarnessDefinition,
  model: ScannedModel,
  host: string,
  context: VisibilityContext,
): HarnessVisibility {
  if (model.isMmproj) {
    return makeVisibility(
      def,
      "unavailable",
      "Vision projector (mmproj) files are only used by llama.cpp and compatible runtimes, not by Transformers or vLLM.",
    );
  }
  if (matchesHarnessFolder(host, "transformers", context)) {
    return makeVisibility(
      def,
      "visible",
      "This file is inside the Hugging Face cache folder, so Transformers and vLLM can find it.",
    );
  }

  const dir = dirnameHost(host);
  const pyDir = dir.replace(/\\/g, "/").replace(/'/g, "\\'");
  const fileName = model.file.replace(/'/g, "\\'");
  const vllmWindows = `vllm serve ${quotePowerShell(host)}`;
  const vllmPosix = `vllm serve ${quotePosix(host)}`;
  const python = `python -c "from transformers import AutoModelForCausalLM; AutoModelForCausalLM.from_pretrained('${pyDir}', gguf_file='${fileName}')"`;
  return makeVisibility(
    def,
    "action",
    "Not in the Hugging Face cache (which uses its own folder layout). vLLM can serve this GGUF by path, and Transformers can load it with the gguf_file option (install the gguf package).",
    {
      windows: `${vllmWindows}\n${python}`,
      macos: `${vllmPosix}\n${python}`,
      linux: `${vllmPosix}\n${python}`,
    },
  );
}

function appVisibility(
  def: HarnessDefinition,
  model: ScannedModel,
  host: string,
  context: VisibilityContext,
): HarnessVisibility {
  if (matchesHarnessFolder(host, def.id, context)) {
    return makeVisibility(def, "visible", `This file is inside the ${def.name} models folder.`);
  }

  const links = LINK_TARGETS[def.id];
  if (!links) {
    return makeVisibility(def, "action", `Point ${def.name} at your download folder, or move the file there.`);
  }

  const dir = dirnameHost(host);
  const linkName = suggestOllamaName(model);
  const windows = `New-Item -ItemType Junction -Path "${links.windows}\\${linkName}" -Target ${quotePowerShell(dir)}`;
  const macos = `ln -s ${quotePosix(dir)} "${links.macos}/${linkName}"`;
  const linux = `ln -s ${quotePosix(dir)} "${links.linux}/${linkName}"`;
  const reason = `Not in the ${def.name} models folder. Link this model folder into ${def.name}, point ${def.name} at your download folder, or move the file there. Hydra checks folder locations, not the app's index.`;
  return makeVisibility(def, "action", reason, { windows, macos, linux });
}

export function computeVisibility(model: ScannedModel, context: VisibilityContext = {}): HarnessVisibility[] {
  const persistent = Boolean(model.persistent && model.hostPath);
  const host = model.hostPath ?? "";

  return HARNESS_DEFINITIONS.map((def) => {
    if (!persistent) {
      return makeVisibility(
        def,
        "unavailable",
        "This file is not on the host: it is outside a host mount (temporary inside Docker). Move it to a mounted folder to use it from harnesses on your machine.",
      );
    }
    switch (def.id) {
      case "llamacpp":
        return llamaCppVisibility(def, model, host);
      case "ollama":
        return ollamaVisibility(def, model, host, context);
      case "transformers":
        return transformersVisibility(def, model, host, context);
      default:
        return appVisibility(def, model, host, context);
    }
  });
}

export function harnessDefinition(id: HarnessId): HarnessDefinition | undefined {
  return HARNESS_BY_ID.get(id);
}
