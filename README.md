# Hydra LLM Studio

Hydra LLM Studio (package name `hydrallmstudio`) is a local app to download local LLMs, browse online model libraries, manage your model library and disk space, chat with local or online models using your own API keys, detect model APIs already running on your computer, start a local llama-server, compact long chats, back up your data, and install local model tools.

Run it on your own computer with the Windows installer or standalone exe, from source with Bun, or in Docker. The browser UI is served on `127.0.0.1:18765` and only this computer can reach it (any program on this computer can open it).

> **Status: version 0.2.0, early release.** All features below are ready. For step-by-step instructions, read the **[Hydra LLM Studio Setup Guide](docs/SETUP.md)**.

## Features

- **Windows installer and standalone exe.** `bun run build:installer` builds `dist/HydraLLMStudio.exe` with Bun and wraps it in a per-user Inno Setup installer (Start Menu shortcut, optional Desktop shortcut, default start-at-sign-in task, no admin rights, uninstaller keeps your data folder). You can also build only the exe (`bun run build:exe`) or get a portable zip. The Windows exe is a GUI program (no terminal window) with the Hydra icon and version details. The UI files are embedded in the exe, so it runs as one file and opens in its own window (Microsoft Edge or Google Chrome in app mode).
- **Windows system tray and background start.** On Windows desktop mode, the app adds a tray icon. Closing the app window keeps Hydra LLM Studio running in the tray, and downloads continue. Use the tray menu to open the window again or quit fully; the **System** tab also has **Start when I sign in** and **Quit Hydra LLM Studio** controls. **Start when I sign in** adds or removes a Startup shortcut that starts the app with `--background` (server and tray, no window). The tray helper retries failed health checks and puts its icon back after an Explorer restart. If it stops while the app is still running, the app starts it again and logs why in the `[tray]` lines of `app.log` and in `tray.log` in the data folder.
- **Runs locally, or in Docker.** One process serves the browser UI and can see files in any folder on any drive. Docker is optional; the container sees only the folders you mount.
- **Local-only access by design.** No login and no accounts. The server binds to `127.0.0.1` by default. A request guard accepts only loopback `Host` names (`localhost`, `*.localhost`, `127.x.x.x`, `::1`), requires `Origin` to match `Host`, blocks cross-site browser requests, and requires `Content-Type: application/json` for requests with a body. Extra host names can be allowed for a trusted local reverse proxy with `HYDRA_ALLOWED_HOSTS`. See [SECURITY.md](SECURITY.md).
- **Downloader with bandwidth limits.** Parallel downloads (1–10), a total MB/s limit, a per-download limit, priority downloads with their own rate, resumable `.part` files, HTTP Range support, SHA-256 checks, retries, pause/resume/cancel/retry, and a queue that survives restarts. Hugging Face and ModelScope downloads go to `<provider folder>/<org>/<name>/...` with a `hydra-model.json` sidecar.
- **Smarter model browser.** **Models** shows card grids with **Hugging Face**, **ModelScope** and the **Ollama library** as sources. Each card shows what the model supports (tools, vision, reasoning, code, embeddings, audio), parameters, estimated size, quant labels and licence, and its title or **Open page ↗** opens the page that serves the model. Cards have feature chips, **Fits this PC** (on by default, uses the same memory and disk rules as suggestions), **Uncensored only**, **GGUF only**, source tabs and sorting. **Download** runs from the card with a progress bar, speed and pause/resume/cancel controls on that card; gated and private HF or ModelScope models still take a token on the card. Ollama library cards show inline sizes.
- **Library with tabs, cards, detection and delete.** **Library** has tabs for **Local models**, **Ollama**, **Hugging Face**, **llama.cpp**, **ModelScope** and **Ollama library**. Lists are card grids, not wide rows. Local models shows every GGUF file in your provider folders and every model in Ollama: file size, quant, source, verification badge, "in use by llama-server" badge, total model space, per-folder cards with file count and disk free space. **Detect default locations** finds models in the default provider folders (Ollama store, Hugging Face and ModelScope caches, LM Studio and Jan folders) and offers **Use this folder** for GGUF folders. The Ollama library opens tags inside the selected card (no jump to the top) as small cards with size, context and Pull, and pull progress shows on the card. Delete a model to free its space. Deletes only work on files found by the server-side scan, and a GGUF file loaded by the managed llama-server cannot be deleted until you stop it.
- **Free space on all disks.** **System → Disks and volumes** lists every drive or mounted volume the app can see (Windows drive letters, or `df` volumes on macOS/Linux with pseudo file systems skipped). Each row shows used space, used percent, free space, total space, and marks the volume that holds your data folder. In Docker only mounted volumes are visible; the data folder disk is always included.
- **Chat tab, local and online.** Talks to Ollama (`/api/chat`), any OpenAI-compatible local server (llama.cpp `llama-server`, LM Studio, Jan, vLLM) and online APIs with your own key: **OpenRouter**, **FreeLLMAPI**, **Claude (Anthropic)** and **OpenAI (Codex / GPT)**. Keep separate chats; each chat is saved and remembers its provider, model, history, settings and optional workspace. Replies stream token by token (OpenAI-compatible SSE and native Anthropic Messages streaming, with tool calls); **Stop** keeps the partial reply; one reply or compaction at a time per chat.
- **Online tab with smart detection.** **Detect** finds local APIs that answer right now (Ollama, llama.cpp, LM Studio, Jan, vLLM, FreeLLMAPI) with a model count and one-click **Use in Chat**. Provider cards take an API key and show a masked saved key, model browser (search, **Free only**, feature filter, context sort), and a **Use in Chat** button on every model. The **Tools** section installs or updates **Claude Code**, **Codex CLI** and **FreeLLMAPI** through the fixed install catalog; keys stay on this computer and are never shown in full.
- **Per-chat model settings.** Each chat has its own system prompt, temperature, top P, top K, max tokens, context size, seed and max tool steps. A new chat uses defaults; you can change settings before the first message. **Context size** and **Max tool steps** are sliders that show estimates before you save: current chat tokens and percent full for the chosen context, and the tool rounds with a rough token estimate.
- **Optional scoped workspace per chat.** Give a chat a folder. The model can then use three server-side tools: `workspace_list`, `workspace_read` (text up to 64 KB) and `workspace_write` (up to 128 KB, creates folders). Paths must be relative, absolute paths and `..` are refused, symlinks that leave the folder are refused, and stops at the chat's **Max tool steps**. Without a workspace, no tools are sent.
- **Start llama-server button.** Pick a GGUF model from your library, port and context size, then press **Start llama-server**. Hydra LLM Studio finds `llama-server` or the newer `llama` command (`HYDRA_LLAMA_SERVER_BIN`, a saved path, `PATH`, or common install folders), runs it with a fixed argument list (`llama-server -m <model> --host 127.0.0.1 --port <port> -c <context>`, or `llama serve ...`), waits until `/v1/models` answers, and points the chat's server URL at it. One managed server at a time; it stops when the app closes.
- **Compact long chats.** **Compact** asks the chat's model to summarize older messages and replaces them with one **Chat summary** message, keeping the last 2 messages. The next messages send the summary instead of the old history.
- **Backups.** The **Backup** tab saves chats and settings to JSON files in `<data folder>/backups/` (newest 20 kept). Download a backup, restore it (a safety backup of current data is made first), or delete it. Model files are not copied and saved tokens, passwords and API keys are stripped on purpose; enter them again after a restore.
- **Model suggestions.** **Models** starts with suggested models scored against usable memory (GPU VRAM when a usable GPU is present, else RAM) and free disk, labelled Great, Fits, Tight or Too large. The browser uses the same memory and disk values for **Fits this PC**.
- **Downloads list, settings and per-card progress.** The **Downloads** tab lists ongoing downloads with live progress per model and per file: overall and per-file progress bars, saved and total size, percent, speed, time left, and pause/resume/retry/cancel actions. Running Ollama pulls show under **Ollama pulls**. Rows update in place, so the list keeps your scroll position and button focus while progress updates live. Below the list are download settings: bandwidth limits, priority rate and parallel downloads. It has no model download box or installed model list. Download and pull buttons live on model cards in Models, Library and Online, and each running job also shows its own progress bar, speed and pause/resume/cancel actions right on its card. Compose includes an optional Ollama service (`--profile ollama`) that stores models in `/data/ollama` and sends its pulls through the local tunnel, so the total bandwidth limit also applies. By default, downloads that were running when the app closed or crashed resume on the next launch; **Downloads → Resume interrupted downloads on launch** controls this, and downloads you paused by hand stay paused.
- **Harness visibility.** For every GGUF file, the **Folders** tab shows which harnesses can use it (llama.cpp, Ollama, LM Studio, Jan, GPT4All, text-generation-webui, Transformers / vLLM), the reason, and copy-paste host commands for Windows, macOS and Linux. The check is read-only.
- **Easy tool installs.** The **Install** tab lists Ollama, llama.cpp, LM Studio, Jan, **FreeLLMAPI**, **Claude Code**, **Codex CLI**, **Buffy**, **FreeCode** and **Capy.ai** with download links, copyable commands and winget where available (`Ollama.Ollama`, `ggml.llamacpp`, `ElementLabs.LMStudio`, `Jan.Jan`). Buffy and FreeCode show only their referral share links, and Capy.ai shows its official download and web links. These three cards have no command line options and list pros and key stats such as models, context and limits. **Run install** runs fixed install commands (never client-supplied text) with live output; installs are refused inside Docker.
- **Respectful model lookups.** Shared rate limits per provider (Hugging Face 30/min, ModelScope 20/min by default) with short queues, caching, and HTTP 429 with a wait time when no slot is free within 15 seconds. File downloads are not affected.
- **Docker-friendly.** Compose publishes the UI on `127.0.0.1` only. The container runs with a read-only root file system, `no-new-privileges`, dropped capabilities, an unprivileged user, and a host-path map (`HYDRA_MOUNTS`) so the UI shows real paths.

