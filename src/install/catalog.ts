import { existsSync } from "node:fs";
import os from "node:os";
import { getHostOS, isInDocker } from "../core/mounts.ts";
import { hostOsToKey, type HostOSKey } from "../harness/harnesses.ts";

/**
 * Install catalog: tools that run local models, with GUI, command line and
 * winget methods for each supported OS. Only the fixed commands defined here
 * can be run. The client never sends a command string.
 */

export type InstallOs = "windows" | "macos" | "linux";
export type InstallMethodKind = "cli" | "gui" | "winget";

export interface PublicInstallMethod {
  id: string;
  kind: InstallMethodKind;
  label: string;
  description: string;
  command: string | null;
  url: string | null;
  runnable: boolean;
  note: string | null;
}

export interface PublicInstallTool {
  id: string;
  name: string;
  summary: string;
  portHint: string;
  installed: boolean;
  foundAt: string | null;
  methods: PublicInstallMethod[];
}

export interface InstallCatalog {
  os: InstallOs | null;
  osLabel: string;
  inDocker: boolean;
  canRun: boolean;
  note: string;
  tools: PublicInstallTool[];
}

interface InstallMethodInternal {
  id: string;
  kind: InstallMethodKind;
  label: string;
  description: string;
  command?: string;
  url?: string;
  runnable: boolean;
  note?: string;
  /** Fixed argument list for the job runner. Never built from client input. */
  argv?: string[];
}

interface InstallToolInternal {
  id: string;
  name: string;
  summary: string;
  portHint: string;
  detect: (osKey: InstallOs | null) => string | null;
  methods: (osKey: InstallOs | null) => InstallMethodInternal[];
}

const OS_LABELS: Record<InstallOs, string> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
};

function mapPlatform(platform: string): InstallOs | null {
  if (platform === "win32") return "windows";
  if (platform === "darwin") return "macos";
  if (platform === "linux") return "linux";
  return null;
}

/** Detect the OS that install commands target. In Docker, use the reported host OS. */
export function detectInstallOs(options: { inDocker?: boolean; platform?: NodeJS.Platform; hostOS?: string } = {}): InstallOs | null {
  const inDocker = options.inDocker ?? isInDocker();
  if (!inDocker) return mapPlatform(options.platform ?? process.platform);
  const hostOS = options.hostOS ?? getHostOS();
  return hostOsToKey(hostOS) as HostOSKey | null;
}

// ---------------------------------------------------------------------------
// Installed detection (read only: PATH lookup and a few known paths)
// ---------------------------------------------------------------------------

function whichAny(names: string[]): string | null {
  for (const name of names) {
    try {
      const found = Bun.which(name);
      if (found) return found;
    } catch {
      // ignore PATH lookup errors
    }
  }
  return null;
}

function findFirstExisting(paths: string[]): string | null {
  for (const path of paths) {
    try {
      if (path && existsSync(path)) return path;
    } catch {
      // ignore bad paths
    }
  }
  return null;
}

function localAppData(): string {
  const fromEnv = process.env.LOCALAPPDATA?.trim();
  if (fromEnv) return fromEnv.replace(/\\/g, "/").replace(/\/+$/, "");
  return `${os.homedir().replace(/\\/g, "/")}/AppData/Local`;
}

function homePath(suffix: string): string {
  return `${os.homedir().replace(/\\/g, "/").replace(/\/+$/, "")}/${suffix}`;
}

function detectOllama(osKey: InstallOs | null): string | null {
  const onPath = whichAny(["ollama"]);
  if (onPath) return onPath;
  if (osKey === "windows") {
    return findFirstExisting([`${localAppData()}/Programs/Ollama/ollama.exe`, "C:/Program Files/Ollama/ollama.exe"]);
  }
  if (osKey === "macos") return findFirstExisting(["/Applications/Ollama.app", homePath("Applications/Ollama.app")]);
  if (osKey === "linux") return findFirstExisting(["/usr/local/bin/ollama", "/usr/bin/ollama"]);
  return null;
}

