# Hydra LLM Studio Setup Guide

Hydra LLM Studio is a local app for Windows, macOS and Linux. Use it to download local LLMs, browse the online model libraries, manage your model library and disk space, chat with local models using per-chat settings and an optional scoped workspace, start a local llama-server, compact long chats, and back up your data. The app serves its browser UI on `http://127.0.0.1:18765` and is reachable only from your computer.

This guide has four chapters. Each chapter is a section of this guide.

- [1. Install and start Hydra LLM Studio](#1-install-and-start-hydra-llm-studio)
- [2. Models, libraries and disk space](#2-models-libraries-and-disk-space)
- [3. Chat, settings, workspaces and llama-server](#3-chat-settings-workspaces-and-llama-server)
- [4. Backups, security and troubleshooting](#4-backups-security-and-troubleshooting)

Quick links: [README](../README.md) | [Security](../SECURITY.md) | [API contracts](CONTRACTS.md)

---

# 1. Install and start Hydra LLM Studio

Hydra LLM Studio is a local app. It downloads local language models, shows your model library and lets you chat with models on your own computer. The app starts a small web server on `127.0.0.1` and serves its user interface in your browser. It has no login. Only this computer can open it.

This chapter shows how to install the app, how to start it and where it keeps your data.

## 1.1 Pick an install method

| Method | Operating system | Best for |
|---|---|---|
| Windows installer | 64-bit Windows 10 or 11 | Most Windows users. One setup file, Start Menu shortcut, optional start-at-sign-in task, no admin rights. |
| Portable exe or zip | Windows (exe), macOS and Linux (exe) | Users who do not want an installer, or who want to run the app from a USB disk. |
| Run from source | Windows, macOS, Linux | Developers and users who have Bun 1.4 or newer. |
| Docker Compose | Any OS with Docker | Users who want a container. The container sees only the folders you mount. |

You can use more than one method on the same computer. Each copy uses its own data folder if you set `HYDRA_DATA_DIR` to a different path.

## 1.2 Requirements

- **Windows installer and portable exe:** 64-bit Windows. The installer does not need administrator rights.
- **Run from source:** [Bun](https://bun.sh) 1.4 or newer. You do not need Node.js.
- **Build the Windows installer:** Bun 1.4 or newer, Windows PowerShell, and Inno Setup 6.
- **Docker:** Docker Engine or Docker Desktop with Compose v2.
- **Browser:** a current version of Chrome, Edge, Firefox or Safari. JavaScript must be on.
- **Disk space:** models need several gigabytes or more. The app itself needs much less.
- **GPU:** you do not need a GPU to run Hydra LLM Studio. The app only talks to local model servers. Ollama and llama.cpp use your GPU when they are installed with GPU support.

The app listens on `127.0.0.1` by default. Keep it that way. Do not publish it to the internet.

## 1.3 Install on Windows with the setup file

1. Double-click `HydraLLMStudio-Setup-0.2.0.exe`.
2. Follow the wizard. The installer is per-user. It does not ask for administrator rights.
3. On the tasks page, **Start Hydra LLM Studio in the system tray when I sign in** is checked by default. Optional: tick **Create a desktop icon**.
4. Press **Install**. The setup copies the app and the docs.
5. Leave **Launch Hydra LLM Studio** ticked to start the app when the setup ends.

The default install folder is `%LOCALAPPDATA%\Programs\Hydra LLM Studio`. The setup adds a Start Menu entry for **Hydra LLM Studio**.

The app keeps your data outside the install folder, in a per-user data folder: `%LOCALAPPDATA%\HydraLLMStudio` on Windows, `~/Library/Application Support/HydraLLMStudio` on macOS and `~/.local/share/hydrallmstudio` on Linux (or `$XDG_DATA_HOME/hydrallmstudio` when `XDG_DATA_HOME` is set). Updates and uninstall do not touch it. Set `HYDRA_DATA_DIR` to an absolute path to use a different folder.

On Windows the app is a GUI program, so no terminal window opens. The app opens in its own window. Server messages and errors go to `app.log` in the data folder (`%LOCALAPPDATA%\HydraLLMStudio\app.log`). The file is timestamped, keeps the newest entries and is capped at 256 KB. If the app cannot start (for example, port 18765 is held by another program), a Windows error message box shows the problem and the log path. On macOS and Linux, messages print in the terminal that started the app.

Hydra LLM Studio adds a system tray icon on Windows. Close the app window to keep the app and downloads running in the tray. Click the tray icon to open the window again, or choose **Quit Hydra LLM Studio** in the tray menu, or use **System → Quit Hydra LLM Studio**, to stop the app fully. The tray helper puts its icon back after an Explorer restart. It checks the server every ~6 s and retries three times before it stops. If the tray helper stops while the app is running, the app starts it again by itself. To see why it stopped, look at the `[tray]` lines in `app.log` or at `%LOCALAPPDATA%\HydraLLMStudio\tray.log` (capped at 64 KB). On other systems, closing the app window stops the app. The app window uses Microsoft Edge or Google Chrome in app mode, with no browser tabs or address bar. If neither browser is found, it opens in your default browser. Set `HYDRA_NO_WINDOW=1` to skip the window and the tray icon, and use a browser yourself.

**Start when I sign in.** The setup adds a Startup shortcut by default: `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Hydra LLM Studio.lnk`. It starts the installed exe with `--background`, which runs the server and the tray icon with no app window. Use the **Start when I sign in** checkbox in the **System** tab to add or remove it. The uninstaller removes the Startup shortcut.

**Resume interrupted downloads.** By default, downloads that were running when the app closed or crashed resume on the next launch. Downloads you paused by hand stay paused. Change this with **Resume interrupted downloads on launch** in the **Downloads** tab (saved as `resumeOnLaunch` in `config.json`).

If Hydra LLM Studio is already running, start it again from the Start Menu or Desktop shortcut to open (or reopen) its app window at the running address. The second start exits and does not start a second copy. If the second start runs with `--background`, `HYDRA_NO_WINDOW=1` or in Docker, it exits without opening a window (the headless modes only print the running URL). An early exit of the browser launcher does not stop the server by mistake. On Windows, closing the app window of a normally started app keeps it running in the system tray. On other systems, closing the app window quits it.

**Uninstall:** open **Settings → Apps → Installed apps**, select **Hydra LLM Studio** and press **Uninstall**. You can also run `unins000.exe` in the install folder. The uninstaller removes the app files and shortcuts, including the Startup shortcut. It does not remove your data folder in `%LOCALAPPDATA%\HydraLLMStudio`. Back up your data first if you plan to delete the app completely. See [4. Backup, security and troubleshooting](#4-backups-security-and-troubleshooting).

**Silent install (optional):** run the setup file with `/VERYSILENT /SUPPRESSMSGBOXES /NORESTART`. Add `/DIR="D:\Apps\HydraLLMStudio"` to pick another folder. The launch step is skipped in silent mode.

## 1.4 Use the portable exe or zip

The build makes one executable with the UI files inside:

```text
dist/
  HydraLLMStudio.exe   (or HydraLLMStudio on macOS and Linux)
  README.md, SETUP.md, SECURITY.md, LICENSE   optional docs
```

You can also make a portable zip from the repository:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-installer.ps1 -SkipExe
```

Without Inno Setup, this script writes `dist\installer\HydraLLMStudio-0.2.0-win-x64-portable.zip`. The zip holds the exe and the docs.

To use the portable copy:

1. Extract the whole zip into one folder, for example `D:\HydraLLMStudio`.
2. Run `HydraLLMStudio.exe`. It needs no other files.
3. Double-click `HydraLLMStudio.exe`.
4. The app opens in its own window with no terminal window. If Edge or Chrome is not found, it opens in your default browser.

The portable exe also keeps its data in the per-user data folder (see section 1.3), not in the folder you extracted it to. Set `HYDRA_DATA_DIR` to an absolute path to keep data beside the exe instead.

The UI files are embedded in the exe, so the exe runs on its own. On Windows it opens with no terminal window and uses the same `app.log` and tray icon as the installed app. Hydra LLM Studio opens in its own window with Microsoft Edge or Google Chrome in app mode, with no browser tabs or address bar. Set `HYDRA_NO_WINDOW=1` to skip the window and the tray icon, or `HYDRA_UI_DIR` to load UI files from a folder (for development). Start the exe again while Hydra LLM Studio is running to reopen its app window; it does not start a second copy.

## 1.5 Run from source

You need Bun 1.4 or newer. Open a terminal in the repository folder:

```bash
bun install
bun run start
```

Open <http://127.0.0.1:18765>. The app saves data in `./hydrallmstudio-data` under the folder where you ran the command. On Windows, a source run keeps the terminal open and prints server messages there, still adds a tray icon, and stops with `Ctrl+C` in the terminal.

For development, use watch mode:

```bash
bun run dev
```

`bun run dev` restarts the server when source files change.

Useful commands:

| Command | What it does |
|---|---|
| `bun run start` | Start the app from source |
| `bun run dev` | Start with file watching |
| `bun test` | Run the test suite |
| `bun run typecheck` | Check TypeScript types |
| `bun run build:exe` | Build the standalone executable and copy `ui` into `dist` |
| `bun run build:installer` | Build the exe and the Windows installer (Windows only) |

## 1.6 Build the Windows installer from source

Do these steps on a 64-bit Windows computer. The exe is built for the operating system and CPU of the computer that runs the build.

1. Install Bun 1.4 or newer.
2. Install Inno Setup 6. Use one of these options:
   - `winget install JRSoftware.InnoSetup`
   - Download it from <https://jrsoftware.org/isdl.php>.
3. Make sure `ISCC.exe` is on your `PATH` or in a standard Inno Setup folder. You can also set `ISCC_PATH` to the full path of `ISCC.exe`.
4. In the repository folder, run:

   ```powershell
   bun install
   bun run build:installer
   ```

   `bun run build:installer` calls `scripts\build-installer.ps1`. You can also run the script directly:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-installer.ps1
   ```

5. The script builds `dist\HydraLLMStudio.exe` with `bun build --compile --asset ui` (UI embedded). On Windows the exe is a GUI program built with `--windows-hide-console` and metadata from `package.json` and `assets/hydra.ico`, so no terminal window opens. The script copies the docs and compiles `installer\windows\HydraLLMStudio.iss`.

The result is:

```text
dist\installer\HydraLLMStudio-Setup-0.2.0.exe
```

The installer script reads the version from `package.json`. Use `-Version 0.2.1` to override it. Use `-SkipExe` to reuse an exe that is already in `dist`.

If Inno Setup is not installed, the script does not fail. It writes `dist\installer\HydraLLMStudio-0.2.0-win-x64-portable.zip` instead and prints how to install Inno Setup.

To compile the installer file yourself, run:

```powershell
ISCC.exe /DAppVersion=0.2.0 installer\windows\HydraLLMStudio.iss
```

The installer is per-user (`PrivilegesRequired=lowest`), supports 64-bit Windows (`x64compatible`), adds a Start Menu shortcut, offers an optional Desktop shortcut, adds a default start-at-sign-in task (a Startup folder shortcut that launches the app with `--background`), starts the app after install, and leaves your data folder in place on uninstall.

To build only the executable, run:

```powershell
bun run build:exe
```

This writes `dist\HydraLLMStudio.exe` (or `dist/HydraLLMStudio` on macOS and Linux) with the UI embedded, and copies the docs to `dist`. The exe runs on its own. GitHub Actions runs these checks on Windows (`.github/workflows/windows.yml`) and attaches the exe and installer to a GitHub release when a `v*` tag is pushed (`.github/workflows/release.yml`).

## 1.7 Start with Docker Compose (optional)

Docker is optional. A container sees only the folders you mount into it. Use the direct exe or source method if you want the app to see all drives.

Requirements: Docker with Compose v2.

```bash
cp .env.example .env
docker compose up -d --build
```

On Windows, use `copy .env.example .env` in Command Prompt or PowerShell.

Open <http://127.0.0.1:18765>. If you changed `HYDRA_PORT` in `.env`, use that port instead.

What `.env` controls:

| Variable | Default | Purpose |
|---|---|---|
| `HYDRA_PORT` | `18765` | Port on `127.0.0.1` that Docker publishes. The app always listens on port `18765` inside the container |
| `HYDRA_DATA_DIR` | `./hydrallmstudio-data` | Host folder that is mounted at `/data` in the container |
| `HYDRA_MOUNTS` | `/data=<HYDRA_DATA_DIR>` | Maps container paths to real host paths for the UI and copy-paste commands |
| `HYDRA_HOST_OS` | empty | Host OS name shown in the System tab, for example `Windows 11` |
| `HYDRA_OLLAMA_URL` | `http://ollama:11434` | Address of the Ollama server the app uses |
| `HYDRA_LLAMACPP_URL` | empty | OpenAI-compatible chat server URL. Docker default is `http://host.docker.internal:8081` |
| `HYDRA_HF_LOOKUPS_PER_MIN` | `30` | Hugging Face lookup limit per minute |
| `HYDRA_MODELSCOPE_LOOKUPS_PER_MIN` | `20` | ModelScope lookup limit per minute |

The compose file publishes the UI on `127.0.0.1` only. It runs the container with a read-only root file system and without extra Linux capabilities. The entrypoint sets the owner of `/data`, then drops to the unprivileged `bun` user.

To include the bundled Ollama server, run:

```bash
docker compose --profile ollama up -d --build
```

With this profile:

- The app reaches Ollama at `http://ollama:11434`.
- Ollama stores models in `/data/ollama` (host: `<your data folder>/ollama`).
- Ollama pulls go through the app's local tunnel, so the app's total bandwidth limit also applies to Ollama.
- The Ollama port is available only on the compose network. It is not published to the host.

To use an Ollama server on your host instead, set `HYDRA_OLLAMA_URL=http://host.docker.internal:11434` in `.env` and start that Ollama with `OLLAMA_HOST=0.0.0.0:11434`.

Set `HYDRA_MOUNTS` to an absolute host path so the UI shows where files really are, for example:

```bash
# Linux or macOS
HYDRA_MOUNTS=/data=/home/you/hydrallmstudio-data

# Windows
HYDRA_MOUNTS=/data=C:\Users\you\hydrallmstudio-data
```

Files saved in a folder that is not inside a mount are marked *temporary*. They can be lost when the container is rebuilt or removed.

Stop the app with:

```bash
docker compose down
```

Your files and settings stay in the host data folder (`./hydrallmstudio-data` by default). Run `docker compose ps` and `curl http://127.0.0.1:18765/api/health` to check the container. The image also has a built-in health check.

## 1.8 First start, ports and the data folder

Open the URL in your browser:

```text
http://127.0.0.1:18765
```

You can change these settings for a direct run (exe or source):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `18765` | Port for the browser UI. If Hydra LLM Studio already uses it, a second start reopens the app window instead. If another program uses it, pick another free port |
| `HOST` | `127.0.0.1` | Listen address. Keep the default for local-only use |
| `HYDRA_DATA_DIR` | `./hydrallmstudio-data` from source; `%LOCALAPPDATA%\HydraLLMStudio` for the exe | Folder for settings, chats, backups, logs and model folders |
| `HYDRA_UI_DIR` | empty | Optional folder with custom UI files. Otherwise the exe uses the UI embedded in it (or `ui/` from source) |
| `HYDRA_NO_WINDOW` | empty | Set to `1` to not open the app window; open the URL in a browser yourself. A second start with this set only prints the running URL and exits |

`HYDRA_PORT` is for Docker Compose only. For a direct run, set `PORT`.

On Windows the exe also accepts the argument `--background`. It starts the server and the tray icon with no app window. The start-at-sign-in shortcut uses it.

Examples for a direct run:

```powershell
# PowerShell (Windows)
$env:PORT = "18766"
$env:HYDRA_DATA_DIR = "D:/HydraLLMStudio/data"
.\HydraLLMStudio.exe
```

```bat
:: Command Prompt (Windows)
set PORT=18766
set HYDRA_DATA_DIR=D:\HydraLLMStudio\data
HydraLLMStudio.exe
```

```bash
# macOS or Linux
PORT=18766 HYDRA_DATA_DIR=/home/you/hydrallmstudio-data ./HydraLLMStudio
```

In a batch file or shortcut, set the variables before the exe starts. Environment variables set in one terminal window apply only to that window. A Start Menu or Desktop shortcut starts the exe the same way: if Hydra LLM Studio is already running, the shortcut opens its app window instead of a second copy.

Use an absolute path for `HYDRA_DATA_DIR` in scripts and shortcuts. Without it, the packaged exe uses the per-user data folder (`%LOCALAPPDATA%\HydraLLMStudio` on Windows), and `bun run start` uses `./hydrallmstudio-data` under the folder where you ran the command.

`HOST` is `127.0.0.1` by default. Do not change it unless you know what you do. If you set a non-loopback address, the app prints a security warning. It still accepts only loopback `Host` names unless you list extra names in `HYDRA_ALLOWED_HOSTS`. See [4. Backup, security and troubleshooting](#4-backups-security-and-troubleshooting).

### What is in the data folder

```text
hydrallmstudio-data/
  config.json       settings: provider folders, bandwidth limits, saved tokens, chat server URL
  chats.json        saved chats, messages, per-chat settings and workspaces
  backups/          backup files (chats and settings, no tokens)
  huggingface/      default folder for Hugging Face downloads
  ollama/           default folder for Ollama models
  llamacpp/         default folder for llama.cpp files
  modelscope/       default folder for ModelScope downloads
  app.log           server log mirror (timestamped, capped at 256 KB, safe to delete)
  tray.log          tray helper log (Windows only, capped at 64 KB, safe to delete)
```

Where the operating system supports file permissions, the app creates the data folder with private permissions and saves `config.json` and `chats.json` with owner-only access. Tokens are stored in `config.json`. Backups leave tokens out on purpose. The resume-on-launch setting (`resumeOnLaunch`, default `true`) is also saved in `config.json`. Log files (`app.log`, `tray.log`) are safe to delete. You can change each model folder in the **Folders** tab. Changed folders are saved in `config.json`.

## 1.9 Check it works

1. Open `app.log` in your data folder (on Windows `%LOCALAPPDATA%\HydraLLMStudio\app.log`). The newest lines include `Hydra LLM Studio v0.2.0 listening on http://127.0.0.1:18765` (or your chosen port). For a source run, the same lines print in the terminal.
2. Open <http://127.0.0.1:18765>. The page title shows **Hydra LLM Studio**. The main tabs are: Chat, Models, Online, Library, Downloads, Folders, Install, System and Backup.
3. Open <http://127.0.0.1:18765/api/health> in the browser, or run:

   ```bash
   curl http://127.0.0.1:18765/api/health
   ```

   A working app answers with JSON like this:

   ```json
   {"ok":true,"name":"hydrallmstudio","version":"0.2.0","uptime":12.34}
   ```

4. If the page does not load, check that the app is still running and that the port is free.
5. If Hydra LLM Studio is already running on port `18765`, start it again to reopen its app window. If another program uses port `18765`, start the app with another port (for example `PORT=18766`), then open `http://127.0.0.1:18766`.
6. In Docker, run `docker compose ps`. The `hydra` service must show `healthy`.

## 1.10 Next steps

- [2. Models, downloads and the library](#2-models-libraries-and-disk-space): connect services, browse models, download them, check free space and delete models.
- [3. Chat, settings, workspaces and llama-server](#3-chat-settings-workspaces-and-llama-server): chat with local models, change model settings, scope a chat to a folder, start llama-server and compact chats.
- [4. Backup, security and troubleshooting](#4-backups-security-and-troubleshooting): back up and restore your data, understand local-only access and fix common problems.

---

# 2. Models, libraries and disk space

Hydra LLM Studio helps you find models, download them, see what is on your disks, and remove models you no longer need.

This chapter covers:

- The model tabs and what each one does.
- The Models card browser (Hugging Face, ModelScope and Ollama library) with features, filters and sorting.
- The Library tabs, default-location detection, local model cards and delete buttons.
- Disk space on all disks.
- Ongoing downloads with live progress on the Downloads tab, plus download settings and progress on each model card.
- Online providers (OpenRouter, FreeLLMAPI, Claude, OpenAI) and CLI tools.

You need an internet connection for the online browsers, model downloads and Ollama pulls. Your local library and disk details work without the internet.

## 2.1 The model tabs

Open the top bar and pick a tab:

| Tab | What you do there |
|---|---|
| **Models** | See suggested models for this computer. Browse cards from Hugging Face, ModelScope and the Ollama library with supported features, **Fits this PC**, filters, sorting and **Download** on each card. |
| **Online** | See local APIs that are running (Ollama, llama.cpp, LM Studio, Jan, vLLM, FreeLLMAPI). Save API keys for OpenRouter, FreeLLMAPI, Claude and OpenAI, browse and filter their models, send one to Chat, and install or update Claude Code, Codex CLI and FreeLLMAPI. |
| **Library** | Tabs for **Local models**, **Ollama**, **Hugging Face**, **llama.cpp**, **ModelScope** and **Ollama library**, shown as card grids. Detect models in default provider folders, see sizes and free disk space, delete models, open Ollama tags inside the card and pull models. |
| **Downloads** | Ongoing downloads with live progress per model and per file (pause, resume, retry, cancel) and no scroll jump on updates, plus bandwidth limits, priority, parallel downloads and **Resume interrupted downloads on launch**. Progress bars also show on the cards that started each download or pull. |
| **Folders** | Pick one download folder for each provider: Hugging Face, Ollama, llama.cpp and ModelScope. |
| **System** | See CPU, memory, GPU and every disk or volume. Enter manual details if the app cannot measure them. In the Windows app, also manage **Start when I sign in** and **Quit Hydra LLM Studio**. |

## 2.2 Suggested models for this computer

The top of the **Models** tab shows a list of models that may fit this computer.

- **Usable memory** is the VRAM of a GPU with a real backend. If there is no such GPU, it is the total RAM of the computer.
- **Needed memory** is the model file size × 1.1. The extra 10% covers context and overhead.
- **Great**: needed memory is 60% or less of usable memory.
- **Fits**: 90% or less.
- **Tight**: 100% or less.
- **Too large**: more than 100%, or not enough free disk space.

Press **Download** on a suggestion to queue its files through the Hugging Face provider. Progress, speed and pause/resume/cancel controls show right on the card.

To change the memory or GPU values that suggestions use, open the **System** tab and turn on **Use manual details**. The suggestions update when you save.

## 2.3 Online model browsers

Each provider has its own online browser:

| Service | Where to find it | How it loads |
|---|---|---|
| Hugging Face | **Models** tab, source tab: **Hugging Face** | Official Hugging Face API |
| ModelScope | **Models** tab, source tab: **ModelScope** | ModelScope search API |
| Ollama library | **Models** tab, source tab: **Ollama library**, or **Library** tab → **Ollama library** | Public pages on ollama.com |
| llama.cpp (GGUF files) | **Models** tab, Hugging Face or ModelScope | GGUF files from those two services |
| OpenRouter, FreeLLMAPI, Claude, OpenAI | **Online** tab | Provider API with your own key |

### Hugging Face

1. Open **Models** and press **Hugging Face** in the source tabs.
2. Each model card shows what the model supports (for example Tools, Vision, Reasoning), parameters, estimate size and a title link. Click the title or **Open page ↗** to open the page on huggingface.co that serves the model.
3. **Fits this PC** is on by default and uses your GPU VRAM or RAM and free disk. Turn it off to see every model. Keep **GGUF only** on to hide models without GGUF files. Turn on **Uncensored only** to show only uncensored and abliterated models (matched from the model name, tags and description).
4. Use feature chips, sorting and the search box (`qwen3 gguf`) to narrow the cards. Press **Load more** for more results.
5. Press **Download** on a card to start its main GGUF file, or **View files** to choose exact files. The file view shows revision, licence, target folder and each file with size and type. Files with a published hash show a **SHA-256** badge.
6. Tick the files you want. If a repository has one main GGUF file, the app selects it. If it has more than one, the app selects the `Q4_K_M` file when it exists. Use **Select all**, **Select GGUF files** or **Clear** to change the selection.
7. Tick **Priority download** if this download should start first and use the priority rate.
8. Press **Download selected**. Progress, speed and pause/resume/cancel controls show on the card.

Some models are **gated** (you must accept a licence on huggingface.co first). For those models:

1. Open the model page on huggingface.co and accept its licence.
2. In **Models**, open **Hugging Face token** under the search row.
3. Paste a Hugging Face access token and press **Save token**.

The token is stored in your local `config.json` in the data folder. The app shows it masked and never shows it in full again. The **Remove** button deletes the saved token. API answers never return the token in clear text.

Lookups to Hugging Face are rate limited and cached. The note under the search row shows the current limit and free slots. Cached lookups do not use a slot. Downloads do not count against the lookup limit. They use the bandwidth limits.

### ModelScope

1. In **Models**, press **ModelScope** in the source tabs.
2. Leave the search box empty and press **Search** to browse, or type a search and press **Search**.
3. Keep or turn off **GGUF only**. The filter runs after the list loads. A page can show fewer models because of that. **Fits this PC** and the feature chips work here too.
4. Press **Load more** to get the next page.
5. Press **View files**, tick files, and press **Download selected** in the same way as for Hugging Face. You can also press **Download** directly on a card.

ModelScope lists models in its own default order. The sort picker is off for ModelScope. For private or restricted models, open **ModelScope token** under the search row, paste an access token from your ModelScope account, and press **Save token**. The token is masked in the same way as the Hugging Face token.

Files from both services go to the folder for that provider. Each download keeps a `hydra-model.json` sidecar with the repository, revision, licence and hash details.

### Ollama library

Open **Library** and press **Ollama library**.

Ollama has no public search API. The app reads the public pages on ollama.com instead: the library page, the search page and the tags page for each model. Results are cached for 5 minutes.

1. Leave the search box empty and press **Browse** to see the library. Or type a name, for example `qwen3`, and press **Search**.
2. Pick **Most popular** or **Newest** in the sort picker. The app loads the list again.
3. Each model card shows the model name, a short description, capabilities (such as `tools` or `thinking`), model sizes, the number of pulls and the number of tags. A link opens the model on ollama.com in a new tab.
4. Press **View tags** to open the tags inside that model card. The card expands in place and the page stays where it is. Each tag is a small card with its size, context window and digest when the page lists them. Press **Hide tags** to close them.
5. Press **Pull** next to a tag. Progress, speed and errors show right on the model card, and on the matching model in the **Ollama** tab.

Use the **Installed only** switch and the capability filter to narrow large lists. The **Ollama library** source in the **Models** tab also lists sizes and starts pulls from the card.

A pull runs through your Ollama server. The model must be reachable. Hydra LLM Studio does not download Ollama models by itself.

The Ollama library needs an internet connection. If ollama.com cannot be reached, the tab shows an error with a **Try again** button.

`HYDRA_OLLAMA_LIBRARY_URL` changes the base address that the browser reads. Use it only for tests or a local mirror. The default is `https://ollama.com`.

There is no separate online browser for llama.cpp. llama.cpp models are GGUF files. Get them from Hugging Face or ModelScope in the **Models** tab.

## 2.4 Local models and model space

Open **Library**. The tabs at the top are **Local models**, **Ollama**, **Hugging Face**, **llama.cpp**, **ModelScope** and **Ollama library**, each with a count. Models show as cards in a grid.

Press **Detect default locations** on **Local models** to scan the folders that Ollama, Hugging Face, ModelScope, LM Studio and Jan use by default. The scan is read-only. Each location shows its path, file or model count and total size. For GGUF folders, press **Use this folder** to make it the download folder for that provider; Ollama's own store is listed so you can find it, and its models appear in the **Ollama** tab when Ollama runs.

The top of the **Local models** tab shows:

- **Model space used**: the total of GGUF files in your provider folders plus models stored by Ollama. It also shows the two parts separately.
- **Folder cards** for Hugging Face, Ollama, llama.cpp and ModelScope. Each card shows how many bytes and how many files are in that folder, the folder path, and the free and total space on the disk that holds it.
  - A **temporary** badge means the folder is outside a Docker host mount. Files there are lost when the container is rebuilt or removed.
  - A **no folder yet** badge means the folder does not exist. The app creates it when needed.
- **Ollama models** in the **Ollama** tab, from your Ollama server. Each card shows the name, size, parameter size, quantisation, family and update date, with **Delete**.
- **GGUF model files** found in your provider folders, grouped in the **Hugging Face**, **llama.cpp** and **ModelScope** tabs as cards. Each card shows the file name, provider, quant, size, source repository and revision when known, and badges:
  - **vision projector** for `mmproj` files. These are not chat models.
  - **in use by llama-server** when the managed llama-server is serving that file.
  - **SHA-256 checked** or **not checked** when the source published a hash.
  - **temporary** in Docker when the folder is outside a host mount.

### Delete a model

You can delete models from the **Library** tab:

- **Ollama models**: press **Delete** and confirm. The app asks your Ollama server to delete the model. If Ollama is not reachable, the tab shows a notice.
- **GGUF files**: press **Delete** and confirm. The app removes the file from disk. The confirmation shows the size of the file. This cannot be undone.

Rules for deletes:

- The browser can only delete files that the server-side folder scan found. It cannot name a path of its own.
- You cannot delete a GGUF file while the managed llama-server is serving it. The app refuses the delete and shows a message. Stop llama-server first (see **Chat → Start llama-server**).
- After a delete, the list and totals refresh. Disk free space updates as well.

Press **Refresh** in a section to load the list and the space figures again.

## 2.5 Model folders

Open the **Folders** tab. At the top is a **Default models folder** card. Below it is one card for each provider: Hugging Face, Ollama, llama.cpp and ModelScope.

The **Default models folder** sets the base folder for model storage. Provider folders that still use their default path go under it, one folder per provider (for example `<default folder>/huggingface` and `<default folder>/ollama`). Press **Change default folder** to pick a new base folder. Press **Use default** to go back to the app data folder. Provider folders that you changed by hand keep their own path when the default changes.

Each provider card shows:

- **Folder in app**: the path the app writes to.
- **On your host**: the real path on your computer when the app runs in Docker and knows the host mount. In local mode, the folder is already a real path on this computer.

Press **Change folder** to open the folder picker:

1. Click a subfolder to enter it, or click a drive or mount in the **Jump to** row.
2. Type a path in the box and press **Go** to go straight to it.
3. Press **Select this folder** to save. Press **Use default** to go back to the default folder for that provider under the default models folder.

By default the default models folder is the app data folder, so provider folders sit under it (for example `hydrallmstudio-data/huggingface` and `hydrallmstudio-data/ollama`). You can change it to any folder on any drive. New downloads for a provider use its current folder.

In Docker, a folder inside a host mount is marked **kept**. A folder outside a host mount is marked **temporary**, and the picker shows a warning before you save.

## 2.6 Free space on all disks

Open the **System** tab and look at **Disks and volumes**.

The app lists every disk or volume it can see:

- The label and the path or mount point (for example `C:` and `C:/` on Windows, or `/home` on Linux).
- A small usage bar.
- Free space and total space.
- Used space and used percent.

The volume that holds your data folder has a **holds data folder** badge. Use it to see where Hydra LLM Studio saves chats, settings and backups.

How the disks are found:

- **Windows**: the app checks each drive letter it can see.
- **macOS and Linux**: the app reads the disk list from `df` and skips pseudo file systems such as `tmpfs`, `proc`, `sysfs` and `overlay`. It also skips system mounts such as `/proc`, `/sys`, `/dev` and `/run`.
- **Docker**: the container sees only the volumes you mount. In Docker, mount the folders you want to see. The disk that holds the data folder is always included as a fallback.

The folder cards in **Library** show free and total space for each model folder's disk too. That helps when you keep models on different drives.

Manual overrides in **System** (GPU and RAM) change model suggestions. They do not change disk measurements.

## 2.7 Download settings and bandwidth

Open the **Downloads** tab.

### Bandwidth and parallelism

- **No limit (unlimited)**: turn this on to remove all bandwidth limits.
- **Total MB/s**: the maximum for all downloads together.
- **Per download MB/s**: the maximum for each normal download.
- **Priority MB/s**: the rate for priority downloads. It starts at 2× the per-download rate until you set it yourself.
- **Parallel downloads**: how many downloads run at once (1 to 10).

Press **Save limits**. Changes apply to running downloads within a moment. Limits are in MB/s, where 1 MB = 1,000,000 bytes.

Below the limits is **Resume interrupted downloads on launch** (on by default). When on, downloads that were running when Hydra LLM Studio closed or crashed start again on the next launch. Downloads you paused by hand stay paused. This saves `resumeOnLaunch` in `config.json`.

The top of the **Downloads** tab lists ongoing downloads. Each model group shows an overall progress bar, saved and total size, percent, speed and time left. Each file row shows its own progress bar, size, percent, speed or file check, and **Pause**, **Resume**, **Retry**, **Remove** or **Cancel** buttons. Use **Pause all**, **Resume all**, **Retry failed** or **Cancel all** on a group. Running Ollama pulls show under **Ollama pulls** with **Stop waiting**. The list refreshes about once per second while the tab is visible and shows "No downloads in progress" when the queue is empty. Rows update in place, so the list keeps your scroll position and button focus and does not jump back to the top.

There is no model download box or installed model list here. Start downloads and pulls from model cards in **Models**, **Library** and **Online**. Each card that is downloading also shows its own progress bar, speed, size and **Pause**, **Resume**, **Cancel** or **Retry** buttons.

Downloads use `.part` files while they run. They continue with HTTP Range requests when the server supports them, check SHA-256 when the source publishes a hash, and retry on short network errors.

When you use the bundled Ollama service from `docker compose --profile ollama`, its pulls go through the app's local tunnel, so the total MB/s limit also applies. An Ollama server on your host downloads by itself and is not limited by the app.

## 2.8 Pick model sizes that fit

- A model needs about 1.1× its file size in memory or VRAM, more for long contexts.
- Check **System** for measured GPU VRAM and RAM. Enter manual values if the app cannot measure them.
- Check free space on the target disk in **System** or in the **Library** folder cards.
- Quantisation matters: `Q4_K_M` files are a common balance of size and quality. `Q8_0` and `F16` files are larger.
- A GGUF file in a provider folder and an Ollama model are separate copies. If both exist, both count in the total.
- Delete models you no longer use in **Library** to free space before you download a new one.

## 2.9 Check it works

1. Open **Models**. The **Suggested for your machine** list appears, and the model browser loads cards from Hugging Face. **Fits this PC** is on by default.
2. Switch to **ModelScope** and browse, then back to **Hugging Face**. Open **View files** on a small GGUF model, tick one file and press **Download selected**. Progress shows on the card.
3. Open **Library → Local models**. The downloaded file appears as a card in the matching provider tab, and the folder card shows the space used and free space on that disk. Press **Detect default locations** to find models in standard provider folders.
4. Open **System**. **Disks and volumes** lists each disk with its free space and marks the volume with **holds data folder**.
5. Open **Library → Ollama library**. Browse or search, press **View tags** on a model, and press **Pull** on a small tag. The tags open inside the card and the pull shows progress there.
6. Open **Downloads**. A running download shows in **Ongoing downloads** with its progress bar, speed and pause/cancel buttons. With nothing downloading, the list says "No downloads in progress".
7. In **Library → Local models**, press **Delete** on a model you do not need and confirm. The model disappears and the free space increases.
8. Open **Online**. Detected local APIs appear, and provider cards let you save a key and browse models.

If an online browser or a pull fails, read the error message in the tab. Check your internet connection and, for pulls, that Ollama is running.

## 2.10 Online models and CLI tools

Open the **Online** tab.

- **Running on this machine** lists local APIs that answer now, with their address, model count and a **Use in Chat** or **Open Chat** button. Press **Detect again** after you start a local server. Detection checks Ollama, llama.cpp, LM Studio, Jan, vLLM and FreeLLMAPI.
- **Online providers (BYOK)** has cards for **OpenRouter**, **FreeLLMAPI**, **Claude (Anthropic)** and **OpenAI (Codex / GPT)**. Paste your own API key and press **Save key**. The saved key shows only in masked form, and **Remove key** deletes it. FreeLLMAPI also lets you edit its address (default `http://127.0.0.1:3001`).
- Each provider card has a model browser with search, **Free only**, a feature filter and sorting. Press **Use in Chat** on a model to open Chat with that model selected.
- **Tools** lists **Claude Code**, **Codex CLI** and **FreeLLMAPI** with **Install** or **Update** buttons (fixed commands, live output) and **More options** for the **Install** tab. On Windows, FreeLLMAPI installs and updates its Microsoft Store app through winget.

An online model needs its provider's key saved and accepted before **Use in Chat** appears. OpenRouter keys are checked with the provider; an invalid key shows an error instead of Connected. Keys are stored in `config.json` on this computer, are never shown in full and are left out of backups.

---

# 3. Chat, settings, workspaces and llama-server

This chapter covers the **Chat** tab. You can chat with a local server or an online provider with your own key:

- **Ollama** is found automatically (default `http://127.0.0.1:11434`).
- **llama.cpp, LM Studio, Jan or vLLM** use an OpenAI-compatible server URL.
- **OpenRouter, FreeLLMAPI, Claude and OpenAI** need an API key saved in the **Online** tab. Press **Use in Chat** on an Online model card to open Chat with that model selected.

You can also start a local GGUF model from the app with the **Start llama-server** button.

## 3.1 Start and manage chats

1. Open the **Chat** tab. It is the default tab.
2. Pick a model in the **Model** row. The list is grouped by backend: **Ollama**, **llama.cpp server** (this group also holds LM Studio, Jan and vLLM models), **OpenRouter**, **FreeLLMAPI**, **Claude (Anthropic)** and **OpenAI (Codex / GPT)**. Embedding-only Ollama models are left out because they cannot chat. Online providers appear only after you save their key in **Online**.
3. Type a message. Press **Enter** to send, or **Shift+Enter** to add a new line. The **Send** button does the same as Enter. One message can be up to 32,000 characters.
4. The reply streams into the chat. Press **Stop** to cancel it. Text that already arrived stays in the chat.
5. Press **Refresh models** after you pull or load a new model. If a backend is down, a hint above the messages tells you which one and why.

The left sidebar lists all chats. Each row shows the chat title and the provider and model it used last.

- **New chat** starts an empty chat. If a reply is streaming, press Stop first.
- **Rename** changes the title (up to 80 characters). A new chat takes its title from the first user message until you rename it.
- **Delete** removes a chat after a confirmation. If you delete the open chat, the app starts a new empty chat.
- A chat remembers its history, provider and model. Open an old chat and the app picks that model again. If you change the **Model** picker in an open chat, the app saves the new model for that chat right away.
- A new chat starts with the last model you used in this browser. Before you have used a model, the app picks a model from the llama.cpp group if one is there. Otherwise it picks the smallest Ollama chat model.

Chats are saved in `chats.json` in the data folder. Each chat also stores its own settings and optional workspace folder (see below).

**One operation at a time per chat.** While a reply streams, the app blocks new messages, delete, switching chats and compaction for that chat. The server answers HTTP 409 if a second request arrives anyway. Compaction also locks the chat while it runs.

**Errors and limits.**

- If the model is missing or the backend is down, the error is saved as an error notice in the chat. Error notices are not sent to the model on later messages.
- When the reply stops at the token limit, a warning shows under the reply: raise **Max tokens** in Chat settings, or ask the model to continue.
- Code blocks in replies have a **Copy** button.
- Replies support plain text, fenced code blocks, inline code and bold text.

## 3.2 Model settings for each chat

Open **Chat settings** in the chat header. Each chat has its own settings.

| Setting | Range and step in the UI | Default | Purpose |
|---|---|---|---|
| System prompt | Text, up to 8,000 characters | empty | Extra instructions for the model in this chat. Sent as a system message. |
| Temperature | 0 to 2, step 0.05 | 0.70 | Higher values give more varied replies. Lower values give more steady replies. |
| Top P | 0 to 1, step 0.01 | 0.90 | Nucleus sampling cut-off. |
| Top K (Ollama) | 0 to 200, step 1 | 40 | Ollama sampling limit. 0 turns top-k off. OpenAI-compatible servers ignore it. |
| Max tokens per reply | 0 to 131072, step 64 | 0 | 0 means the server default. A positive value caps the reply length. |
| Seed | 0 to 2147483647, or empty | empty | Empty picks a random seed each time. A fixed seed makes replies more repeatable. |
| Context size | 512 to 131072 tokens, step 512 | 8192 | Context window budget for this chat. |
| Max tool steps | 1 to 20, step 1 | 6 | Maximum workspace tool rounds for one reply. |

Which fields go to which backend:

| Setting | Ollama request | OpenAI-compatible request |
|---|---|---|
| System prompt | First system message | First system message |
| Temperature | `options.temperature` | `temperature` |
| Top P | `options.top_p` | `top_p` |
| Top K | `options.top_k` (when greater than 0) | Not sent |
| Max tokens per reply | `options.num_predict` (when greater than 0) | `max_tokens` (when greater than 0) |
| Seed | `options.seed` (when set) | `seed` (when set) |
| Context size | `options.num_ctx` | Not sent |

Notes:

- **Context size is not an OpenAI field.** For llama.cpp, LM Studio and Jan, the server sets its own context window. A managed llama-server started from the app gets the context size with `-c <context>` (see section 3.6).
- The app uses **Context size** for every backend to trim old history before it sends a request (see section 3.3).
- If the base URL does not end in `/v1`, the app adds `/v1` for model lists and chat requests.
- A new chat uses the defaults in the table. You can change settings before the first message and press **Save settings**. They are stored when the chat is created on the first send.
- **Save settings** stores the values for this chat. **Reset to defaults** fills the form with the defaults and marks it unsaved. Press **Save settings** to apply them.
- If you close the Chat settings panel without saving, the unsaved edits are dropped.
- The server checks every value. A value out of range or an unknown field is refused with an error message.

## 3.3 Estimates before you save

Both sliders show an estimate under the slider before you save.

**Context size slider.** The box reads like this:

> Current chat: about 1,200 tokens including the system prompt and workspace note. With a context of 4,096 tokens, this chat is about 29% full before saving.

- The estimate uses **about 4 characters = 1 token**, per non-error message with text in the current chat, plus the system prompt you typed or saved and the workspace note when a workspace is set. The estimate updates as you type in the system prompt box or change a slider, before you save.
- If you edited a slider but have not saved yet, the box also shows the saved context value.
- If the chat is larger than the chosen context, the box turns yellow and warns that older messages will be left out on the next message. It suggests **Compact**.
- At 90% or more full, the box also turns yellow.

When you send a message, the app trims history to fit the context:

- Error notices are left out. Empty messages are left out.
- At most the last 40 messages are considered.
- The newest message is always sent, even if it is larger than the free space.
- The app holds back space for the reply: `max(256, min(maxTokens or 1024, contextSize / 4))` tokens.
- The system prompt and the workspace note also count against the context.
- Older messages are dropped until the rest fits.

**Max tool steps slider.** The box reads like this:

> Tool steps: up to 6 workspace rounds per reply. One file read can add up to 64 KB (about 16,000 tokens) to the prompt, so large tool results can fill the context. Workspace: my-project.

- A single `workspace_read` can return up to 64 KB of text (about 16,000 tokens at 4 characters per token). Each tool round adds its file results to the prompt, so several large reads can fill the context quickly. The app trims old messages to fit the context size; the newest message is always kept.
- If the chat has no workspace, the box says: "No workspace is set, so tools stay off."

## 3.4 Server settings

Open **Server** in the chat header.

1. **Server URL** for llama.cpp, LM Studio, Jan or vLLM. Enter an `http://` or `https://` URL without a user name, password, query or `#` part. Press **Save URL**. Press **Reset** to remove the saved URL and use the default.
   - The line under the field shows the URL in use and where it comes from: saved here, default, or `HYDRA_LLAMACPP_URL` on the server. The environment variable takes priority over the saved URL.
2. **llama-server binary path (optional).** Enter the full path to `llama-server` or `llama`. Press **Save path**. Leave it empty and press **Save path** to go back to automatic detection.
   - The line under the field shows the binary that was found, with its style (`llama-server` or `llama`) and source, or says that no binary was found yet.

Common URLs:

| Server | URL |
|---|---|
| Ollama | `http://127.0.0.1:11434` (automatic; `HYDRA_OLLAMA_URL` to change) |
| llama.cpp `llama-server` | `http://127.0.0.1:8081` (native default) |
| LM Studio | `http://127.0.0.1:1234/v1` (turn on the local server in the Developer tab) |
| Jan | `http://127.0.0.1:1337/v1` (turn on the Local API Server) |
| llama.cpp inside Docker | default is `http://host.docker.internal:8081` |

The Server URL applies to the OpenAI-compatible backend only. Ollama uses `HYDRA_OLLAMA_URL`, the saved Ollama option or its default address.

Start external servers yourself. For example:

```bash
llama-server -m model.gguf --host 127.0.0.1 --port 8081
```

The app does not stop servers that you start yourself.

## 3.5 Optional workspace for each chat

A workspace is a folder that the model may work in for this chat. It is **off by default**.

1. Open **Workspace** in the chat header.
2. Press **Choose folder**. In the picker, browse folders, use the **Jump to** chips, or type a path and press **Go**. Press **Use this folder** to save it. Press **Cancel**, Escape or the backdrop to close the picker without changes.
3. The folder must exist and must be a folder. The server refuses a missing path, a file and relative paths.
4. The chat header shows a **Workspace: folder-name** badge. Hover it to see the full path.
5. Press **Clear** to remove the workspace from the chat.

Each chat has its own workspace. For a new chat that is not created yet, the choice is saved with the new chat when you send the first message.

When a workspace is set, the app adds a system note with the folder path. It also offers three workspace tools to the model:

| Tool | Arguments | Limits |
|---|---|---|
| `workspace_list` | `path` (optional; empty means the workspace root) | Lists folders first, then files. Up to 200 entries. Symlinks are skipped. |
| `workspace_read` | `path` (required) | UTF-8 text only. Up to 64 KB. Binary files (with a zero byte) are refused. |
| `workspace_write` | `path` and `content` (required) | Up to 128 KB. Creates missing parent folders. Replaces the whole file. |

**Path rules.** These apply to every tool path:

- Paths are relative to the workspace folder.
- Absolute paths are refused (for example `/etc/passwd` or `C:\Windows\win.ini`).
- `..` parts are refused.
- Symlinks are resolved. A path that points outside the workspace is refused.
- Writing through a symbolic link is refused. The app checks the parent folder again after it creates folders.

When the model calls a tool, the server runs it and returns the result or an `Error: ...` text to the model. The app streams a tool note to the UI. Each saved reply lists the tools it used, for example `Workspace tools: write notes/out.txt (5 bytes)`. The model can use at most **Max tool steps** rounds per reply. If it still asks for tools after that, the reply stops with a notice: "Stopped after N workspace tool steps. Send another message to continue."

Details:

- Tool definitions are sent only when a workspace is set.
- Not all models can call tools. If a model never calls a tool, the workspace has no effect on its replies.
- If the folder was deleted or moved after you saved it, tools turn off for that send. Choose an existing folder again or clear the workspace.
- Workspace tools are the only way the model can touch files. There is no shell tool. Still, the model writes files on your computer.

> **Careful:** A workspace lets the model create and replace files in that folder. Writes replace whole files. The app cannot undo a write. Use a folder made for the task, check the files the model changed, and keep backups (see chapter 4).

## 3.6 Start llama-server button

The **Start llama-server** button in the model row opens the **Managed llama-server** panel. Use it to run a GGUF model from your local library without a terminal.

1. Make sure a GGUF model file is in one of your provider folders. The **Library** tab shows the files the app found. Vision projector files (`mmproj...gguf`) are left out of the model list.
2. Press **Start llama-server** to open the panel. The panel shows the binary status, the model list, **Port** and **Context size**.
3. Pick a model, check the port and set the context size:
   - Port: whole number from 1024 to 65535. It is pre-filled from the port of the saved local server URL, or 8081.
   - Context size: whole number from 512 to 1048576. It is pre-filled from the current chat's **Context size** setting.
4. Press **Start llama-server**. The status badge goes from **Starting…** to **Running**, or to **Failed**.
5. When it is running, the app saves the chat server URL `http://127.0.0.1:<port>`, refreshes the model list and shows a message. Pick the model in the **Model** row and chat.
6. Press **Stop llama-server** to stop it. Closing Hydra LLM Studio also stops a managed server. A server you started yourself in a terminal is not stopped by the app.

How the app starts the model:

- With `llama-server`:
  `llama-server -m <model path> --host 127.0.0.1 --port <port> -c <context>`
- With the newer `llama` command:
  `llama serve -m <model path> --host 127.0.0.1 --port <port> -c <context>`

The argument list is fixed. The app never uses a shell. The server listens on `127.0.0.1` only. Its output is shown in the log box, with color codes removed (last 4,000 characters).

How the binary is found, in order:

1. `HYDRA_LLAMA_SERVER_BIN` environment variable.
2. Saved **llama-server binary path** under **Server**.
3. `llama-server`, then `llama`, on `PATH`.
4. Common install folders: on Windows `%LOCALAPPDATA%\Microsoft\WinGet\Links`, `~/.local/bin` and `~/.llama-app`; on macOS and Linux `~/.local/bin`, `~/.llama-app`, `/usr/local/bin`, `/opt/homebrew/bin` and `/usr/bin`.

If no binary is found, the panel says so and **Start llama-server** stays disabled. Install llama.cpp in the **Install** tab, or enter the full path under **Server**. If the app finds the wrong command, set the exact path under **Server**.

Rules and status:

- **One managed server at a time.** A second start while a server is starting or running fails with "llama-server is already running from Hydra. Stop it before you start another model."
- Readiness: the app polls `http://127.0.0.1:<port>/v1/models`. Once it answers, the status becomes **Running**.
- If the server does not answer within 30 seconds, the app marks it **Failed**, stops the process and shows "llama-server did not answer in time. Read its output below."
- If the process exits with a non-zero code on its own, the status becomes **Failed** with "llama-server stopped with exit code N."
- Port or context values outside the allowed ranges are refused before the process starts.
- If `HYDRA_LLAMACPP_URL` is set, it still overrides the saved URL. The **Server** panel shows which URL is in use.
- In Docker, the app looks for the binary inside the container. The Docker image does not include llama-server, so the panel normally reports that no binary was found. Run llama-server on your computer instead and set the URL under **Server**. The Docker default is `http://host.docker.internal:8081`.

## 3.7 Compact a long chat

When a chat grows past its context size, the app drops the oldest messages before it sends a request. Compaction saves the key points first.

1. Open a chat with at least 3 messages that have text and are not error notices. The **Compact** button is disabled until then.
2. Press **Compact**. Confirm the dialog. It says that older messages become one model-written summary, that the last 2 messages stay, and which model is used.
3. The app sends the older transcript to the chat's model with a summarization instruction. It replaces the older messages with one **Chat summary** message that has a **compacted** badge. The last 2 messages stay after it.
4. A message reports how many messages were replaced: "Compacted N messages into a summary."
5. The next time you send a message, the model gets the summary first (as a user turn starting "Summary of the earlier conversation in this chat:"), then the kept messages.

Notes:

- Compaction uses the chat's model. If the chat has no model, the server answers with "Pick a model before you compact this chat."
- Error notices do not count as messages. Error notices before the kept messages are dropped.
- If there are not enough messages to replace, the server answers "Not enough messages to compact. Send more messages first."
- If the model returns an empty summary, compaction fails with an error. The chat stays as it was.
- Compaction can take a while. The chat is locked while it runs (one operation at a time).
- The API allows `keepRecent` from 0 to 50 (`POST /api/chats/:id/compact`). The button always keeps the last 2 messages.
- Make a backup before you compact an important chat. See chapter 4 for the **Backup** tab.

## 3.8 Check it works

1. Start Ollama or open the llama-server panel and start a model. Press **Refresh models**. The **Model** row lists at least one model.
2. Send "Hello". The reply streams in. Press **Stop** during a long reply and check that the partial text stays.
3. Open **Chat settings**. Move **Context size** and **Max tool steps**. Check that both estimate boxes change before you save. Press **Save settings**, open a new chat, and check that the new chat shows the defaults.
4. Open **Workspace**, choose an empty test folder and check the badge. Ask a model that supports tool calls to write a small file, for example: "Use workspace_write to create hello.txt with the text hello." Check the `Workspace tools:` line and the file. Then press **Clear**.
5. In the llama-server panel, pick a GGUF model, press **Start llama-server**, wait for **Running**, pick the model in the **Model** row and send a message. Press **Stop llama-server** when you are done.
6. In a chat with 3 or more messages, press **Compact** and confirm. Check the **Chat summary** message and ask a follow-up question.

## 3.9 Quick fixes

| What you see | What to do |
|---|---|
| "No chat models found — start Ollama or llama-server" | Start Ollama or a chat server. Press **Refresh models**. Check the URL under **Server**. In Docker, check `HYDRA_LLAMACPP_URL` and `HYDRA_OLLAMA_URL`. |
| Hint says a backend is not reachable | Start that server, or correct the URL or environment variable. The chat still keeps its model for when the server returns. |
| **Start llama-server** is disabled | No GGUF model is in the library, or no binary was found. Download a GGUF file in **Models**, install llama.cpp in **Install**, or set the binary path under **Server**. |
| The model does not use workspace tools | Check the workspace badge. Use a model with tool calling. Raise **Max tool steps** if the notice says the limit was reached. |
| **Compact** is disabled | The chat needs at least 3 non-error messages with text. |
| A reply stops early with a token-limit warning | Raise **Max tokens per reply** in **Chat settings**, or ask the model to continue. |

---

# 4. Backups, security and troubleshooting

This chapter covers backups, who can reach the app, all settings and environment variables, and fixes for common problems.

## 4.1 Back up your data

Hydra LLM Studio saves your chats and settings in the **data folder**. Use the **Backup** tab to keep safe copies.

### What a backup holds

A backup is one JSON file. It holds:

- **Chats**: every chat with its title, messages, model, per-chat settings and workspace path.
- **Settings**: provider folders, download limits, parallel download count, manual system details, the saved chat server URL, the llama-server path and other non-secret options.

A backup does **not** hold:

- **Model files.** GGUF files and Ollama models are large. You can download them again.
- **Workspace files.** Only the folder path is saved. Back up the folder itself with your normal tools.
- **Saved tokens, passwords and API keys.** They are removed on purpose. Enter them again after a restore.

Backups are plain text JSON. They contain your chats. Keep them private.

### Make a backup

1. Open the **Backup** tab.
2. Press **Back up now**.
3. Wait for the message that the backup is saved. The new backup appears at the top of the list.

The list shows each backup with:

- Its reason: **Manual backup** or **Safety backup before restore**.
- The date and time, the file size and the number of chats.
- Its file name.

Up to **20** backups are kept in `<data folder>/backups/`. The oldest backup is removed when a new one goes past 20.

Backup file names look like `backup-20260131-142530-125-a1b2c3.json`. The name has the date, the time to the millisecond and a short random part.

### Download, restore and delete

| Button | What it does |
|---|---|
| **Download** | Saves the backup JSON file through your browser. Keep a copy on another disk or in another place. |
| **Restore** | Replaces your current chats and settings with the backup. Asks for confirmation first. The page reloads when it is done. |
| **Delete** | Removes the backup file. Asks for confirmation first. This cannot be undone. |
| **Refresh** | Reads the backup list again. |

Before every restore, the app makes a **safety backup** of your current data. Its reason is **Safety backup before restore**. If you restore the wrong file, use the safety backup to go back.

The restore checks the file before it changes anything:

- The backup name must be a plain backup file name. Paths are refused.
- The file must be valid JSON.
- The format marker must be `hydrallmstudio-backup`.
- The version must not be newer than your app.
- The settings and chats must be present.

A file that fails these checks is marked **Unreadable** in the list. **Download** and **Restore** are disabled for it.

### When to make a backup

Make a backup before you:

- Compact a long chat. Compaction replaces older messages with a summary.
- Change folders or restore another backup.
- Update or reinstall Hydra LLM Studio.
- Let a model work in a workspace folder with write access.

### Where backups live

| Setup | Backup folder |
|---|---|
| Installer, portable exe or source | `<data folder>/backups/` |
| Docker (Compose) | Host `${HYDRA_DATA_DIR:-./hydrallmstudio-data}/backups/`, mounted as `/data/backups` in the container |

The data folder depends on how you start the app:

- **Installed app or portable exe:** the per-user folder. On Windows `%LOCALAPPDATA%\HydraLLMStudio`, on macOS `~/Library/Application Support/HydraLLMStudio`, on Linux `~/.local/share/hydrallmstudio` (or `$XDG_DATA_HOME/hydrallmstudio`).
- **Source (`bun run start`):** `./hydrallmstudio-data` under the folder where you run the command.
- **Docker:** the host folder that Compose mounts at `/data` (default `./hydrallmstudio-data`).

Set `HYDRA_DATA_DIR` to an absolute path if you want your data in a fixed place, for example `D:\LLM-Data`.

## 4.2 Local-only access

Hydra LLM Studio is a local app. It has **no login and no user accounts**. It is built to be used by the person who runs it on their own computer.

### Network binding

- By default the server listens on `127.0.0.1:18765`. Other computers cannot connect.
- `HOST` changes the listen address and `PORT` changes the port.
- If `HOST` is not a loopback address, the server writes a warning to its log (and to the terminal for a source run). The request guard still applies.
- Do **not** expose the app to the internet. Do **not** forward its port on your router.

Docker publishes the UI only on `127.0.0.1`: the port line in `compose.yaml` is `127.0.0.1:${HYDRA_PORT:-18765}:18765`. The bundled Ollama service is not published to the host at all. The Ollama tunnel port is also never published.

### Request guard

Every request, for the API and for the browser UI files, passes a guard. The guard blocks other web pages and DNS-rebinding tricks.

| Rule | Result if the request fails |
|---|---|
| The `Host` header must be a loopback name: `localhost`, `*.localhost`, `127.x.x.x` or `[::1]`. Extra names are accepted only when listed in `HYDRA_ALLOWED_HOSTS`. | `403` |
| The `Origin` header, when the browser sends one, must match the `Host` header exactly. `Origin: null` is refused. | `403` |
| A request marked `Sec-Fetch-Site: cross-site` is refused. | `403` |
| `POST`, `PUT`, `PATCH` and `DELETE` requests with a body must use `Content-Type: application/json`. Simple HTML forms and `text/plain` calls are refused. | `415` |
| Malformed `Host` headers are refused. | `403` |

Notes:

- `http://localhost:18765` and `http://127.0.0.1:18765` are different host names. Open the app with one address and stay on it.
- `HYDRA_ALLOWED_HOSTS` takes host names only, separated by commas or spaces. Do not add `http://`, a port or a path. Use it only for a trusted local reverse proxy or VPN, for example `HYDRA_ALLOWED_HOSTS=llm.my-vpn.internal`. The `Origin` must then use that same name.
- Most JSON clients, the built-in UI and `curl -H "Content-Type: application/json"` follow these rules without extra work.

### Response headers

- API and static responses send `X-Content-Type-Options: nosniff`.
- JSON API responses send `Cache-Control: no-store`.
- UI files send `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`.
- HTML pages send a Content Security Policy: scripts come only from the app itself, frames are blocked, and forms can post only to the app.

### Secrets and tokens

- Saved provider tokens are stored in `config.json` in the data folder. On Linux and macOS the app sets the data folder mode `0700` and config/chat files mode `0600`.
- API responses never show a token in clear text. They show the word `set`.
- Tokens are never written to logs.
- Backups strip keys that look like tokens, secrets, passwords or API keys.
- Protect the data folder like any folder with private keys. Do not share it or commit it to Git.

### Docker hardening

The container image is built for local use:

- The app runs as the unprivileged `bun` user. The entrypoint starts as root only long enough to fix ownership of the data folder, then drops to `bun`.
- The root file system is read-only. `/tmp` is a small in-memory file system.
- `no-new-privileges` is set.
- All Linux capabilities are dropped. Only `CHOWN`, `SETUID`, `SETGID`, `DAC_OVERRIDE` and `FOWNER` are added for the entrypoint.
- The container sees only the folders you mount. The host port is bound to `127.0.0.1`.

### Workspace tool safety

A chat can have an optional **workspace** folder. When a workspace is set, the model gets three server-side tools: list, read and write files. The tools are built to stay inside that folder:

- Paths must be relative to the workspace. Absolute paths and `..` are refused.
- Symbolic links are resolved. A link that points outside the folder is refused. Writes through a symbolic link are refused.
- Read is limited to 64 KB per file. Write is limited to 128 KB per call. A listing shows at most 200 entries. Binary files are not read.
- Tool names and short results appear in the chat under the reply.
- The tool loop stops after the chat's **Max tool steps** setting.

These rules keep the tools inside the folder, but the model can still create and change files in it. Point the workspace at a folder you can restore. Keep backups of important files. Use a copy of a project if you are not sure.

## 4.3 Settings and environment variables

Set environment variables in the shell that starts the app, or in `.env` for Docker Compose. On Windows, the Start Menu shortcut does not set custom variables; start the exe from a terminal with the variables set, or use a small `.cmd` file.

### Environment variables

| Variable | Default | Used by | Purpose |
|---|---|---|---|
| `HYDRA_DATA_DIR` | `./hydrallmstudio-data` from source; `%LOCALAPPDATA%\HydraLLMStudio` for the exe | App | Data folder for `config.json`, `chats.json`, `backups/`, `app.log` and default provider folders. Docker sets `/data`. Use an absolute path for a fixed place. |
| `HOST` | `127.0.0.1` | App | Listen address. The Docker image sets `0.0.0.0` inside the container only. The server warns when this is not loopback. |
| `PORT` | `18765` | App | Port the app listens on. |
| `HYDRA_PORT` | `18765` | Compose | Host port published on `127.0.0.1`. It maps to port `18765` in the container. |
| `HYDRA_ALLOWED_HOSTS` | empty | App | Extra host names the request guard accepts, separated by commas or spaces. No scheme or port. Only for a trusted local reverse proxy or VPN. |
| `HYDRA_LLAMACPP_URL` | `http://127.0.0.1:8081` (`http://host.docker.internal:8081` in Docker) | App | OpenAI-compatible chat server: llama.cpp, LM Studio or Jan. Takes priority over the URL saved in Chat → Server. |
| `HYDRA_LLAMA_SERVER_BIN` | empty | App | Full path to a `llama-server` or `llama` binary. Takes priority over the saved path, `PATH` and known folders. |
| `HYDRA_OLLAMA_URL` | `http://127.0.0.1:11434` (`http://ollama:11434` in Compose) | App | Address of your Ollama server. From Docker to a host Ollama use `http://host.docker.internal:11434` and start Ollama with `OLLAMA_HOST=0.0.0.0:11434`. |
| `HYDRA_OLLAMA_LIBRARY_URL` | `https://ollama.com` | App | Base address for the online Ollama library pages. Change only for tests or a local mirror. |
| `HYDRA_OPENROUTER_URL` | `https://openrouter.ai/api/v1` | Tests / dev only | Points OpenRouter API calls at a mock server or local mirror. Do not use in normal setups. |
| `HYDRA_FREELLMAPI_URL` | `http://127.0.0.1:3001` | Tests / dev only | Points FreeLLMAPI calls at a mock server. The FreeLLMAPI address itself is editable in the Online tab. Do not use in normal setups. |
| `HYDRA_ANTHROPIC_URL` | `https://api.anthropic.com/v1` | Tests / dev only | Points Anthropic API calls at a mock server or local mirror. Do not use in normal setups. |
| `HYDRA_OPENAI_URL` | `https://api.openai.com/v1` | Tests / dev only | Points OpenAI API calls at a mock server or local mirror. Do not use in normal setups. |
| `HYDRA_UI_DIR` | empty | App / exe | Optional folder with custom UI files. Empty uses the UI embedded in the exe (or `ui/` from source). |
| `HYDRA_NO_WINDOW` | empty | App / exe | Set to `1` to not open the app window or the Windows tray icon. Open the URL in a browser yourself. Docker never opens a window. A second start with this set only prints the running URL and exits. |
| `HYDRA_MOUNTS` | Compose sets `/data=<HYDRA_DATA_DIR>` | App | Maps container paths to real host paths for display and host commands. Pairs `containerPath=hostPath`, separated by `;`. |
| `HYDRA_HOST_OS` | empty | App | Optional host OS name shown in the System tab and used in host commands, for example `Windows 11`. |
| `HYDRA_HF_LOOKUPS_PER_MIN` | `30` | App | Hugging Face model lookup limit per minute. Extra lookups wait in a queue and can get HTTP 429. |
| `HYDRA_MODELSCOPE_LOOKUPS_PER_MIN` | `20` | App | ModelScope model lookup limit per minute. |
| `HYDRA_TUNNEL_PORT` | empty (Compose sets `8888`) | App / Docker | Starts the local tunnel that lets bundled Ollama pulls use the total bandwidth limit. The port is not published. |
| `HYDRA_TUNNEL_HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | App / Docker | Bind address for that tunnel. Change only when you know why. |
| `HYDRA_IN_DOCKER` | `1` in the Docker image | App / Docker | Tells the app it runs in a container: Docker default URLs, container hints, install buttons disabled. Do not set it by hand. |
| `HYDRA_HF_BASE_URL` | `https://huggingface.co` | Tests / dev only | Points Hugging Face calls at a mock server. Do not use in normal setups. |
| `HYDRA_MODELSCOPE_BASE_URL` | `https://modelscope.cn` | Tests / dev only | Points ModelScope calls at a mock server. Do not use in normal setups. |

### What the data folder holds

```
hydrallmstudio-data/
  config.json          settings and saved tokens (tokens show as "set" in the API)
  chats.json           chats, messages, per-chat settings, workspace paths
  app.log              server log mirror (timestamped, capped at 256 KB, safe to delete)
  tray.log             tray helper log (Windows only, capped at 64 KB, safe to delete)
  backups/             backup JSON files (newest 20)
  huggingface/         default Hugging Face download folder
  ollama/              default Ollama folder (/data/ollama with the Compose Ollama profile)
  llamacpp/            default llama.cpp folder
  modelscope/          default ModelScope folder
```

You can change provider folders in the **Folders** tab. Chat model settings, workspace paths and compaction results are saved inside `chats.json`. Bandwidth limits, parallel downloads, the resume-on-launch setting (`resumeOnLaunch`, default `true`), manual hardware values and the saved server URL and binary path are saved in `config.json`. Start at sign-in is stored as a Windows Startup shortcut, not in `config.json`.

## 4.4 Troubleshooting

Use this table to find and fix common problems.

| Problem | What to check and do |
|---|---|
| **Port 18765 is already in use** | If Hydra LLM Studio already runs on the port, start Hydra LLM Studio again to reopen its app window. If the second start has `HYDRA_NO_WINDOW=1` set, it only prints the running URL; open that URL in a browser. If another program holds the port, the Windows app shows an error message box with the path to `app.log`. Start with another port: `PORT=18766` for the exe or source, or `HYDRA_PORT=18766` in `.env` for Compose. Open `http://127.0.0.1:18766`. |
| **Ollama is not reachable** | Start Ollama (`ollama serve` or the desktop app). Test `http://127.0.0.1:11434/api/tags`. Set `HYDRA_OLLAMA_URL` if Ollama is elsewhere. In Docker, use `--profile ollama` or set `HYDRA_OLLAMA_URL=http://host.docker.internal:11434` and start host Ollama with `OLLAMA_HOST=0.0.0.0:11434`. |
| **No models in the Chat picker** | Ollama needs a chat model; embedding-only models are hidden. Pull one in Library or Models. For the llama.cpp group, start a server with a model loaded, or press **Start llama-server** with a GGUF model from Library. Then press **Refresh models**. |
| **Start llama-server says the binary was not found** | Install llama.cpp (Install tab or official builds). Enter the full path under Chat → Server → llama-server binary path, or set `HYDRA_LLAMA_SERVER_BIN`. The app looks for `llama-server`, then `llama`, in `PATH`, then in known folders. On Windows: `%LOCALAPPDATA%\Microsoft\WinGet\Links`, `~/.local/bin` and `~/.llama-app`. On macOS and Linux: `~/.local/bin`, `~/.llama-app`, `/usr/local/bin`, `/opt/homebrew/bin` and `/usr/bin`. |
| **llama-server fails to start or times out** | Read the output box in the panel. Common causes: the model is too large for memory, the context size is too high, the port is in use, or GPU libraries are missing. Pick a smaller model or quant, lower the context size, or change the port. The app waits up to 30 seconds for the server. Only one managed server runs at a time; press **Stop llama-server** first. |
| **Start llama-server says the model is in use or cannot delete it** | A model loaded by the managed llama-server cannot be deleted. Press **Stop llama-server**, then delete the file in Library. Only files found by the server's folder scan can be deleted. |
| **This chat is already getting a reply (409)** | One reply or compaction runs at a time for each chat. Wait, or press **Stop**. You can still use other chats while this one is busy. |
| **Older messages are dropped or the context is full** | Each chat keeps a token budget set by **Context size**. The app keeps the newest messages that fit and drops older ones first. Raise **Context size** in Chat settings or press **Compact** to replace older messages with a summary. The slider shows a usage estimate before you save. |
| **Compact fails** | The chat needs a model, and at least one message more than the number of recent messages to keep (with the default 2, you need at least 3 messages). The model must be reachable. If the model returns an empty summary, try again. A chat that is already busy returns 409. |
| **Workspace folder is rejected** | Pick an existing folder with **Choose folder**. The path must be absolute and must not contain `..`. The user that runs Hydra LLM Studio must be able to read and write it. If the folder is deleted later, tools turn off for that chat until you pick a valid folder or clear the workspace. |
| **A workspace tool failed** | Open the reply's tool line. Errors such as `Path leaves the workspace folder`, `File is too large` or `File not found` are returned to the model and shown in the chat. Paths must be relative to the workspace, reads are limited to 64 KB and writes to 128 KB. |
| **Ollama library tab does not load** | This tab reads public pages on `ollama.com` and needs internet access. If the site is blocked, offline or changed its page layout, the tab shows an error. Try again later. You can still pull a model from the Ollama library source in Models or from the Ollama tab, or use the local models in Library. |
| **Restore did not bring back a token or a model** | Tokens are stripped from backups on purpose. Enter Hugging Face and ModelScope tokens again in Models. Model files, Ollama models and workspace folder contents are never in a backup, so download or copy them separately. |
| **A backup shows as Unreadable** | The file is not valid JSON, is not a Hydra LLM Studio backup, is incomplete, or comes from a newer version. Restore refuses it. Use another backup or the safety backup. |
| **Errors 403: localhost only** | Open `http://127.0.0.1:18765` or `http://localhost:18765`. Do not use a LAN IP or machine name. If you use a reverse proxy or VPN, add its exact host name to `HYDRA_ALLOWED_HOSTS` and use that same name in the browser. Do not mix `localhost` and `127.0.0.1`. |
| **Errors 403: cross-site requests are not allowed** | Open the app from its own address. Do not embed it in another page or frame. A proxy must keep the `Host` header and send a matching `Origin`. Browser extensions that rewrite headers can cause this. |
| **Error 415: Content-Type must be application/json** | Custom scripts and `curl` calls that send a body must add `-H "Content-Type: application/json"`. The built-in UI does this for you. Requests without a body do not need the header. |
| **Windows SmartScreen warning** | The installer and exe are not code-signed. If you downloaded them from a source you trust, press **More info**, then **Run anyway**. If you are not sure, build from source or check the file hash with the publisher. |
| **Where do I see logs?** | In the Windows app, server messages and security warnings go to `%LOCALAPPDATA%\HydraLLMStudio\app.log`; tray helper messages go to `tray.log` in the same folder. In a source run they print in the terminal. llama-server output shows in the Chat panel. Install output shows in the Install tab. For Docker use `docker compose logs -f hydra`. For a bug report, include the version from `http://127.0.0.1:18765/api/health`. |
| **Docker: files are marked temporary or vanish** | A container sees only mounted folders. Keep models inside `${HYDRA_DATA_DIR:-./hydrallmstudio-data}` or another mounted folder. Set `HYDRA_MOUNTS` so the UI shows real host paths. Do not use a folder that is not mounted. |
| **App window does not open (exe)** | Install Microsoft Edge or Google Chrome, or let the app fall back to your default browser. Set `HYDRA_NO_WINDOW=1` to open in a browser yourself. If you start a second copy with `HYDRA_NO_WINDOW=1`, it only prints the running URL; open that URL in a browser. If you set `HYDRA_UI_DIR`, make sure the folder holds `index.html`. If startup failed, read the error message box or `app.log` in the data folder. |

## 4.5 Check it works

Run these checks after setup or after a change:

1. Open `http://127.0.0.1:18765/api/health`. The answer shows `"ok":true`, `"name":"hydrallmstudio"` and `"version":"0.2.0"`.
2. Open the **Backup** tab and press **Back up now**. A new backup appears with the current date, a size and the chat count.
3. Press **Download**. Your browser saves the JSON file. Open it in a text editor and check that no token or password is inside.
4. Change a chat title, then press **Restore** on the backup and confirm. The page reloads, the old title is back, and a new backup with reason **Safety backup before restore** is in the list.
5. Press **Delete** on a test backup and confirm. It leaves the list.
6. Guard checks: open the app with `http://127.0.0.1:18765`. A request with another `Host` name gets `403`. A `POST` with `Content-Type: text/plain` gets `415`. A call with `-H "Content-Type: application/json"` works.
7. Open the **System** tab and confirm the app shows your disks. Start the app once with `HYDRA_DATA_DIR` set to an absolute test folder and confirm that `config.json` and `chats.json` are created there.
8. If you use a workspace folder, ask the model to list the folder. Confirm the reply shows the tool result and that the file list matches the folder. Delete the workspace selection when you are done.

---