## Quick start: Windows installer or portable exe

Requirements to build: Bun 1.4 or newer, and Inno Setup 6 for the installer (`winget install JRSoftware.InnoSetup`).

```powershell
bun install
bun run build:installer
```

This creates `dist\installer\HydraLLMStudio-Setup-0.2.0.exe`. Run it to install for your user (no admin rights, Start Menu shortcut, optional Desktop shortcut, start-in-system-tray task checked by default) and launch Hydra LLM Studio.

- Installer script: `installer/windows/HydraLLMStudio.iss`. Run `bun run build:installer` or `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-installer.ps1`. It builds the single-file Windows exe with `--windows-hide-console` and metadata from `assets/hydra.ico`, copies the docs, and compiles the installer. Without Inno Setup it writes `dist\installer\HydraLLMStudio-0.2.0-win-x64-portable.zip` instead and prints how to get Inno Setup.
- Exe only: `bun run build:exe` writes `dist/HydraLLMStudio.exe` (or `dist/HydraLLMStudio` on macOS/Linux) with the UI embedded. The exe runs on its own; no `ui` folder is needed. On Windows it opens no terminal window. It opens in its own app window, or in your default browser when Edge and Chrome are not found.
- After install, the app opens in its own window and listens on <http://127.0.0.1:18765>. On Windows, no terminal window opens; server messages and errors go to `app.log` in the data folder (`%LOCALAPPDATA%\HydraLLMStudio\app.log`). If the app cannot start (for example, the port is in use), a Windows error message box shows the problem and the log path. Start Hydra LLM Studio again while it is running to reopen its app window; it does not start a second copy. When the app already runs, a second start with `--background` or `HYDRA_NO_WINDOW=1` exits without opening a window. The app keeps your data outside the install folder, in a per-user folder: `%LOCALAPPDATA%\HydraLLMStudio` on Windows (`~/Library/Application Support/HydraLLMStudio` on macOS, `~/.local/share/hydrallmstudio` on Linux). Set `HYDRA_DATA_DIR` to an absolute path if you want your data elsewhere. On Windows, closing the app window keeps the app in the system tray and downloads continue; open the window again or quit fully from the tray menu or **System → Quit Hydra LLM Studio**. Use **System → Start when I sign in** to manage the Startup shortcut. If the tray helper stops, the app starts it again and logs why in `tray.log`. Interrupted downloads resume on the next launch by default.

The installer and exe are not code-signed yet. Windows SmartScreen may ask you to confirm.

## Quick start: run from source

Requirements: Bun 1.4 or newer.

```bash
bun install
bun run start
```