function detectLlamacpp(osKey: InstallOs | null): string | null {
  const onPath = whichAny(["llama-server", "llama-cli", "llama"]);
  if (onPath) return onPath;
  if (osKey === "windows") {
    const links = `${localAppData()}/Microsoft/WinGet/Links`;
    return findFirstExisting([`${links}/llama-server.exe`, `${links}/llama-cli.exe`, `${links}/llama.exe`]);
  }
  if (osKey === "macos") {
    return findFirstExisting(["/opt/homebrew/bin/llama-server", "/usr/local/bin/llama-server", homePath(".local/bin/llama-server")]);
  }
  if (osKey === "linux") {
    return findFirstExisting(["/usr/local/bin/llama-server", "/usr/bin/llama-server", homePath(".local/bin/llama-server")]);
  }
  return null;
}

function detectLmStudio(osKey: InstallOs | null): string | null {
  const onPath = whichAny(["lms", "lm-studio"]);
  if (onPath) return onPath;
  if (osKey === "windows") {
    const lad = localAppData();
    return findFirstExisting([
      `${homePath(".lmstudio/bin/lms.exe")}`,
      `${lad}/LM-Studio/LM Studio.exe`,
      `${lad}/Programs/LM Studio/LM Studio.exe`,
      `${lad}/Programs/LM Studio`,
      `${lad}/LM-Studio`,
      homePath(".lmstudio"),
    ]);
  }
  if (osKey === "macos") {
    return findFirstExisting(["/Applications/LM Studio.app", homePath(".lmstudio/bin/lms"), homePath(".lmstudio")]);
  }
  if (osKey === "linux") {
    return findFirstExisting([homePath(".lmstudio/bin/lms"), homePath(".lmstudio")]);
  }
  return null;
}

function detectJan(osKey: InstallOs | null): string | null {
  const onPath = whichAny(["jan"]);
  if (onPath) return onPath;
  if (osKey === "windows") {
    const lad = localAppData();
    return findFirstExisting([`${lad}/Programs/Jan/Jan.exe`, `${lad}/Programs/Jan`, `${lad}/Programs/jan`, `${lad}/Jan`, homePath(".jan")]);
  }
  if (osKey === "macos") return findFirstExisting(["/Applications/Jan.app", homePath(".jan")]);
  if (osKey === "linux") return findFirstExisting(["/usr/bin/jan", homePath(".jan")]);
  return null;
}

// ---------------------------------------------------------------------------
// Method builders. Commands and winget IDs are fixed and verified.
// ---------------------------------------------------------------------------

const POWERSHELL = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command"];

function wingetMethod(packageId: string, description: string, note?: string): InstallMethodInternal {
  const command = `winget install --id ${packageId} --exact --accept-source-agreements --accept-package-agreements`;
  const method: InstallMethodInternal = {
    id: "winget",
    kind: "winget",
    label: "winget",
    description,
    command,
    runnable: true,
    argv: ["winget", "install", "--id", packageId, "--exact", "--accept-source-agreements", "--accept-package-agreements"],
  };
  if (note) method.note = note;
  return method;
}

function powershellCliMethod(label: string, description: string, command: string, note?: string): InstallMethodInternal {
  const method: InstallMethodInternal = {
    id: "cli",
    kind: "cli",
    label,
    description,
    command,
    runnable: true,
    argv: [...POWERSHELL, command],
  };
  if (note) method.note = note;
  return method;
}

function shCliMethod(label: string, description: string, command: string, runnable: boolean, note?: string, id = "cli"): InstallMethodInternal {
  const method: InstallMethodInternal = {
    id,
    kind: "cli",
    label,
    description,
    command,
    runnable,
  };
  if (runnable) method.argv = ["sh", "-c", command];
  if (note) method.note = note;
  return method;
}

