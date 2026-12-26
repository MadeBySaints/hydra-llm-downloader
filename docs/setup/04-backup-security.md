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
- If `HOST` is not a loopback address, the server prints a warning in its console. The request guard still applies.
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
| `HYDRA_DATA_DIR` | `./hydrallmstudio-data` from source; `%LOCALAPPDATA%\HydraLLMStudio` for the exe | App | Data folder for `config.json`, `chats.json`, `backups/` and default provider folders. Docker sets `/data`. Use an absolute path for a fixed place. |
| `HOST` | `127.0.0.1` | App | Listen address. The Docker image sets `0.0.0.0` inside the container only. The server warns when this is not loopback. |
| `PORT` | `18765` | App | Port the app listens on. |
| `HYDRA_PORT` | `18765` | Compose | Host port published on `127.0.0.1`. It maps to port `18765` in the container. |
| `HYDRA_ALLOWED_HOSTS` | empty | App | Extra host names the request guard accepts, separated by commas or spaces. No scheme or port. Only for a trusted local reverse proxy or VPN. |
| `HYDRA_LLAMACPP_URL` | `http://127.0.0.1:8081` (`http://host.docker.internal:8081` in Docker) | App | OpenAI-compatible chat server: llama.cpp, LM Studio or Jan. Takes priority over the URL saved in Chat → Server. |
| `HYDRA_LLAMA_SERVER_BIN` | empty | App | Full path to a `llama-server` or `llama` binary. Takes priority over the saved path, `PATH` and known folders. |
| `HYDRA_OLLAMA_URL` | `http://127.0.0.1:11434` (`http://ollama:11434` in Compose) | App | Address of your Ollama server. From Docker to a host Ollama use `http://host.docker.internal:11434` and start Ollama with `OLLAMA_HOST=0.0.0.0:11434`. |
| `HYDRA_OLLAMA_LIBRARY_URL` | `https://ollama.com` | App | Base address for the online Ollama library pages. Change only for tests or a local mirror. |
| `HYDRA_UI_DIR` | empty | App / exe | Optional folder with custom UI files. Empty uses the UI embedded in the exe (or `ui/` from source). |
| `HYDRA_NO_WINDOW` | empty | App / exe | Set to `1` to not open the app window. Open the URL in a browser yourself. Docker never opens a window. A second start with this set only prints the running URL and exits. |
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
  backups/             backup JSON files (newest 20)
  huggingface/         default Hugging Face download folder
  ollama/              default Ollama folder (/data/ollama with the Compose Ollama profile)
  llamacpp/            default llama.cpp folder
  modelscope/          default ModelScope folder
```

You can change provider folders in the **Folders** tab. Chat model settings, workspace paths and compaction results are saved inside `chats.json`. Bandwidth limits, parallel downloads, manual hardware values and the saved server URL and binary path are saved in `config.json`.

## 4.4 Troubleshooting

Use this table to find and fix common problems.

| Problem | What to check and do |
|---|---|
| **Port 18765 is already in use** | If Hydra LLM Studio already runs on the port, start Hydra LLM Studio again to reopen its app window. If the second start has `HYDRA_NO_WINDOW=1` set, it only prints the running URL; open that URL in a browser. If another program holds the port, start with another port: `PORT=18766` for the exe or source, or `HYDRA_PORT=18766` in `.env` for Compose. Open `http://127.0.0.1:18766`. |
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
| **Where do I see logs?** | Server messages and security warnings print in the console that started the app. llama-server output shows in the Chat panel. Install output shows in the Install tab. For Docker use `docker compose logs -f hydra`. For a bug report, include the version from `http://127.0.0.1:18765/api/health`. |
| **Docker: files are marked temporary or vanish** | A container sees only mounted folders. Keep models inside `${HYDRA_DATA_DIR:-./hydrallmstudio-data}` or another mounted folder. Set `HYDRA_MOUNTS` so the UI shows real host paths. Do not use a folder that is not mounted. |
| **App window does not open (exe)** | Install Microsoft Edge or Google Chrome, or let the app fall back to your default browser. Set `HYDRA_NO_WINDOW=1` to open in a browser yourself. If you start a second copy with `HYDRA_NO_WINDOW=1`, it only prints the running URL; open that URL in a browser. If you set `HYDRA_UI_DIR`, make sure the folder holds `index.html`. |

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