The app opens in its own window and listens on <http://127.0.0.1:18765>. Set `HYDRA_NO_WINDOW=1` to skip the window and open the address in a browser yourself. If Hydra LLM Studio is already running on the port, start it again to open (or reopen) its app window at the running address and exit; it does not start a second copy. If you start the second copy with `HYDRA_NO_WINDOW=1` or in Docker, it only prints the running URL and exits. If another program holds port 18765, start with `PORT=18766 bun run start`. On Windows, the app adds a system tray icon: closing the app window keeps it running in the tray and downloads continue; open the window again or quit fully from the tray menu. Press Ctrl+C to stop. On other systems, closing the app window stops the app. Server messages and errors print in the console for a source run; the packaged Windows exe writes them to `app.log` instead.

The app runs on your machine and serves the browser UI itself. It can see files anywhere: the folder picker can open any drive or folder. Downloads, harness checks and host commands use real paths. It reads your real RAM, CPU, GPU and disks. Ollama is found at `http://127.0.0.1:11434` unless you set `HYDRA_OLLAMA_URL`. Chat looks for an OpenAI-compatible server at `http://127.0.0.1:8081` unless you change it under **Chat → Server** or set `HYDRA_LLAMACPP_URL`. Online APIs use the official endpoints unless a test or local mirror sets `HYDRA_OPENROUTER_URL`, `HYDRA_FREELLMAPI_URL`, `HYDRA_ANTHROPIC_URL` or `HYDRA_OPENAI_URL`.

## Quick start: Docker (optional)

Docker is optional. A container sees only the folders you mount. Use the exe or source method if you want the app to see all drives.

Requirements: Docker with Compose v2 or newer.

```bash
cp .env.example .env
docker compose up -d --build
```

To include the bundled Ollama server (pulls obey the total bandwidth limit):

```bash
docker compose --profile ollama up -d --build
```

Open <http://127.0.0.1:18765>. Stop it with `docker compose down`. Files and settings stay in `./hydrallmstudio-data` (or the folder you set as `HYDRA_DATA_DIR`).

Tabs in the UI:

- **Chat** tab: pick a local or online model and chat. Each chat keeps its model, settings, workspace and history. This is the default tab.
- **Models** tab: suggested models for your machine and a card browser for Hugging Face, ModelScope and the Ollama library with features, fit filter, sorting and quick Download.
- **Online** tab: detected local APIs, online providers with API keys (OpenRouter, FreeLLMAPI, Claude, OpenAI), model filters and install/update buttons for Claude Code, Codex CLI and FreeLLMAPI.
- **Library** tab: tabs for Local models, Ollama, Hugging Face, llama.cpp, ModelScope and Ollama library, card grids, **Detect default locations**, space stats and delete.
- **Downloads** tab: ongoing downloads with live progress (updated in place, so scroll position stays) and pause/resume/retry/cancel controls, then download settings: bandwidth limits, priority rate, parallel downloads and **Resume interrupted downloads on launch**. Progress also shows on each downloading card.
- **Folders** tab: set one **Default models folder** for all provider defaults, change the folder for one provider, and see which harnesses can use each downloaded model.
- **Install** tab: install Ollama, llama.cpp, LM Studio, Jan, FreeLLMAPI, Claude Code, Codex CLI, Buffy, FreeCode or Capy.ai. In Docker, copy the commands and run them on your computer.
- **System** tab: CPU, RAM, GPU, every disk or volume with free space details, manual hardware values, and (in the Windows app) **Start when I sign in** and **Quit Hydra LLM Studio**.
- **Backup** tab: back up, download, restore and delete backups of chats and settings.

### How folders work in Docker

The host folder `${HYDRA_DATA_DIR:-./hydrallmstudio-data}` is mounted at `/data` inside the container. It holds:

```text
hydrallmstudio-data/
  config.json          settings: provider folders, limits, tokens, chat server URL, llama-server path
  chats.json           chats with messages, per-chat settings, workspace paths and compaction summaries
  app.log              server log mirror (timestamped, capped at 256 KB)
  tray.log             tray helper log (Windows only, capped at 64 KB)
  backups/             backup JSON files (newest 20, no tokens)
  huggingface/         default folder for Hugging Face downloads
  ollama/              default folder for Ollama models (/data/ollama in Compose)
  llamacpp/            default folder for llama.cpp files
  modelscope/          default folder for ModelScope downloads
```

Where the OS supports it, the data folder is created with mode `0700` and `config.json`, `chats.json` and backups with mode `0600`.

Because a container has its own file system, the UI shows two paths for every folder:

| Shown in the UI | Meaning |
|---|---|
| Folder in app | The path inside the container, for example `/data/huggingface` |
| On your host | The real path on your machine, for example `C:\Users\you\hydrallmstudio-data\huggingface` |

The host path comes from `HYDRA_MOUNTS`. Pairs are `containerPath=hostPath`, separated by `;`:

```bash
# Linux / macOS
HYDRA_MOUNTS=/data=/home/you/hydrallmstudio-data

# Windows
HYDRA_MOUNTS=/data=C:\Users\you\hydrallmstudio-data

# Several mounts (for example your existing Ollama models too)
HYDRA_MOUNTS=/data=/home/you/hydrallmstudio-data;/ollama=/home/you/.ollama/models
```

To use extra mounts, add them to the `volumes:` list in `compose.yaml` and to `HYDRA_MOUNTS` in `.env`. Files saved in a folder that is **not** inside a mount are marked *temporary* and are lost when the container is rebuilt or removed.

## Downloading and managing models

1. Open **Models**. The top of the page suggests models that fit this machine, and the browser below shows cards with **Hugging Face**, **ModelScope** and **Ollama library** sources. **Fits this PC** is on by default, so you mostly see models that suit your GPU memory or RAM and free disk. Click a model title or **Open page ↗** to open the page that serves it.
2. Filter cards with feature chips, **Uncensored only** (finds uncensored and abliterated models by name, tags and description), **GGUF only**, source tabs or the search box. Change the sort order if you like. Press **Download** on a card, or open **View files** to pick exact files (the main GGUF or `Q4_K_M` is preselected when present) and **Download selected**. **Priority download** starts it first and faster.
3. Progress, speed and **Pause**, **Resume**, **Cancel** and **Retry** show right on that model card, so you can keep browsing while it runs.
4. Set limits in **Downloads → Bandwidth and parallelism**: Total MB/s, Per download MB/s, Priority MB/s (defaults to 2× per-download until you change it) and Parallel downloads (1–10). Limit changes apply to running downloads.