const TOOL_DEFS: InstallToolInternal[] = [
  {
    id: "ollama",
    name: "Ollama",
    summary: "The easiest way to run local models. Pull models, then chat with them here. Hydra finds Ollama automatically.",
    portHint: "Ollama serves its API on http://127.0.0.1:11434. Chat uses it without extra setup.",
    detect: detectOllama,
    methods: (osKey) => {
      const methods: InstallMethodInternal[] = [
        {
          id: "gui",
          kind: "gui",
          label: "GUI installer",
          description: "Download the Ollama installer for your system. On Windows it installs in your account without admin rights.",
          url: "https://ollama.com/download",
          runnable: false,
        },
      ];
      if (osKey === "windows") {
        methods.push(
          powershellCliMethod(
            "PowerShell install script",
            "Official Ollama install script. Installs for your user account and starts Ollama.",
            "irm https://ollama.com/install.ps1 | iex",
            "Runs in PowerShell. Windows may show a security prompt.",
          ),
          wingetMethod("Ollama.Ollama", "Install Ollama with the Windows Package Manager (winget).", "Windows may show a permission (UAC) prompt."),
        );
      } else if (osKey === "macos" || osKey === "linux") {
        methods.push(
          shCliMethod(
            "Terminal install script",
            "Official Ollama install script (curl | sh).",
            "curl -fsSL https://ollama.com/install.sh | sh",
            false,
            "Copy this into a terminal. The script may ask for your password.",
          ),
        );
      }
      return methods;
    },
  },
  {
    id: "llamacpp",
    name: "llama.cpp",
    summary: "Fast llama.cpp tools (llama-server, llama-cli). Runs GGUF model files from the Models and Downloads tabs.",
    portHint: "Start the server on port 8081 so it does not collide with Hydra: llama-server -m <model.gguf> --port 8081",
    detect: detectLlamacpp,
    methods: (osKey) => {
      const methods: InstallMethodInternal[] = [
        {
          id: "gui",
          kind: "gui",
          label: "llama.app (installer and chat app)",
          description: "Download llama.app for your system. It includes a local chat app and the llama.cpp tools.",
          url: "https://llama.app/",
          runnable: false,
        },
        {
          id: "releases",
          kind: "gui",
          label: "Prebuilt binaries (GitHub)",
          description: "Download a release archive for your OS and GPU. Unzip it and add the folder to your PATH.",
          url: "https://github.com/ggml-org/llama.cpp/releases",
          runnable: false,
        },
      ];
      if (osKey === "windows") {
        methods.push(
          powershellCliMethod(
            "llama.app PowerShell installer",
            "Installs the llama.cpp tools and adds the llama commands to your user PATH.",
            "irm https://llama.app/install.ps1 | iex",
            "Runs in PowerShell.",
          ),
          wingetMethod("ggml.llamacpp", "Installs the Vulkan build from winget. It works with NVIDIA, AMD and Intel GPUs."),
        );
      } else if (osKey === "macos" || osKey === "linux") {
        methods.push(
          shCliMethod(
            "llama.app install script",
            "Installs the llama tools into ~/.local/bin. No admin rights needed.",
            "curl -LsSf https://llama.app/install.sh | sh",
            true,
          ),
          shCliMethod(
            "Homebrew",
            "Prebuilt Homebrew formula with llama-server and llama-cli.",
            "brew install llama.cpp",
            false,
            "Copy this into a terminal. It requires Homebrew.",
            "brew",
          ),
        );
      }
      return methods;
    },
  },
  {
    id: "lmstudio",
    name: "LM Studio",
    summary: "A desktop app for local models. Its local server speaks the same API as llama.cpp, so you can chat with it here.",
    portHint: "In LM Studio, open the Developer tab, load a model and start the server. Then set the server URL in Chat settings to http://127.0.0.1:1234/v1.",
    detect: detectLmStudio,
    methods: (osKey) => {
      const methods: InstallMethodInternal[] = [
        {
          id: "gui",
          kind: "gui",
          label: "GUI app (download)",
          description: "Download the LM Studio desktop app for your system.",
          url: "https://lmstudio.ai/download",
          runnable: false,
        },
      ];
      if (osKey === "windows") {
        methods.push(wingetMethod("ElementLabs.LMStudio", "Install the LM Studio desktop app with winget."));
      }
      return methods;
    },
  },
  {
    id: "jan",
    name: "Jan",
    summary: "An open-source desktop chat app for local models. Turn on its local API server to chat with Jan's models from Hydra.",
    portHint: "In Jan, turn on the Local API Server. Then set the server URL in Chat settings to http://127.0.0.1:1337/v1.",
    detect: detectJan,
    methods: (osKey) => {
      const methods: InstallMethodInternal[] = [
        {
          id: "gui",
          kind: "gui",
          label: "GUI app (download)",
          description: "Download the Jan desktop app. Windows installers are on the download page.",
          url: "https://jan.ai/download",
          runnable: false,
        },
      ];
      if (osKey === "windows") {
        methods.push(wingetMethod("Jan.Jan", "Install the Jan desktop app with winget."));
      }
      return methods;
    },
  },
];

