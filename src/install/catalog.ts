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
  linkLabel: string | null;
  runnable: boolean;
  note: string | null;
}

export interface PublicInstallStat {
  label: string;
  value: string;
}

export interface PublicInstallTool {
  id: string;
  name: string;
  summary: string;
  pros: string[];
  stats: PublicInstallStat[];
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
  linkLabel?: string;
  runnable: boolean;
  note?: string;
  /** Fixed argument list for the job runner. Never built from client input. */
  argv?: string[];
}

interface InstallToolInternal {
  id: string;
  name: string;
  summary: string;
  /** Short benefit points shown on the card. */
  pros?: string[];
  /** Key facts such as models, context and limits. */
  stats?: PublicInstallStat[];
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

function detectClaudeCode(osKey: InstallOs | null): string | null {
  const onPath = whichAny(["claude"]);
  if (onPath) return onPath;
  if (osKey === "windows") {
    const lad = localAppData();
    return findFirstExisting([
      homePath(".local/bin/claude.exe"),
      homePath(".local/bin/claude"),
      `${lad}/Programs/claude/claude.exe`,
      `${lad}/Programs/Claude Code/claude.exe`,
    ]);
  }
  if (osKey === "macos") {
    return findFirstExisting([homePath(".local/bin/claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude"]);
  }
  if (osKey === "linux") {
    return findFirstExisting([homePath(".local/bin/claude"), "/usr/local/bin/claude", "/usr/bin/claude"]);
  }
  return null;
}

function detectCodexCli(osKey: InstallOs | null): string | null {
  const onPath = whichAny(["codex"]);
  if (onPath) return onPath;
  if (osKey === "windows") {
    const lad = localAppData();
    return findFirstExisting([
      homePath(".local/bin/codex.exe"),
      homePath(".local/bin/codex"),
      `${lad}/Programs/OpenAI/Codex/bin/codex.exe`,
      `${lad}/Programs/OpenAI/Codex/bin/codex`,
    ]);
  }
  if (osKey === "macos") {
    return findFirstExisting([homePath(".local/bin/codex"), "/opt/homebrew/bin/codex", "/usr/local/bin/codex"]);
  }
  if (osKey === "linux") {
    return findFirstExisting([homePath(".local/bin/codex"), "/usr/local/bin/codex", "/usr/bin/codex"]);
  }
  return null;
}

function detectFreeLlmApi(osKey: InstallOs | null): string | null {
  const onPath = whichAny(["freellmapi"]);
  if (onPath) return onPath;
  if (osKey === "windows") {
    const lad = localAppData();
    return findFirstExisting([
      homePath("freellmapi"),
      `${lad}/Programs/FreeLLMAPI/FreeLLMAPI.exe`,
      `${lad}/Programs/freellmapi/freellmapi.exe`,
    ]);
  }
  if (osKey === "macos" || osKey === "linux") return findFirstExisting([homePath("freellmapi")]);
  return null;
}

function detectFreebuff(osKey: InstallOs | null): string | null {
  const onPath = whichAny(["freebuff"]);
  if (onPath) return onPath;
  if (osKey === "windows") {
    const lad = localAppData();
    return findFirstExisting([
      `${lad}/Programs/Freebuff/Freebuff.exe`,
      `${lad}/Programs/freebuff/freebuff.exe`,
    ]);
  }
  if (osKey === "macos") return findFirstExisting(["/Applications/Freebuff.app", homePath("Applications/Freebuff.app")]);
  if (osKey === "linux") return findFirstExisting(["/usr/bin/freebuff", "/usr/local/bin/freebuff"]);
  return null;
}

function detectFreecode(osKey: InstallOs | null): string | null {
  const onPath = whichAny(["freecode"]);
  if (onPath) return onPath;
  if (osKey === "windows") {
    const lad = localAppData();
    return findFirstExisting([`${lad}/Programs/freecode/freecode.exe`]);
  }
  if (osKey === "macos") return findFirstExisting(["/Applications/freecode.app", homePath("Applications/freecode.app")]);
  if (osKey === "linux") return findFirstExisting([homePath(".local/bin/freecode")]);
  return null;
}

function detectCapy(osKey: InstallOs | null): string | null {
  const onPath = whichAny(["capy"]);
  if (onPath) return onPath;
  if (osKey === "windows") {
    const lad = localAppData();
    return findFirstExisting([`${lad}/Programs/Capy/Capy.exe`, `${lad}/Programs/capy/capy.exe`]);
  }
  if (osKey === "macos") return findFirstExisting(["/Applications/Capy.app", homePath("Applications/Capy.app")]);
  if (osKey === "linux") return findFirstExisting(["/usr/bin/capy", "/usr/local/bin/capy"]);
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

function powershellCliMethod(label: string, description: string, command: string, note?: string, id = "cli"): InstallMethodInternal {
  const method: InstallMethodInternal = {
    id,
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

const BUFFY_SHARE_URL = "https://freebuff.com/?ref=ref-bacb370d-00d2-4b35-b8c6-76a931529443&via=rewards_link";
const FREECODE_SHARE_URL = "https://freecode.sh/?ref=fm4WDJWH-Lzg";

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
  {
    id: "claude-code",
    name: "Claude Code (CLI)",
    summary: "Anthropic's coding agent for the terminal. Hydra can install it and update it for you. Sign in with a Claude account, or use a Claude API key in Online to chat with Claude here.",
    portHint: "Run `claude` in a terminal to sign in. To chat with Claude in Hydra, add an Anthropic API key in Online.",
    detect: detectClaudeCode,
    methods: (osKey) => {
      const methods: InstallMethodInternal[] = [
        {
          id: "gui",
          kind: "gui",
          label: "Download page (Claude Code)",
          description: "Open the official Claude Code page for install notes and sign-in help.",
          url: "https://claude.com/product/claude-code",
          runnable: false,
        },
      ];
      if (osKey === "windows") {
        methods.push(
          powershellCliMethod(
            "PowerShell installer (install)",
            "Official native installer. Installs Claude Code for your user account and adds the claude command.",
            "irm https://claude.ai/install.ps1 | iex",
            "Runs in PowerShell. Open a new terminal after it finishes.",
          ),
          powershellCliMethod(
            "PowerShell installer (update)",
            "Official native installer. Updates Claude Code to the latest version.",
            "irm https://claude.ai/install.ps1 | iex",
            "Updates your existing Claude Code install.",
            "update",
          ),
          {
            id: "npm",
            kind: "cli",
            label: "npm (install or update)",
            description: "Install or update Claude Code with npm. Needs Node.js 18 or newer.",
            command: "npm install -g @anthropic-ai/claude-code@latest",
            runnable: false,
            note: "Copy and run in a terminal.",
          },
        );
      } else if (osKey === "macos" || osKey === "linux") {
        methods.push(
          shCliMethod(
            "Install script (install)",
            "Official native installer. Installs Claude Code for your user account.",
            "curl -fsSL https://claude.ai/install.sh | bash",
            true,
            "Runs in a shell. Installs Claude Code for your user account.",
            "cli",
          ),
          shCliMethod(
            "Install script (update)",
            "Official native installer. Updates Claude Code to the latest version.",
            "curl -fsSL https://claude.ai/install.sh | bash",
            true,
            "Updates your existing Claude Code install.",
            "update",
          ),
          {
            id: "npm",
            kind: "cli",
            label: "npm (install or update)",
            description: "Install or update Claude Code with npm. Needs Node.js 18 or newer.",
            command: "npm install -g @anthropic-ai/claude-code@latest",
            runnable: false,
            note: "Copy and run in a terminal.",
          },
        );
      }
      return methods;
    },
  },
  {
    id: "codex-cli",
    name: "Codex CLI (OpenAI)",
    summary: "OpenAI's coding agent for the terminal. Hydra can install it and update it for you. Sign in with ChatGPT, or add an OpenAI API key in Online to chat with OpenAI models here.",
    portHint: "Run `codex` in a terminal to sign in with your ChatGPT account or an API key. To chat with OpenAI models in Hydra, add an OpenAI API key in Online.",
    detect: detectCodexCli,
    methods: (osKey) => {
      const methods: InstallMethodInternal[] = [
        {
          id: "gui",
          kind: "gui",
          label: "Setup guide and downloads (Codex CLI)",
          description: "Open the official Codex CLI page for installers, sign-in and release notes.",
          url: "https://developers.openai.com/codex/cli",
          runnable: false,
        },
      ];
      if (osKey === "windows") {
        methods.push(
          powershellCliMethod(
            "PowerShell installer (install)",
            "Official standalone installer. Installs Codex CLI for your user account and adds it to your PATH.",
            "irm https://chatgpt.com/codex/install.ps1 | iex",
            "Runs in PowerShell. Open a new terminal after it finishes.",
          ),
          powershellCliMethod(
            "PowerShell installer (update)",
            "Official standalone installer. Updates Codex CLI to the latest version.",
            "irm https://chatgpt.com/codex/install.ps1 | iex",
            "Updates your existing Codex CLI install.",
            "update",
          ),
          {
            id: "npm",
            kind: "cli",
            label: "npm (install or update)",
            description: "Install or update Codex CLI with npm. Needs Node.js 16 or newer.",
            command: "npm install -g @openai/codex@latest",
            runnable: false,
            note: "Copy and run in a terminal.",
          },
        );
      } else if (osKey === "macos" || osKey === "linux") {
        methods.push(
          shCliMethod(
            "Install script (install)",
            "Official standalone installer. Installs Codex CLI for your user account.",
            "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
            true,
            "Runs in a shell. Installs codex into your user account.",
            "cli",
          ),
          shCliMethod(
            "Install script (update)",
            "Official standalone installer. Updates Codex CLI to the latest version.",
            "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
            true,
            "Updates your existing Codex CLI install.",
            "update",
          ),
          {
            id: "npm",
            kind: "cli",
            label: "npm (install or update)",
            description: "Install or update Codex CLI with npm. Needs Node.js 16 or newer.",
            command: "npm install -g @openai/codex@latest",
            runnable: false,
            note: "Copy and run in a terminal.",
          },
        );
      }
      return methods;
    },
  },
  {
    id: "freellmapi",
    name: "FreeLLMAPI",
    summary: "A local router that puts many free LLM provider keys behind one OpenAI-compatible address at http://localhost:3001. Install it or update it, add free provider keys in its dashboard, then paste its unified key in Online.",
    portHint: "Open the FreeLLMAPI dashboard at http://localhost:3001, add provider keys, copy the unified key, and paste it in Online. Then pick models in Chat.",
    detect: detectFreeLlmApi,
    methods: (osKey) => {
      const methods: InstallMethodInternal[] = [
        {
          id: "releases",
          kind: "gui",
          label: "GitHub Releases (desktop app)",
          description: "Download the FreeLLMAPI desktop app installer from GitHub Releases.",
          url: "https://github.com/tashfeenahmed/freellmapi/releases/latest",
          runnable: false,
        },
        {
          id: "site",
          kind: "gui",
          label: "Website and setup docs",
          description: "Read the FreeLLMAPI setup guide and model catalog.",
          url: "https://freellmapi.co/",
          runnable: false,
        },
      ];
      if (osKey === "windows") {
        methods.push(
          {
            id: "store",
            kind: "gui",
            label: "Microsoft Store (Windows)",
            description: "Install the signed FreeLLMAPI desktop app from the Microsoft Store. The Store keeps it updated.",
            url: "https://apps.microsoft.com/detail/9PBN6G8K2B7F",
            runnable: false,
          },
          {
            id: "winget",
            kind: "winget",
            label: "winget (Microsoft Store install)",
            description: "Install the signed FreeLLMAPI desktop app from the Microsoft Store with winget. It installs for your user account.",
            command: "winget install --id 9PBN6G8K2B7F --source msstore --exact --accept-source-agreements --accept-package-agreements",
            runnable: true,
            argv: [
              "winget",
              "install",
              "--id",
              "9PBN6G8K2B7F",
              "--source",
              "msstore",
              "--exact",
              "--accept-source-agreements",
              "--accept-package-agreements",
            ],
            note: "Uses the Microsoft Store source. The Store also keeps the app updated.",
          },
          {
            id: "winget-update",
            kind: "winget",
            label: "winget (Microsoft Store update)",
            description: "Ask winget to update the FreeLLMAPI desktop app from the Microsoft Store. The Store also updates it automatically.",
            command: "winget upgrade --id 9PBN6G8K2B7F --source msstore --accept-source-agreements --accept-package-agreements",
            runnable: true,
            argv: [
              "winget",
              "upgrade",
              "--id",
              "9PBN6G8K2B7F",
              "--source",
              "msstore",
              "--accept-source-agreements",
              "--accept-package-agreements",
            ],
            note: "Updates your existing FreeLLMAPI Store app.",
          },
          {
            id: "cli",
            kind: "cli",
            label: "Docker install (WSL or Git Bash)",
            description: "Official one-line installer. Needs Docker. The desktop app above is the easier path on Windows.",
            command: "curl -fsSL https://freellmapi.co/install.sh | bash",
            runnable: false,
            note: "Copy into WSL or Git Bash with Docker running. It creates ~/freellmapi and starts the container on http://localhost:3001.",
          },
          {
            id: "update",
            kind: "cli",
            label: "Docker update (WSL or Git Bash)",
            description: "Re-run the installer to update the container. Your data and keys stay.",
            command: "curl -fsSL https://freellmapi.co/install.sh | bash",
            runnable: false,
            note: "Copy into WSL or Git Bash with Docker running.",
          },
        );
      } else if (osKey === "macos" || osKey === "linux") {
        methods.push(
          shCliMethod(
            "Docker install script",
            "Official one-line installer. Needs Docker. Creates ~/freellmapi and starts it on http://localhost:3001.",
            "curl -fsSL https://freellmapi.co/install.sh | bash",
            true,
            "Runs in a shell. Needs Docker.",
            "cli",
          ),
          shCliMethod(
            "Docker update script",
            "Re-run the installer to update FreeLLMAPI to the latest image. Your data and keys stay.",
            "curl -fsSL https://freellmapi.co/install.sh | bash",
            true,
            "Updates your existing Docker install.",
            "update",
          ),
        );
      }
      return methods;
    },
  },
  {
    id: "buffy",
    name: "Buffy",
    summary: "Freebuff's free personal AI assistant. One endless thread that sets reminders, watches your apps, browses, shops with your approval, and starts Code or Chat runs for you. Funded by ads, with no credit card needed.",
    pros: [
      "One thread that stays in sync on web, desktop, iOS and Android.",
      "His own cloud computer and browser, so his code runs away from your computer.",
      "Starts and steers Freebuff Code and Chat runs, and reports back as cards.",
      "Connects to Gmail, Calendar, Slack, Notion, Linear and GitHub.",
      "Free and ad-funded. Messages in the Buffy thread do not use your coding hours.",
    ],
    stats: [
      {
        label: "Free models",
        value:
          "DeepSeek V4.1 Flash (1M context), Solar Pro 4 and Solar Mini 4 (500K). Beam 1.0, Glyph Cluster and Nemotron 3.5 Lightning (256K) are experimental and use none of your hours.",
      },
      {
        label: "Paid models",
        value: "GPT-6 Luna, Muse Spark 1.3 and GPT-6.1 Terra (1M), Muse Ember (375K), Claude Haiku 5.5 (100K).",
      },
      { label: "Context", value: "256K to 1M tokens on the free plan. 100K to 1M tokens on paid models." },
      {
        label: "Free hours",
        value:
          "Up to 30 hours a day in the US. 21 hours in Canada, UK, Australia and much of Europe. 12 hours in France, Spain, Italy and South Korea. 5 hours elsewhere and 4 hours on a VPN. Resets at midnight.",
      },
      {
        label: "Limits",
        value:
          "Buffy chat does not use coding hours. Code or Chat runs that Buffy starts do. Up to 25 reminders at once. Cloud commands stop after 5 minutes. Files up to 25 MB each, 9 per message.",
      },
      { label: "Paid plans", value: "Starter $8/mo: 50 hours a day. Plus $25/mo: 80 hours a day. Pro $60/mo: 130 hours a day. Daily hours are for full access." },
    ],
    portHint: "Open the Buffy share link, sign in, and start chatting. The same thread works on the web, the Freebuff desktop app and the mobile apps.",
    detect: detectFreebuff,
    methods: () => [
      {
        id: "share",
        kind: "gui",
        label: "Open Buffy (share link)",
        description: "Open Freebuff with this share link, sign in, then choose Buffy. No download is needed.",
        url: BUFFY_SHARE_URL,
        linkLabel: "Open Buffy share link",
        runnable: false,
        note: "Opens Freebuff with the project's referral link. The same Freebuff account works on the web, desktop and phone.",
      },
    ],
  },
  {
    id: "freecode",
    name: "FreeCode",
    summary: "A free coding agent for the web and desktop. It edits files, runs commands and builds apps for $0. No API key, subscription or credit card is needed.",
    pros: [
      "No API key, subscription or credit card. Sponsors pay for the models.",
      "Start in your browser with no install. Desktop app for Apple silicon Mac and Windows x64.",
      "Default models: Muse Ember 1.1 and DeepSeek 4.1 Flash. Gemini Helium is a limited-time promo model.",
      "In Desktop on a Mac, you can connect your own Claude Code, Codex or Antigravity plan.",
      "You keep ownership of your work. Sponsor cards are labeled and never written into your project files.",
    ],
    stats: [
      { label: "Models", value: "Muse Ember 1.1 (default), DeepSeek 4.1 Flash, and Gemini Helium (limited-time promo)." },
      { label: "Context", value: "About 1M tokens for each of the three models, per the model makers. FreeCode does not publish its own context caps." },
      {
        label: "Limits",
        value:
          "Guests get up to 3 prompts in one trial project. Signed-in users get a daily allowance that resets 24 hours after the first prompt. Muse Ember and DeepSeek share that allowance. Gemini Helium has a separate 7-day promo window. FreeCode does not publish the allowance size.",
      },
      { label: "Platforms", value: "Browser, desktop app (Apple silicon Mac and Windows x64), and terminal client." },
    ],
    portHint: "Open the FreeCode share link to start in your browser. To get the desktop app, use the download link on the share page.",
    detect: detectFreecode,
    methods: () => [
      {
        id: "share",
        kind: "gui",
        label: "Open FreeCode (share link)",
        description: "Open FreeCode with this share link. You can start in the web app with no install, or get the desktop app from the share page.",
        url: FREECODE_SHARE_URL,
        linkLabel: "Open FreeCode share link",
        runnable: false,
        note: "Opens FreeCode with the project's referral link. Sign in with the same account on the web and desktop.",
      },
    ],
  },
  {
    id: "capy",
    name: "Capy.ai",
    summary: "Agent swarms and coding agents for your engineering team. Run parallel threads on your own computer for free, or in the cloud on paid plans. Bring your own keys at zero markup.",
    pros: [
      "Free plan runs local threads and Captains on macOS, Windows and Linux. No credit card.",
      "4 unlimited free models, including DeepSeek V4.1 Flash 1214 with vision.",
      "Parallel threads, each in its own git worktree by default, plus Captains to orchestrate them.",
      "Use your own AI keys, gateways or ChatGPT, Copilot and SuperGrok plans at zero markup on every plan.",
      "100 review credits a month on the Free plan, and unlimited members at $0 per seat.",
    ],
    stats: [
      {
        label: "Free models",
        value:
          "DeepSeek V4.1 Flash 1214 and 1017, GLM-5.3-Flash, and Particle-1. All four are unlimited. Particle-1 is free everywhere. The other three are free on web and desktop in the US, Canada, UK and Australia only, with a small ad card.",
      },
      {
        label: "Context",
        value: "All four free models list 1.05M tokens. Paid models list 1M to 1.05M (Claude, GPT, Gemini), and Grok 4.7 lists 500K.",
      },
      {
        label: "Free limits",
        value: "Local computers only, with no cloud machines. 100 review credits a month: Low 1, Medium 5, High 10. Free models do not have zero data retention.",
      },
      {
        label: "Paid models",
        value: "Claude Opus 5.5 is the default paid model. Switch to Opus 5.6, Sonnet 5.6, GPT-6.x, Gemini 4 and more with Capy credits or your own keys and subscriptions.",
      },
      {
        label: "Paid plans",
        value: "Lite $20/mo ($16 annual, $1 first week): 30,000 machine minutes, 250 review credits and $20 of model usage. Pro $100/mo. Max $200/mo.",
      },
    ],
    portHint: "Open the download page, or open Capy on the web. Sign in with Google, GitHub or your email. Local threads on the Free plan need Git for Windows on Windows.",
    detect: detectCapy,
    methods: () => [
      {
        id: "download",
        kind: "gui",
        label: "Download Capy",
        description: "Download Capy for macOS, Windows or Linux. The Windows installer runs for your user account.",
        url: "https://capy.ai/download",
        linkLabel: "Open downloads",
        runnable: false,
      },
      {
        id: "site",
        kind: "gui",
        label: "Open Capy on the web",
        description: "Sign in to Capy in your browser. You can start a thread there without an install.",
        url: "https://capy.ai/",
        linkLabel: "Open Capy",
        runnable: false,
      },
    ],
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
    linkLabel: method.linkLabel ?? null,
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
      pros: tool.pros ?? [],
      stats: tool.stats ?? [],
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