Gated Hugging Face models need a token: accept the model licence on huggingface.co, then save a token under the search box in **Models**. Private or restricted ModelScope models use a ModelScope access token saved in the same place after switching the provider. Tokens are kept in `config.json`; API responses never return them in clear text and backups leave them out.

### Ollama

Open **Library → Ollama library**, pick a model card and press **View tags**. The tags open inside that card as small cards with size, context window, digest and a **Pull** button; the card does not move and the page does not jump. You can also pull from an Ollama library card in **Models**, or pull a model that is already listed in **Library → Ollama**. Pull progress, speed and errors show on the card or in the Ollama tab. There is no separate pull form on **Downloads**; running pulls only show there with their progress. Pull progress and errors also show on the card or in the Ollama tab.

With `docker compose --profile ollama up -d --build`, the app talks to the bundled service at `http://ollama:11434`; it stores models in `/data/ollama` and sends pulls through the app's tunnel, so the total MB/s limit applies. To use an Ollama on your host instead, set `HYDRA_OLLAMA_URL=http://host.docker.internal:11434` in `.env` and start that Ollama with `OLLAMA_HOST=0.0.0.0:11434`; host Ollama pulls do not pass through the tunnel.

### Online models and CLI tools

The **Online** tab shows what is already running on this machine (Ollama, llama.cpp, LM Studio, Jan, vLLM and FreeLLMAPI) with a model count, **Detect again** and **Use in Chat**. Save your own API keys for **OpenRouter** (with a free-models filter and a key check against `/key`), **FreeLLMAPI** (local router with editable address), **Claude (Anthropic)** and **OpenAI (Codex / GPT)**. Each provider card has a model browser with search, free-only toggle, feature filter, sort and **Use in Chat**, plus a button to remove the saved key. Keys are stored in `config.json` and only shown masked. The **Tools** section has **Install** and **Update** buttons for **Claude Code**, **Codex CLI** and **FreeLLMAPI** (Store app through winget on Windows) with fixed commands and live output; **More options** opens the **Install** tab for every method. Chat picks up the model you chose from Online.

### Library, space and deletes

Open **Library**. It has tabs for **Local models**, **Ollama**, **Hugging Face**, **llama.cpp**, **ModelScope** and **Ollama library**, with counts and card grids. **Local models** shows total model space, one card per provider folder (bytes, file count, folder path, disk free/total), and GGUF files as cards with size, quant, source repo and verification badges. **Detect default locations** scans the standard provider folders (Ollama store, Hugging Face and ModelScope caches, LM Studio and Jan folders) read-only and lists what it found with **Use this folder** for GGUF folders. Press **Delete** on a model card to free its space; confirm the dialog. GGUF files are deleted from disk and cannot be undeleted. A file loaded by the managed llama-server shows **in use by llama-server** and is refused until you stop llama-server. The Ollama library tab browses ollama.com public pages (popular/newest, capability filter, installed-only filter) and starts pulls through your Ollama server. Results are cached for 5 minutes.

### Free space on all disks

Open **System → Disks and volumes**. The app lists every disk or volume it can see with a used percent bar, used/free/total GB and the path. The volume that holds your data folder has a **holds data folder** badge. On Windows it checks each drive letter; on macOS and Linux it reads `df` and skips pseudo file systems and system mounts; in Docker only mounted volumes are visible and the data folder disk is always included. The Library folder cards also show free space for each model folder's disk.

### Harness visibility

Open **Folders** and scroll to **Harnesses & model visibility**. Each downloaded GGUF file shows one row per harness:

- **Ready** (visible): the file is where that harness looks, or the harness loads any path (llama.cpp).
- **Setup needed** (action): the file is on your host, but the harness needs one step. Press **Show commands**, pick Windows, macOS or Linux, and copy the commands into a terminal on your host. Examples: `llama-cli -m <file>`, `ollama create` with a Modelfile, or a folder link for LM Studio, Jan, GPT4All or text-generation-webui.
- **Unavailable**: the file is not on the host (temporary in Docker), or the harness cannot use that kind of file (for example a vision projector, `mmproj`).

The check is read-only. It does not read or change the settings of other apps.

## Chatting with local or online models

Open the **Chat** tab (the default tab).

1. Pick a model in the **Model** row. Models are grouped by backend: **Ollama**, **llama.cpp server** (also LM Studio, Jan and vLLM), **OpenRouter**, **FreeLLMAPI**, **Claude (Anthropic)** and **OpenAI (Codex / GPT)**. Embedding-only Ollama models are left out. Press **Refresh models** after you pull or load a new model. For online models, open **Online**, save a key and press **Use in Chat** on a model card.
2. Type a message and press **Enter** (or **Send**). **Shift+Enter** adds a new line. The reply streams into the chat. Press **Stop** to cancel; the text that arrived so far stays.
3. Press **New chat** to start another conversation. Each chat keeps its history, settings, workspace and last model. Changing the model picker in a chat saves it for that chat right away. A new chat starts with your most recent model; before that, the app picks a model already loaded in llama.cpp or the smallest Ollama chat model.

Chats are saved in `chats.json`. Rename a chat in its header, delete it from the header or sidebar, or press **Compact** to replace older messages with a model-written summary (needs at least 3 non-error messages; keeps the last 2).

Backends:

- **Ollama** is found automatically (`http://127.0.0.1:11434`, or `HYDRA_OLLAMA_URL`). Pull models in **Library** or **Models**.
- **Online APIs** (OpenRouter, FreeLLMAPI, Claude, OpenAI) use the API key saved in **Online**. Your key goes only to that provider's endpoint. FreeLLMAPI runs on this computer (default `http://127.0.0.1:3001`).
- **llama.cpp**: `llama-server` speaks the OpenAI-compatible API. Use the **Start llama-server** button (below), or start it yourself with `llama-server -m <model.gguf> --port 8081`. The default server URL is `http://127.0.0.1:8081`.
- **LM Studio**: open the Developer tab, load a model, start the server, then set `http://127.0.0.1:1234/v1` under **Chat → Server**.
- **Jan**: turn on the Local API Server and set `http://127.0.0.1:1337/v1` under **Chat → Server**.

Set the server URL and the optional **llama-server binary path** under **Server** in Chat. `HYDRA_LLAMACPP_URL` takes priority over the saved URL. If a backend is down, a hint above the messages says so, and the chat still remembers its model for when it comes back.