export interface BuildCatalogOptions {
  /** Override the detected OS (use null when the OS is unknown, for example Docker without a host OS). */
  os?: InstallOs | null;
  inDocker?: boolean;
  /** Override installed detection (tests). */
  detect?: (toolId: string, osKey: InstallOs | null) => string | null;
}

function publicMethod(method: InstallMethodInternal, canRun: boolean): PublicInstallMethod {
  return {
    id: method.id,
    kind: method.kind,
    label: method.label,
    description: method.description,
    command: method.command ?? null,
    url: method.url ?? null,
    runnable: canRun && method.runnable && Boolean(method.argv),
    note: method.note ?? null,
  };
}

export function buildInstallCatalog(options: BuildCatalogOptions = {}): InstallCatalog {
  const inDocker = options.inDocker ?? isInDocker();
  const osKey = "os" in options ? (options.os ?? null) : detectInstallOs({ inDocker });
  const canRun = !inDocker && osKey !== null;
  const detectFn = options.detect;

  let note: string;
  if (inDocker) {
    note = "This app runs in Docker. A container cannot install software on your computer. Open Hydra directly on your computer to run installs, or copy the commands and run them yourself.";
  } else if (!osKey) {
    note = "Automatic installs are not supported on this system. Use the download links or copy the commands.";
  } else {
    note = `Install methods for ${OS_LABELS[osKey]}. Copy a command, or click Run to start the install on this computer.`;
  }

  const tools: PublicInstallTool[] = TOOL_DEFS.map((tool) => {
    const foundAt = detectFn ? detectFn(tool.id, osKey) : tool.detect(osKey);
    return {
      id: tool.id,
      name: tool.name,
      summary: tool.summary,
      portHint: tool.portHint,
      installed: Boolean(foundAt),
      foundAt: foundAt ?? null,
      methods: tool.methods(osKey).map((method) => publicMethod(method, canRun)),
    };
  });

  return {
    os: osKey,
    osLabel: osKey ? OS_LABELS[osKey] : "Unknown",
    inDocker,
    canRun,
    note,
    tools,
  };
}

export interface InstallRunTarget {
  toolId: string;
  toolName: string;
  methodId: string;
  label: string;
  command: string;
  argv: string[];
}

/**
 * Find the fixed command for a tool + method pair. Returns null when the pair
 * is unknown, not for this OS, or not runnable. This is the only place install
 * commands come from.
 */
export function resolveInstallMethod(toolId: string, methodId: string, options: BuildCatalogOptions = {}): InstallRunTarget | null {
  const inDocker = options.inDocker ?? isInDocker();
  const osKey = "os" in options ? (options.os ?? null) : detectInstallOs({ inDocker });
  if (inDocker || !osKey) return null;
  const tool = TOOL_DEFS.find((item) => item.id === toolId);
  if (!tool) return null;
  const method = tool.methods(osKey).find((item) => item.id === methodId);
  if (!method || !method.runnable || !method.argv || method.kind === "gui") return null;
  return {
    toolId: tool.id,
    toolName: tool.name,
    methodId: method.id,
    label: method.label,
    command: method.command ?? "",
    argv: [...method.argv],
  };
}
