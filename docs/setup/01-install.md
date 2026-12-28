# 1. Install and start Hydra LLM Studio

Hydra LLM Studio is a local app. It downloads local language models, shows your model library and lets you chat with models on your own computer. The app starts a small web server on `127.0.0.1` and serves its user interface in your browser. It has no login. Only your local user can open it.

This chapter shows how to install the app, how to start it and where it keeps your data.

## 1.1 Pick an install method

| Method | Operating system | Best for |
|---|---|---|
| Windows installer | 64-bit Windows 10 or 11 | Most Windows users. One setup file, Start Menu shortcut, no admin rights. |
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
3. Optional: tick **Create a desktop icon** on the tasks page.
4. Press **Install**. The setup copies the app and the docs.
5. Leave **Launch Hydra LLM Studio** ticked to start the app when the setup ends.

The default install folder is `%LOCALAPPDATA%\Programs\Hydra LLM Studio`. The setup adds a Start Menu entry for **Hydra LLM Studio**.

The app keeps your data outside the install folder, in a per-user data folder: `%LOCALAPPDATA%\HydraLLMStudio` on Windows, `~/Library/Application Support/HydraLLMStudio` on macOS and `~/.local/share/hydrallmstudio` on Linux (or `$XDG_DATA_HOME/hydrallmstudio` when `XDG_DATA_HOME` is set). Updates and uninstall do not touch it. Set `HYDRA_DATA_DIR` to an absolute path to use a different folder.

A console window opens when the app starts, and the app opens in its own window. The console shows lines like:

```text
Hydra LLM Studio v0.2.0 listening on http://127.0.0.1:18765
Hydra LLM Studio opened in its own window (Microsoft Edge). Close the window to keep it running in the system tray.
System tray icon is active. Use the tray menu to open Hydra LLM Studio or to quit fully.
```

Keep the console window open while you use the app. On Windows, Hydra LLM Studio adds a system tray icon. Close the app window to keep the app running in the tray, and downloads continue. Click the tray icon to open the window again, or choose **Quit Hydra LLM Studio** in the tray menu to stop the app fully. You can also press `Ctrl+C` in the console to stop it. On other systems, closing the app window stops the app. The app window uses Microsoft Edge or Google Chrome in app mode, with no browser tabs or address bar. If neither browser is found, it opens in your default browser. Set `HYDRA_NO_WINDOW=1` to skip the window and the tray icon, and use a browser yourself.

If Hydra LLM Studio is already running, start it again from the Start Menu or Desktop shortcut to open (or reopen) its app window at the running address. The second start exits and does not start a second copy. If the second start runs with `HYDRA_NO_WINDOW=1` or in Docker, it only prints the running URL and exits without opening a window. An early exit of the browser launcher does not stop the server by mistake. On Windows, closing the app window of a normally started app keeps it running in the system tray. On other systems, closing the app window quits it.

**Uninstall:** open **Settings → Apps → Installed apps**, select **Hydra LLM Studio** and press **Uninstall**. You can also run `unins000.exe` in the install folder. The uninstaller removes the app files and shortcuts. It does not remove your data folder in `%LOCALAPPDATA%\HydraLLMStudio`. Back up your data first if you plan to delete the app completely. See [4. Backup, security and troubleshooting](04-backup-security.md).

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
4. The app opens in its own window. If Edge or Chrome is not found, it opens in your default browser.

The portable exe also keeps its data in the per-user data folder (see section 1.3), not in the folder you extracted it to. Set `HYDRA_DATA_DIR` to an absolute path to keep data beside the exe instead.

The UI files are embedded in the exe, so the exe runs on its own. Hydra LLM Studio opens in its own window with Microsoft Edge or Google Chrome in app mode, with no browser tabs or address bar. Set `HYDRA_NO_WINDOW=1` to skip the window, or `HYDRA_UI_DIR` to load UI files from a folder (for development). Start the exe again while Hydra LLM Studio is running to reopen its app window; it does not start a second copy.

## 1.5 Run from source

You need Bun 1.4 or newer. Open a terminal in the repository folder:

```bash
bun install
bun run start
```

Open <http://127.0.0.1:18765>. The app saves data in `./hydrallmstudio-data` under the folder where you ran the command.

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

5. The script builds `dist\HydraLLMStudio.exe` with `bun build --compile --asset ui` (UI embedded), copies the docs, and compiles `installer\windows\HydraLLMStudio.iss`.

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

The installer is per-user (`PrivilegesRequired=lowest`), supports 64-bit Windows (`x64compatible`), adds a Start Menu shortcut, offers an optional Desktop shortcut, starts the app after install, and leaves your data folder in place on uninstall.

To build only the executable, run:

```powershell
bun run build:exe
```

This writes `dist\HydraLLMStudio.exe` (or `dist/HydraLLMStudio` on macOS and Linux) with the UI embedded, and copies the docs to `dist`. The exe runs on its own.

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
| `HYDRA_DATA_DIR` | `./hydrallmstudio-data` from source; `%LOCALAPPDATA%\HydraLLMStudio` for the exe | Folder for settings, chats, backups and model folders |
| `HYDRA_UI_DIR` | empty | Optional folder with custom UI files. Otherwise the exe uses the UI embedded in it (or `ui/` from source) |
| `HYDRA_NO_WINDOW` | empty | Set to `1` to not open the app window; open the URL in a browser yourself. A second start with this set only prints the running URL and exits |

`HYDRA_PORT` is for Docker Compose only. For a direct run, set `PORT`.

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

`HOST` is `127.0.0.1` by default. Do not change it unless you know what you do. If you set a non-loopback address, the app prints a security warning. It still accepts only loopback `Host` names unless you list extra names in `HYDRA_ALLOWED_HOSTS`. See [4. Backup, security and troubleshooting](04-backup-security.md).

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
```

Where the operating system supports file permissions, the app creates the data folder with private permissions and saves `config.json` and `chats.json` with owner-only access. Tokens are stored in `config.json`. Backups leave tokens out on purpose. You can change each model folder in the **Folders** tab. Changed folders are saved in `config.json`.

## 1.9 Check it works

1. Look at the console window. It must show `Hydra LLM Studio v0.2.0 listening on http://127.0.0.1:18765` (or your chosen port).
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

- [2. Models, downloads and the library](02-models.md): browse models, detect local model folders, download and pull from cards, connect online providers and keys, check free space and delete models.
- [3. Chat, settings, workspaces and llama-server](03-chat.md): chat with local or online models, change model settings, scope a chat to a folder, start llama-server and compact chats.
- [4. Backup, security and troubleshooting](04-backup-security.md): back up and restore your data, understand local-only access and fix common problems.