### Per-chat settings and estimates

Open **Chat settings** in the chat header. Each chat stores its own values:

| Setting | Range | Default |
|---|---|---|
| System prompt | text, up to 8,000 characters | empty |
| Temperature | 0–2 | 0.70 |
| Top P | 0–1 | 0.90 |
| Top K (Ollama only) | 0–200 | 40 |
| Max tokens per reply | 0–131072 (0 = server default) | 0 |
| Seed | 0–2147483647, or empty for random | empty |
| Context size | 512–131072 tokens | 8192 |
| Max tool steps | 1–20 | 6 |

Ollama requests receive `options.temperature`, `top_p`, `top_k`, `num_predict` (when max tokens > 0), `num_ctx` (context size) and `seed` (when set). OpenAI-compatible requests receive `temperature`, `top_p`, `max_tokens` (when max tokens > 0) and `seed` (when set). Context size is not an OpenAI field; for llama.cpp, LM Studio and Jan the server sets its own context, except a managed llama-server started from the app, which receives `-c <context>`. The app uses context size for every backend to trim old history (last 40 messages max, errors left out) to fit.

The **Context size** and **Max tool steps** sliders show estimates before you save:

- Context: about `current chat tokens` (`ceil(characters / 4)` per non-error message, plus the system prompt you typed or saved and the workspace note when a workspace is set) and the percent full at the chosen context. It updates as you type and drag the slider, before you save. It shows the saved value when a slider is edited but not saved, turns yellow at 90% or when the chat is larger than the chosen context, and warns that older messages will be left out (suggest **Compact**).
- Steps: the number of workspace tool rounds per reply and a note that one file read can add up to 64 KB (about 16,000 tokens) to the prompt, so large tool results can fill the context; plus the active workspace name or a note that no workspace is set.

**Save settings** stores the values for this chat. **Reset to defaults** fills in the defaults and marks them unsaved; press **Save settings** to apply. A new chat uses defaults, and you can set settings before the first message.

### Optional workspace per chat

Open **Workspace** in the chat header and choose an existing folder with the folder picker (**Use this folder**). The chat header shows a workspace badge; **Clear** removes it. A new chat carries its chosen workspace into the chat when the first message is sent. The folder must exist and be a folder.

When a workspace is set, the server adds a system note with the folder path and offers three tools to the model:

| Tool | Limits |
|---|---|
| `workspace_list` | Relative folder path; folders first, up to 200 entries, symlinks skipped |
| `workspace_read` | UTF-8 text file up to 64 KB; binary files refused |
| `workspace_write` | Text content up to 128 KB; creates parent folders; replaces the whole file |

Paths are relative to the workspace. Absolute paths, `..`, and symlinks that resolve outside the folder are refused, and writing through a symlink is refused. The server executes tools, streams a note to the UI, shows `Workspace tools: ...` under the reply, and stops after the chat's **Max tool steps** with a notice. Tool definitions are only sent when a workspace is set; without a workspace, no tools are offered. A model that does not call tools simply ignores them. Workspace writes cannot be undone by the app: use a folder made for the task, check changed files, and keep backups.

### Start llama-server

Press **Start llama-server** in the model row to open the **Managed llama-server** panel:

1. Pick a GGUF model from your local library (vision projector files are left out).
2. Pick the **Port** (1024–65535; prefilled from the saved local URL or 8081) and **Context size** (512–1048576; prefilled from the chat's context setting).
3. Press **Start llama-server**. The status badge shows **Starting…**, then **Running** or **Failed**. The panel shows the binary path, the last 4,000 characters of output (color codes removed), and errors.
4. When running, the saved chat URL becomes `http://127.0.0.1:<port>`, the model list refreshes, and you can pick the model in the **Model** row. Press **Stop llama-server** to stop it. Closing Hydra LLM Studio stops a managed server; a server you started yourself is not stopped.

Hydra LLM Studio runs a fixed argument list without a shell: `llama-server -m <model path> --host 127.0.0.1 --port <port> -c <context>`, or with the newer `llama` command `llama serve -m <model path> --host 127.0.0.1 --port <port> -c <context>`. It polls `http://127.0.0.1:<port>/v1/models` for up to 30 seconds. One managed server runs at a time. The binary is found in this order: `HYDRA_LLAMA_SERVER_BIN`, the saved **llama-server binary path** under Server, `llama-server` then `llama` on `PATH`, then known install folders (`%LOCALAPPDATA%\Microsoft\WinGet\Links`, `~/.local/bin`, `~/.llama-app` on Windows; `~/.local/bin`, `~/.llama-app`, `/usr/local/bin`, `/opt/homebrew/bin`, `/usr/bin` on macOS/Linux). In Docker the image has no llama-server, so run it on your computer or set a reachable URL.

## Installing tools

Open the **Install** tab. Each card shows whether the tool is installed and where it was found, then lists methods that work on this computer:

- **GUI / download** opens the official download page.
- **Command line** shows the install command with a **Copy** button. On Windows the PowerShell methods also have **Run install**.
- **winget** (Windows only) installs with package IDs `Ollama.Ollama`, `ggml.llamacpp`, `ElementLabs.LMStudio`, `Jan.Jan`.

**Run install** asks for confirmation, starts the fixed command, shows its output under the card, and keeps the output when the job ends. Hydra LLM Studio allows one running install per tool. The browser never sends command text.

- Ollama: on Windows, winget and the PowerShell script install for your user; winget may show a UAC prompt. On macOS and Linux the shell script can ask for your password, so it is copy-only.
- llama.cpp: on Windows use winget (Vulkan build for NVIDIA, AMD and Intel GPUs) or the llama.app PowerShell installer. On macOS and Linux the llama.app script installs to `~/.local/bin` without admin rights; Homebrew is copy-only.
- LM Studio and Jan: install the desktop app, then turn on its local server and set the URL under **Chat → Server**.
- Buffy (Freebuff) and FreeCode: only the referral share link is shown. These are referral links: the author may receive a benefit if you sign up through them. The cards list pros and key stats such as models, context and daily limits. There is no CLI install option on these cards.
- Capy.ai: open the download page or the web app. The card lists pros and key stats such as free models, context and limits. There is no CLI install option on this card.
- In Docker the tab is copy-only.

## Backups

Open the **Backup** tab. Backups save your chats and settings to `<data folder>/backups/backup-YYYYMMDD-HHMMSS-mmm-<random>.json`. Up to 20 recent backups are kept; older ones are removed.

- **Back up now** writes a manual backup.
- **Download** saves the JSON file through your browser.
- **Restore** replaces your current chats and settings with the backup after confirmation. First it makes a safety backup of your current data (`before-restore`), then the page reloads. The file is checked (name, JSON, format `hydrallmstudio-backup`, version, chats and settings present) before anything changes.
- **Delete** removes a backup file after confirmation. **Refresh** reloads the list.

Backups do **not** copy model files or workspace folder contents, and they strip saved tokens, passwords and API keys on purpose. Enter them again after a restore. Backups are plain JSON and contain your chats; keep them private.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `18765` | Port the app listens on (desktop/exe/source) |
| `HOST` | `127.0.0.1` | Listen address. The server warns when this is not loopback. Keep the default for local use |
| `HYDRA_PORT` | `18765` | Docker Compose only: host port published on `127.0.0.1`, mapped to container port 18765 |
| `HYDRA_DATA_DIR` | `./hydrallmstudio-data` from source; `%LOCALAPPDATA%\HydraLLMStudio` for the packaged exe; `/data` in Compose | Data folder: `config.json`, `chats.json`, `backups/`, `app.log`, default provider folders. Compose mounts `${HYDRA_DATA_DIR:-./hydrallmstudio-data}` at `/data` |
| `HYDRA_UI_DIR` | empty | Optional folder with custom UI files. Empty uses the UI inside the exe (or `ui/` from source) |
| `HYDRA_NO_WINDOW` | empty | Set to `1` to not open the app window; open the URL in a browser yourself. A second start with this set only prints the running URL and exits |
| `HYDRA_ALLOWED_HOSTS` | empty | Extra host names the request guard accepts (comma or space separated, no scheme or port). For a trusted local reverse proxy or VPN only |
| `HYDRA_LLAMACPP_URL` | `http://127.0.0.1:8081` (`http://host.docker.internal:8081` in Docker) | OpenAI-compatible chat server (llama.cpp, LM Studio, Jan). Overrides the URL saved under Chat → Server |
| `HYDRA_LLAMA_SERVER_BIN` | empty | Full path to a `llama-server` or `llama` binary for the **Start llama-server** button. Overrides the saved path, `PATH` and known folders |
| `HYDRA_OLLAMA_URL` | `http://127.0.0.1:11434` (Compose: `http://ollama:11434`) | Ollama address. Use `http://host.docker.internal:11434` for a host Ollama from Docker |
| `HYDRA_OLLAMA_LIBRARY_URL` | `https://ollama.com` | Base address for the online Ollama library pages. Change only for tests or a local mirror |
| `HYDRA_OPENROUTER_URL` | `https://openrouter.ai/api/v1` | Test/dev override for the OpenRouter API base URL |
| `HYDRA_FREELLMAPI_URL` | `http://127.0.0.1:3001` | Test/dev override for the FreeLLMAPI address (otherwise editable in Online) |
| `HYDRA_ANTHROPIC_URL` | `https://api.anthropic.com/v1` | Test/dev override for the Anthropic API base URL |
| `HYDRA_OPENAI_URL` | `https://api.openai.com/v1` | Test/dev override for the OpenAI API base URL |
| `HYDRA_MOUNTS` | Compose sets `/data=<HYDRA_DATA_DIR>` | Container path → real host path map for display and host commands (`;` separated) |
| `HYDRA_HOST_OS` | empty | Optional host OS name shown in System, for example `Windows 11` |
| `HYDRA_HF_LOOKUPS_PER_MIN` | `30` | Max Hugging Face lookups per minute (burst 10). Extra lookups wait, then get HTTP 429 |
| `HYDRA_MODELSCOPE_LOOKUPS_PER_MIN` | `20` | Max ModelScope lookups per minute (burst 8) |
| `HYDRA_TUNNEL_PORT` | empty (Compose sets `8888`) | Local tunnel port for Ollama pulls, so the total limit applies. Not published to the host |
| `HYDRA_TUNNEL_HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | Bind address of that tunnel |
| `HYDRA_IN_DOCKER` | `1` in the Docker image | Container mode flag. Do not set by hand |
| `HYDRA_HF_BASE_URL` | `https://huggingface.co` | Test/dev override only |
| `HYDRA_MODELSCOPE_BASE_URL` | `https://modelscope.cn` | Test/dev override only |

Compose passes `HYDRA_HF_LOOKUPS_PER_MIN`, `HYDRA_MODELSCOPE_LOOKUPS_PER_MIN` and `HYDRA_LLAMACPP_URL` from `.env` (defaults 30, 20 and empty). See [.env.example](.env.example).

The default models folder (`defaultModelsDir`), provider folders, bandwidth limits, priority rate, parallel download count, the resume-on-launch setting (`resumeOnLaunch`, default `true`), saved tokens and online API keys (OpenRouter, FreeLLMAPI, Anthropic, OpenAI), the FreeLLMAPI address, the saved chat server URL, the saved llama-server path and manual hardware details are saved in `config.json`. Start at sign-in is stored as a Windows Startup shortcut, not in `config.json`. Chats (with per-chat settings, workspace paths, summaries and tool notes) are saved in `chats.json`. Environment variables are set in the shell that starts the app, or in `.env` for Compose. On Windows, the Start Menu shortcut does not set custom variables; start the exe from a terminal with variables set if you need them.

> **Windows tip:** in `.env`, use forward slashes (`C:/Users/you/hydrallmstudio-data`) or double backslashes. An absolute `HYDRA_DATA_DIR` makes host paths usable in a terminal.
>
> **Git Bash note:** put `HYDRA_MOUNTS` in `.env`, not inline on the command line. Git Bash rewrites values that start with `/` (like `/data=C:/...`) into Windows paths.

## System awareness

When you run the app directly on your computer, it reads the real CPU, memory, GPU and all disks. In Docker, a container sees only part of the machine. Hydra LLM Studio handles this in two ways:

1. **Measured values.** CPU count and memory respect container limits (cgroups). Disk cards use the mounted data volume and any other visible volumes. An NVIDIA GPU is detected only when the container is given one (`nvidia-smi`), for example with Docker Desktop's GPU support or the NVIDIA Container Toolkit.
2. **Manual details.** In the **System** tab, turn on **Use manual details** and enter GPU name, VRAM, GPU backend (CUDA, ROCm, Metal, Vulkan, CPU), host RAM and host OS. Manual values replace the measured ones, are marked *manual* in the UI, and drive model suggestions. They do not change disk measurements.

## Development

Requirements: Bun 1.4 or newer.

```bash
bun install
bun run dev         # http://127.0.0.1:18765, data in ./hydrallmstudio-data
bun test            # unit and API tests (no internet needed)
bun run typecheck   # strict TypeScript check
bun run build:exe   # single-file executable in dist/ (UI embedded)
bun run build:installer   # exe + Windows installer (Inno Setup 6; portable zip fallback)
```

GitHub Actions runs typecheck, tests and the Docker build on Linux (`docker.yml`), runs typecheck, tests, the exe build and the installer build on Windows (`windows.yml`), and attaches the exe and installer to a GitHub release when a `v*` tag is pushed (`release.yml`). Builds are still unsigned.

Run the app in Docker during development:

```bash
HYDRA_PORT=18080 HYDRA_DATA_DIR=./hydrallmstudio-data-test docker compose -p hydra-dev up -d --build
docker compose -p hydra-dev down
```

## API overview

All API routes are JSON under `/api`. Errors look like `{ "error": "message" }`. Requests with a body must send `Content-Type: application/json` (HTTP 415 otherwise). Non-loopback `Host` names, mismatched `Origin` and cross-site requests get HTTP 403. A lookup rate limit answer is HTTP 429 with a `Retry-After` header and `{ "error": "...", "retryAfterSeconds": 30 }`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Health check (`{ ok, name: "hydrallmstudio", version, uptime }`) |
| GET | `/api/config` | Full settings |
| PATCH | `/api/config` | Update `limits`, `maxParallel`, `resumeOnLaunch`, `systemOverrides` |
| GET | `/api/system` | CPU, RAM, GPU, data disk, all `disks` volumes, runtime, overrides |
| GET | `/api/folders` | Current folders, defaults, host paths, mounts |
| PUT | `/api/folders/default` | Set the default models folder (`{ "path": "/abs/path" }`); default provider folders move with it |
| POST | `/api/folders/default/reset` | Reset the default models folder to the data folder |
| PUT | `/api/folders/:provider` | Set a provider folder (`{ "path": "/abs/path" }`) |
| POST | `/api/folders/:provider/reset` | Reset a provider folder to its default under the default models folder |
| GET | `/api/fs/list?path=` | List subfolders for the folder picker |
| GET | `/api/huggingface/search?q=&gguf=1&limit=20&sort=downloads&cursor=` | Browse (empty `q`) or search Hugging Face models |
| GET | `/api/huggingface/model?repo=org/name` | Files, sizes, SHA-256, licence, target folder |
| POST | `/api/huggingface/downloads` | Queue files: `{ repo, revision?, files: [], priority? }` |
| GET / PUT / DELETE | `/api/providers/huggingface/token` | Check, save or remove a Hugging Face token (masked) |
| GET | `/api/modelscope/search?q=&gguf=1&limit=20&page=1` | Browse (empty `q`) or search ModelScope models |
| GET | `/api/modelscope/model?repo=org/name` | Files, sizes, SHA-256, licence, target folder |
| POST | `/api/modelscope/downloads` | Queue files: `{ repo, revision?, files: [], priority? }` |
| GET / PUT / DELETE | `/api/providers/modelscope/token` | Check, save or remove a ModelScope token (masked) |
| GET | `/api/lookups` | Model lookup rate limit state and cache counters per provider |
| GET | `/api/suggestions` | Models that fit this machine (memory and disk), with fit labels |
| GET | `/api/ollama/status` | Is Ollama reachable, URL and version |
| GET | `/api/ollama/models` | Models installed in Ollama |
| DELETE | `/api/ollama/models` | Delete an Ollama model (`{ "name": "qwen3:8b" }`) |
| GET | `/api/ollama/pulls` | Active and recent Ollama pulls with progress and speed |
| POST | `/api/ollama/pulls` | Start a pull (`{ "model": "qwen3:8b" }`) |
| POST | `/api/ollama/pulls/:id/abort` | Stop waiting for a pull |
| GET | `/api/ollama/library?q=&sort=popular\|newest` | Online Ollama library models read from ollama.com |
| GET | `/api/ollama/library/:name` | Tags for one Ollama library model |
| GET | `/api/library` | Local model library: GGUF files, Ollama models, folders, disk stats, totals |
| DELETE | `/api/library/files` | Delete a scanned GGUF file (`{ "key": "provider:/path/to/file.gguf" }`) |
| GET | `/api/llama-server` | Managed llama-server state, found binary and Docker flag |
| POST | `/api/llama-server/start` | Start a local GGUF model (`{ key, port?, contextSize? }`) → 202 |
| POST | `/api/llama-server/stop` | Stop the managed llama-server |
| GET | `/api/backups` | List backups (name, date, size, chat count, reason, valid) |
| POST | `/api/backups` | Make a backup (`{ "reason"?: "manual" }`) → 201 |
| POST | `/api/backups/:name/restore` | Restore a backup (makes a safety backup first) |
| GET | `/api/backups/:name/download` | Download a backup JSON file |
| DELETE | `/api/backups/:name` | Delete a backup file |
| GET | `/api/harness` | Harness list, host OS, scanned models and visibility with host commands |
| GET | `/api/models/machine` | Usable memory, RAM, free disk and overrides used for **Fits this PC** |
| GET | `/api/library/detect` | Read-only scan of default provider locations (Ollama, Hugging Face, ModelScope, LM Studio, Jan) with GGUF/Ollama counts and sizes |
| GET | `/api/online` | Online provider snapshots (masked keys, models, status) and detected local APIs |
| GET | `/api/online/detect` | Detected local APIs only (Ollama, llama.cpp, LM Studio, Jan, vLLM, FreeLLMAPI) |
| GET | `/api/online/:provider/models` | Refresh models for one online provider |
| PUT | `/api/online/:provider` | Save or clear `key` and/or FreeLLMAPI `url` (keys are masked in the answer) |
| DELETE | `/api/online/:provider/key` | Remove a saved online API key |
| GET | `/api/chat/models` | Chat models from local backends (Ollama, llama.cpp, LM Studio, Jan, vLLM) and online providers (OpenRouter, FreeLLMAPI, Claude, OpenAI), with reachability per backend |
| PUT | `/api/chat/settings` | Save/reset the chat server URL and/or llama-server binary path (`{ llamacppUrl?, llamaServerBin? }`; empty string resets) |
| GET | `/api/chats` | Chat summaries, newest first |
| POST | `/api/chats` | Create a chat (`{ title?, provider?, model?, workspace?, settings? }`) |
| GET | `/api/chats/:id` | One chat with messages, settings, workspace and last provider/model |
| PATCH | `/api/chats/:id` | Rename, set provider/model, set `workspace` or patch `settings` |
| DELETE | `/api/chats/:id` | Delete a chat (409 while busy) |
| POST | `/api/chats/:id/messages` | Send a message and stream NDJSON events (`delta`, `tool`, `notice`, `done`, `error`); 409 while busy |
| POST | `/api/chats/:id/compact` | Summarize older messages (`{ keepRecent?: 2, provider?, model? }`) |
| GET | `/api/install` | Tool catalog for this OS with installed detection and GUI/CLI/winget methods |
| POST | `/api/install/run` | Start a fixed install command (`{ "tool", "method" }`) → 202 with a job |
| GET | `/api/install/jobs/:id` | Install job status, exit code and output |
| GET | `/api/downloads` | Queue snapshot: jobs, speeds, counts, limits |
| PATCH | `/api/downloads/:id` | `{ priority? }` or `{ action: "pause" \| "resume" \| "retry" }` |
| DELETE | `/api/downloads/:id` | Cancel an active job or remove a finished one |
| POST | `/api/downloads/clear` | Remove done, failed and cancelled jobs |
| POST | `/api/desktop/open-window` | Open or reopen the app window (`{ ok, opened, kind, browser? }`; `kind` is `window`, `browser`, `already-open` or `none`); 409 when desktop controls are not available |
| POST | `/api/desktop/quit` | Quit Hydra LLM Studio fully (`{ ok: true }`; used by the tray menu and System tab); 409 when desktop controls are not available |
| GET | `/api/desktop/startup` | Start-at-sign-in status (`{ ok, supported, enabled, path?, reason? }`) |
| PUT | `/api/desktop/startup` | Create or remove the Startup shortcut (`{ enabled: boolean }`; 409 outside the packaged Windows app) |

`GET /api/config` and `PATCH /api/config` redact stored secrets (a saved token shows as `"set"`). Backups strip secret-looking keys instead. See [docs/CONTRACTS.md](docs/CONTRACTS.md) for request and response shapes and the UI extension contract.

## Project structure

```text
src/server.ts               starts the HTTP server, app log, background mode, optional Ollama tunnel and shutdown hooks
src/app.ts                  request guard + API/static request handler
src/router.ts               small route matcher
src/static.ts               static files, CSP and UI folder lookup (HYDRA_UI_DIR, embedded UI)
src/window.ts               opens the app in its own Edge/Chrome window; hides the Windows fallback console
src/tray.ts                 Windows tray icon, exit classification, health retries, open-window and quit actions, window checks
src/core/version.ts         app name and version
src/core/config.ts          settings, per-provider folders, atomic save, replaceConfig
src/core/app-log.ts         timestamped app.log mirror of console messages
src/core/error-dialog.ts    native Windows startup error message box
src/core/startup-shortcut.ts Windows Startup folder shortcut (--background)
src/core/request-guard.ts   loopback Host, Origin, Sec-Fetch-Site and JSON body checks
src/core/backup.ts          backups, restore, safety backup, rotation, secret stripping
src/core/mounts.ts          HYDRA_MOUNTS map, host paths, Docker detection
src/system/probe.ts         CPU, RAM, GPU, all disks, cgroup, manual overrides
src/system/recommend.ts     model catalog and fit scores for suggestions
src/engine/limiter.ts       token buckets: total, per-download and priority rates
src/engine/file.ts          resumable download (.part, Range, SHA-256, retries)
src/engine/queue.ts         job queue: priority, parallel slots, pause/resume, auto-resume, state
src/engine/llama-server.ts  managed llama-server lookup, start/stop, readiness
src/engine/sidecar.ts       hydra-model.json metadata next to downloaded models
src/engine/ollama-pulls.ts  in-memory Ollama pull tracker (progress, speed, abort)
src/engine/tunnel.ts        local CONNECT tunnel so Ollama pulls obey the total limit
src/harness/scan.ts         read-only scan of provider folders for GGUF files and sidecars
src/harness/harnesses.ts    harness rules, visibility states and host commands
src/providers/              huggingface.ts, modelscope.ts, ollama.ts, ollama-library.ts, lookup.ts
src/library/local.ts        local model library: GGUF + Ollama, folder space, safe delete
src/chat/store.ts           chats.json, per-chat settings, workspace, compaction, summaries
src/chat/backends.ts        Ollama and OpenAI-compatible streaming, tools and finish reasons
src/chat/workspace.ts       scoped workspace tools and path confinement
src/chat/tokens.ts          shared token estimates
src/install/                install catalog (fixed commands), installed detection, job runner
src/routes/                 API routes (health, config, system, folders, library, llama-server,
                            backups, huggingface, modelscope, lookups, suggestions, ollama,
                            harness, downloads, chat, install, desktop)
src/routes/desktop.ts       desktop window, quit and startup-shortcut routes
ui/                         browser UI: plain ES modules (chat, library, backup, install,
                            models, suggestions, downloads, ollama, harness, folders, system)
tests/                      bun:test unit and API tests
scripts/build-exe.ts        Bun GUI standalone executable build with icon and Windows metadata
scripts/build-installer.ps1 exe + Inno Setup installer (or portable zip fallback)
installer/windows/          Inno Setup script (HydraLLMStudio.iss, startup task)
assets/                      hydra.ico app icon
.github/workflows/           Linux checks + Docker, Windows build, and tag release workflows
docs/SETUP.md               full setup guide
Dockerfile, compose.yaml    container image and local stack
```

## Security

This app is for local use. It has no login and binds to `127.0.0.1` by default. Do not expose it to the internet. See [SECURITY.md](SECURITY.md) for the request guard, bind rules, workspace tool confinement and reporting instructions.

## Setup guide

Read [docs/SETUP.md](docs/SETUP.md) for installation, model libraries, chat settings, workspaces, llama-server, backups and troubleshooting.

## Contributing

Ideas, bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
