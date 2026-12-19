# Hydra LLM Downloader

A local app to download LLMs, limit bandwidth, pick a model folder per provider, suggest models that fit your machine, make sure your model harnesses (Ollama, llama.cpp, LM Studio, and others) can find the files, chat with your local models, and install those tools with one click.

> **Status: milestones M0–M6 complete.** The app runs directly on your computer or in Docker. It sees files anywhere on your machine, runs downloads, scans folders, checks harnesses, suggests models and installs tools. The Chat tab is a local model harness with separate chats that each remember their last model. See [PLAN.md](PLAN.md).

## Features

- **Runs locally, or in Docker.** Run one process on your computer: it serves the browser UI on `127.0.0.1:8080` and can read and write files in any folder on any drive. Docker is optional; the container sees only the folders you mount. Nothing is exposed to the network.
- **One folder per provider, remembered.** Hugging Face, Ollama, llama.cpp and ModelScope each keep their own download folder. Pick it in the UI with a folder browser; it is saved in the config and survives restarts.
- **Host path mapping.** Tell the app where the container's `/data` folder is on your machine, and it shows the real host path. Folders outside a host mount are marked *temporary*.
- **System aware.** Reads CPU, memory and disk from the machine, respects Docker limits (cgroup), detects NVIDIA GPUs when the container has one, and lets you enter GPU, VRAM, RAM and host OS by hand for everything Docker cannot see.
- **Download engine.** Parallel downloads (1–10), a total MB/s limit, a per-download MB/s limit, and priority downloads that start first and get their own rate (2× the per-download rate by default, also editable). *No limit* switch when you want full speed. Changes apply to running downloads within a moment.
- **Safe, resumable downloads.** Files are written as `<name>.part`, continued with HTTP Range (including servers that answer a Range request with HTTP 200 and `Content-Range`, like ModelScope), checked against the provider's SHA-256 before they get their final name, and retried on short network errors. Pause, resume, cancel, retry and remove. Queue state survives restarts (running jobs come back paused).
- **Model browser for Hugging Face and ModelScope.** Switch provider in the Models tab. Browse popular models with no query (sort by downloads, trending, likes or recent on Hugging Face; paged results on ModelScope) or search by name. Filter to GGUF, load more pages, inspect files with size and quant labels, pick one file or a whole repo, see the licence, and download gated or private models with a saved token. Files go to `<provider folder>/<org>/<name>/...` with a `hydra-model.json` sidecar (repo, revision, licence, SHA-256).
- **Polite model lookups.** Every model lookup (search, browse, file list) goes through one shared rate limit per provider: 30 per minute for Hugging Face and 20 per minute for ModelScope by default. Extra lookups wait in a short queue. Successful answers are cached (5 minutes for lists, 10 minutes for file lists), identical requests share one call, and a lookup that cannot get a slot in 15 seconds gets HTTP 429 with a wait time. The Models tab shows the live limit and free slots. File downloads are not affected; they use the bandwidth limits.
- **Suggestions for your machine.** The Models tab starts with models that fit your usable memory (GPU VRAM when a usable GPU is present, else RAM) and free disk, labelled Great, Fits, Tight or Too large. Press Download to queue the model files at once.
- **Ollama pulls.** The Downloads tab shows the Ollama connection, pulls models by name (for example `qwen3:8b`) through the Ollama API with live progress, lists installed models and deletes them. Compose includes an optional Ollama service (`--profile ollama`) that stores models in `/data/ollama` and sends its pulls through Hydra's local tunnel, so the total bandwidth limit also applies to Ollama.
- **Harness visibility.** For every downloaded GGUF file the Folders tab shows which harnesses can use it (llama.cpp, Ollama, LM Studio, Jan, GPT4All, text-generation-webui, Transformers / vLLM), the reason, and copy-paste host commands for Windows, macOS and Linux. Hydra checks file locations and never changes another app's settings.
- **Chat harness with per-chat model memory.** The **Chat** tab talks to Ollama (`/api/chat`) and to any OpenAI-compatible local server (llama.cpp `llama-server`, LM Studio, Jan, vLLM). Keep separate chats; each chat is saved and remembers the provider and model it used last. Replies stream token by token, **Stop** keeps the partial reply, chats can be renamed or deleted, and a new chat starts with your most recent model. Set the llama.cpp / LM Studio / Jan server URL under **Chat → Server settings** (default `http://127.0.0.1:8081`; `http://127.0.0.1:1234/v1` for LM Studio).
- **Easy tool installs.** The **Install** tab lists Ollama, llama.cpp, LM Studio and Jan with GUI download links, copyable command line installers and winget on Windows (`Ollama.Ollama`, `ggml.llamacpp`, `ElementLabs.LMStudio`, `Jan.Jan`). It shows what is already installed and can run fixed install commands (winget or the official PowerShell script on Windows; the llama.app script on macOS and Linux) with live output. The browser never sends command text, and installs are refused inside Docker.
- **Live queue.** Progress, speed, total throughput, pause/resume and priority controls in the Downloads tab.

## Quick start (recommended: run on your computer)

Requirements: Bun 1.4 or newer.

```bash
bun install
bun run start
```

Open <http://127.0.0.1:8080>. If port 8080 is in use, start with `PORT=8081 bun run start`.

The app runs on your machine and serves the browser UI itself. It can see files anywhere: the folder picker can open any drive or folder (for example `C:/` on Windows, or `/` on Linux and macOS). Downloads, harness checks and host commands use the real paths. It also reads your real RAM, CPU, GPU and disk. If Ollama runs on your computer, Hydra uses `http://127.0.0.1:11434`; set `HYDRA_OLLAMA_URL` to use another address. Chat looks for llama.cpp or another OpenAI-compatible server at `http://127.0.0.1:8081`; change it in **Chat → Server settings** or set `HYDRA_LLAMACPP_URL`. Stop the app with Ctrl+C.

## Quick start (Docker, optional)

Run the same app in Docker when you want a container. A container sees only the folders you mount (see [How folders work in Docker](#how-folders-work-in-docker)), so use the direct run above if you need files anywhere on your machine.

Requirements: Docker with Compose v2 or newer.

```bash
cp .env.example .env
docker compose up -d --build
```

To include the bundled Ollama server (pulls obey the total bandwidth limit):

```bash
docker compose --profile ollama up -d --build
```

Open <http://127.0.0.1:8080>.

- **Chat** tab: pick a local model and chat. Each chat remembers its own model. This is the default tab.
- **Models** tab: see suggested models for your machine, browse or search Hugging Face and ModelScope, open a model, pick the files and press Download.
- **Downloads** tab: pull Ollama models, watch the queue and set bandwidth limits, priority and parallel downloads.
- **Folders** tab: set the download folder for each provider, and see which harnesses can use each downloaded model.
- **Install** tab: install Ollama, llama.cpp, LM Studio or Jan with GUI, command line or winget. In Docker, copy the commands and run them on your computer.
- **System** tab: check what the container can see, and enter your real GPU / RAM if it cannot.

Stop it with `docker compose down`. Your files and settings stay in `./hydra-data` (or the folder you set as `HYDRA_DATA_DIR`).

### How folders work in Docker

The host folder `${HYDRA_DATA_DIR:-./hydra-data}` is mounted at `/data` inside the container. It holds:

```
hydra-data/
  config.json          settings, including the folder for each provider
  chats.json           saved chats and each chat's last provider and model
  huggingface/         default folder for Hugging Face downloads
  ollama/              default folder for Ollama models (/data/ollama in Compose)
  llamacpp/            default folder for llama.cpp files
  modelscope/          default folder for ModelScope downloads
```

Because a container has its own file system, the UI shows two paths for every folder:

| Shown in the UI | Meaning |
|---|---|
| Folder in app | The path inside the container, for example `/data/huggingface` |
| On your host | The real path on your machine, for example `C:\Users\you\hydra-data\huggingface` |

The host path comes from `HYDRA_MOUNTS`. Pairs are `containerPath=hostPath`, separated by `;`:

```bash
# Linux / macOS
HYDRA_MOUNTS=/data=/home/you/hydra-data

# Windows
HYDRA_MOUNTS=/data=C:\Users\you\hydra-data

# Several mounts (for example your existing Ollama models too)
HYDRA_MOUNTS=/data=/home/you/hydra-data;/ollama=/home/you/.ollama/models
```

To use extra mounts, add them to the `volumes:` list in `compose.yaml` and to `HYDRA_MOUNTS` in `.env`.

> Files saved in a folder that is **not** inside a mount are marked *temporary*. They are lost when the container is rebuilt or removed.

## Downloading a model

1. Open **Models**. The top of the page suggests models that fit this machine. Press **Download** on one, or use the model browser below.
2. Pick the provider with the switch in the header (**Hugging Face** or **ModelScope**). The browser opens on popular models. Change the sort order, press **Load more** for more models, or type a search such as `qwen3 gguf` and press **Search**. Pick a result with *View files*. The note under the search row shows the lookup limit for that provider.
3. Tick the files you want. When a repo has one main GGUF file it is preselected; when it has several, `Q4_K_M` is preselected. Tick *Priority download* if this one should go first and faster.
4. Press **Download selected**. The app switches to **Downloads**, where you can watch speed and progress and pause, resume, cancel or retry.
5. Set limits in **Downloads → Bandwidth and parallelism**: Total MB/s, Per download MB/s, Priority MB/s (defaults to 2× per-download until you change it) and Parallel downloads (1–10). Limit changes apply to running downloads.

Gated models need a Hugging Face token. Accept the model licence on huggingface.co, then save a token under the search box in **Models**. Private or restricted ModelScope models use a ModelScope access token saved in the same place after switching the provider to **ModelScope**. Tokens are kept in your local `config.json`; API responses never return them in clear text.

## Ollama

The top of the **Downloads** tab shows whether Ollama is reachable. With `docker compose --profile ollama up -d --build`, the app talks to the bundled service at `http://ollama:11434`. Enter a model name such as `qwen3:8b` and press **Pull model**. Ollama stores the model in `/data/ollama` (host: `hydra-data/ollama`). The bundled service sends its download traffic through the app's tunnel, so the total MB/s limit applies. To use an Ollama on your host instead, set `HYDRA_OLLAMA_URL=http://host.docker.internal:11434` in `.env` and start that Ollama with `OLLAMA_HOST=0.0.0.0:11434`; host Ollama pulls do not pass through the tunnel.

## Harness visibility

Open the **Folders** tab and scroll to **Harnesses & model visibility**. Each downloaded GGUF file shows one row per harness:

- **Ready** (visible): the file is where that harness looks, or the harness loads any path (llama.cpp).
- **Setup needed** (action): the file is on your host, but the harness needs one step. Press **Show commands**, pick Windows, macOS or Linux, and copy the commands into a terminal on your host. Examples: `llama-cli -m <file>`, `ollama create` with a Modelfile, or a folder link for LM Studio, Jan, GPT4All or text-generation-webui.
- **Unavailable**: the file is not on the host (temporary in Docker), or the harness cannot use that kind of file (for example a vision projector, `mmproj`).

The check is read-only. Hydra looks at files and folder locations, and checks if Ollama answers at its address. It does not read or change the settings of other apps. Commands use the host path shown on each card. In Docker, a file is on the host only when its folder is inside a host mount; see [How folders work in Docker](#how-folders-work-in-docker).

## Chatting with local models

Open the **Chat** tab (the default tab).

1. Pick a model in the **Model** row. Models are grouped by backend: **Ollama** and **llama.cpp server** (also LM Studio, Jan and vLLM). Embedding-only Ollama models (such as `embeddinggemma` or `nomic-embed-text`) are left out because they cannot chat. Press **Refresh models** after you pull or load a new model.
2. Type a message and press **Enter** (or **Send**). **Shift+Enter** adds a new line. The reply streams into the chat. Press **Stop** to cancel; the text that arrived so far stays in the chat.
3. Press **New chat** to start another conversation. Each chat keeps its own history and remembers the model it used last. When you open an old chat, Hydra picks that model again. Changing the model picker in a chat saves it for that chat right away. A new chat starts with your most recent model; before you have one, Hydra picks a model already loaded in llama.cpp or the smallest Ollama chat model.

Chats are saved on the server in `chats.json` in the data folder. You can rename a chat in its header and delete it from the header or the sidebar.

Backends:

- **Ollama** is found automatically (`http://127.0.0.1:11434`, or `HYDRA_OLLAMA_URL`). Pull models in **Downloads**.
- **llama.cpp** uses `llama-server`, which speaks the OpenAI-compatible API. Start it with `llama-server -m <model.gguf> --port 8081` (port 8081 avoids a clash with Hydra on 8080). The default server URL is `http://127.0.0.1:8081`.
- **LM Studio**: open the Developer tab, load a model, start the server, then set `http://127.0.0.1:1234/v1` in **Chat → Server settings**. **Jan**: turn on the Local API Server and use `http://127.0.0.1:1337/v1`.

Set the server URL under **Server settings** in Chat, or set `HYDRA_LLAMACPP_URL` (it takes priority over the saved value). If a backend is down, the chat says so above the messages and still remembers the chat's model for when it comes back.

## Installing tools

Open the **Install** tab. Each card shows whether the tool is already installed and where it was found, then lists the methods that work on this computer:

- **GUI / download** opens the official download page in a new tab.
- **Command line** shows the install command with a **Copy** button. On Windows the PowerShell methods also have **Run install**.
- **winget** (Windows only) installs with the Windows Package Manager. Package IDs: `Ollama.Ollama`, `ggml.llamacpp`, `ElementLabs.LMStudio`, `Jan.Jan`.

**Run install** asks for confirmation, then starts the fixed command and shows its output under the card. The output stays on screen when the job ends, and the installed badges refresh. Press **Hide output** to remove a finished log. Hydra allows one running install per tool.

Notes:

- Ollama: on Windows, both winget and the PowerShell script install for your user; winget may show a UAC prompt. On macOS and Linux the shell script can ask for your password, so it is copy-only.
- llama.cpp: on Windows use winget (Vulkan build, works with NVIDIA, AMD and Intel GPUs) or the llama.app PowerShell installer. On macOS and Linux the llama.app script installs the tools to `~/.local/bin` without admin rights; Homebrew is shown as a copy-only option.
- LM Studio and Jan: install the desktop app here, then turn on its local server and set the URL in **Chat → Server settings** (see the hint on each card).
- In Docker the tab is copy-only: a container cannot install software on your computer. Open Hydra directly on your computer to use **Run install**.
- Commands come only from Hydra's fixed catalog. The browser cannot send its own command text.

## ModelScope

In **Models**, use the provider switch (Hugging Face | ModelScope) to search modelscope.cn. ModelScope search uses the ModelScope site search endpoint, so the search text works. The GGUF filter also removes non-GGUF results in Hydra. ModelScope files download to `<ModelScope folder>/<org>/<name>/...` with the same sidecar, SHA-256 check, resume and bandwidth limits as Hugging Face. The default branch is `master`.

## Suggestions

The **Suggested for your machine** section scores a curated catalog of GGUF models against your usable memory and free disk:

- Usable memory is the VRAM of a GPU with a real backend (manual or measured). Without one, it is total RAM.
- Needed memory is file size × 1.1 (context and overhead).
- **Great**: uses 60% or less of usable memory. **Fits**: 90% or less. **Tight**: 100% or less. **Too large**: more than 100%, or not enough free disk.

Change hardware values in **System** (manual details) and the suggestions update. The catalog uses Hugging Face repos; the Download button queues the model files through the Hugging Face provider.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `HYDRA_PORT` | `8080` | Port on `127.0.0.1` for the browser UI |
| `HYDRA_DATA_DIR` (Compose) | `./hydra-data` | Host folder mounted at `/data` |
| `HYDRA_HOST_OS` | empty | Host OS name shown in the System panel, for example `Windows 11` |
| `HYDRA_MOUNTS` | compose default | Host path mapping shown in the UI and used in host commands |
| `HYDRA_OLLAMA_URL` | `http://ollama:11434` (Compose) | Ollama address the app uses. Set `http://host.docker.internal:11434` to use an Ollama on your host |
| `HYDRA_LLAMACPP_URL` | `http://127.0.0.1:8081` (`http://host.docker.internal:8081` in Docker) | OpenAI-compatible chat server (llama.cpp, LM Studio, Jan). Overrides the URL saved under Chat → Server settings |
| `HYDRA_TUNNEL_PORT` | `8888` (Compose) | Local tunnel port for Ollama pulls. Not published to the host |
| `HYDRA_HF_BASE_URL` | `https://huggingface.co` | Hugging Face base URL. Test/dev override only (the test suite points it at a local mock server) |
| `HYDRA_MODELSCOPE_BASE_URL` | `https://modelscope.cn` | ModelScope base URL. Test/dev override only (the test suite points it at a local mock server) |
| `HYDRA_HF_LOOKUPS_PER_MIN` | `30` | Max Hugging Face lookups per minute (burst 10). Extra lookups wait, then get HTTP 429 |
| `HYDRA_MODELSCOPE_LOOKUPS_PER_MIN` | `20` | Max ModelScope lookups per minute (burst 8). Extra lookups wait, then get HTTP 429 |
| `HYDRA_DATA_DIR` (app) | `./hydra-data` | Data folder inside the app. Compose sets it to `/data` |
| `HOST` / `PORT` (app) | `127.0.0.1` / `8080` | Listen address. Compose sets `HOST=0.0.0.0` inside the container |

Compose passes `HYDRA_HF_LOOKUPS_PER_MIN`, `HYDRA_MODELSCOPE_LOOKUPS_PER_MIN` and `HYDRA_LLAMACPP_URL` from `.env` (defaults 30, 20 and empty).

Provider folders, bandwidth limits, priority rate, parallel download count, saved tokens, the saved llama.cpp chat server URL and manual hardware details are saved in `config.json` in the data folder. Chats are saved in `chats.json` in the same folder.

> **Windows tip:** in `.env`, use forward slashes (`C:/Users/you/hydra-data`) or double backslashes. An absolute `HYDRA_DATA_DIR` makes the host paths shown in the UI directly usable in a terminal.
>
> **Git Bash note:** put `HYDRA_MOUNTS` in `.env`, not inline on the command line. Git Bash rewrites values that start with `/` (like `/data=C:/...`) into Windows paths, so the container would see no mounts and mark every folder temporary.

## System awareness in Docker

When you run the app directly on your computer, Hydra reads the real CPU, memory, GPU and disk. In Docker, a container sees only part of the machine. Hydra handles this in two ways:

1. **Measured values.** CPU count and memory respect container limits (cgroups). The disk card uses the mounted data volume. An NVIDIA GPU is detected only when the container is given one (`nvidia-smi`), for example with Docker Desktop's GPU support or the NVIDIA Container Toolkit.
2. **Manual details.** In the System panel, turn on *Use manual details* and enter GPU name, VRAM, GPU backend (CUDA, ROCm, Metal, Vulkan, CPU), host RAM and host OS. Manual values replace the measured ones and are marked *manual* in the UI. Model suggestions use these values.

## Development

Requirements: Bun 1.4 or newer.

```bash
bun install
bun run dev         # http://127.0.0.1:8080, data in ./hydra-data
bun test            # unit and API tests
bun run typecheck   # strict TypeScript check
```

Run the app in Docker during development:

```bash
HYDRA_PORT=18080 HYDRA_DATA_DIR=./hydra-data-test docker compose -p hydra-dev up -d --build
docker compose -p hydra-dev down
```

## API overview

All API routes are JSON under `/api`. Errors look like `{ "error": "message" }`. A lookup rate limit answer is HTTP 429 with a `Retry-After` header and `{ "error": "...", "retryAfterSeconds": 30 }`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Health check used by Docker |
| GET | `/api/config` | Full settings |
| PATCH | `/api/config` | Update `limits`, `maxParallel`, `systemOverrides` |
| GET | `/api/system` | CPU, RAM, GPU, disk, runtime, overrides |
| GET | `/api/folders` | Current folders, defaults, host paths, mounts |
| PUT | `/api/folders/:provider` | Set a provider folder (`{ "path": "/abs/path" }`) |
| POST | `/api/folders/:provider/reset` | Reset a provider folder to its default |
| GET | `/api/fs/list?path=` | List subfolders for the folder picker |
| GET | `/api/huggingface/search?q=&gguf=1&limit=20&sort=downloads&cursor=` | Browse (empty `q`) or search Hugging Face models; returns `models` and `nextCursor` |
| GET | `/api/huggingface/model?repo=org/name` | Files, sizes, SHA-256, licence, target folder. Add `refresh=1` to skip the lookup cache |
| POST | `/api/huggingface/downloads` | Queue files: `{ repo, revision?, files: [], priority? }` |
| GET / PUT / DELETE | `/api/providers/huggingface/token` | Check, save or remove a Hugging Face token (masked) |
| GET | `/api/modelscope/search?q=&gguf=1&limit=20&page=1` | Browse (empty `q`) or search ModelScope models; returns `models`, `page`, `total`, `hasMore` |
| GET | `/api/modelscope/model?repo=org/name` | Files, sizes, SHA-256, licence, target folder. Add `refresh=1` to skip the lookup cache |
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
| GET | `/api/harness` | Harness list, host OS, scanned models and visibility with host commands |
| GET | `/api/chat/models` | Models from Ollama and the OpenAI-compatible chat server, with reachability per backend |
| PUT | `/api/chat/settings` | Save or reset the llama.cpp / LM Studio / Jan server URL (`{ "llamacppUrl": "..." }`) |
| GET | `/api/chats` | Chat summaries, newest first |
| POST | `/api/chats` | Create a chat (`{ title?, provider?, model? }`) |
| GET | `/api/chats/:id` | One chat with its messages and last used provider/model |
| PATCH | `/api/chats/:id` | Rename a chat or set its provider/model |
| DELETE | `/api/chats/:id` | Delete a chat |
| POST | `/api/chats/:id/messages` | Send a message and stream the reply as NDJSON (`delta`, `done`, `error`) |
| GET | `/api/install` | Tool catalog for this OS with installed detection and GUI/CLI/winget methods |
| POST | `/api/install/run` | Start a fixed install command (`{ "tool", "method" }`) → 202 with a job |
| GET | `/api/install/jobs/:id` | Install job status, exit code and output |
| GET | `/api/downloads` | Queue snapshot: jobs, speeds, counts, limits |
| PATCH | `/api/downloads/:id` | `{ priority? }` or `{ action: "pause" \| "resume" \| "retry" }` |
| DELETE | `/api/downloads/:id` | Cancel an active job or remove a finished one |
| POST | `/api/downloads/clear` | Remove done, failed and cancelled jobs |

`GET /api/config` and `PATCH /api/config` redact stored secrets (a saved token shows as `"set"`). See [docs/CONTRACTS.md](docs/CONTRACTS.md) for request and response shapes and for the UI extension contract.

## Project structure

```
src/server.ts            starts the HTTP server and the optional Ollama tunnel
src/app.ts               request handler (API + static files)
src/router.ts            small route matcher
src/core/config.ts       settings, per-provider folders, atomic save
src/core/mounts.ts       HYDRA_MOUNTS map, host paths, Docker detection
src/system/probe.ts      CPU, RAM, GPU, disk, cgroup, manual overrides
src/system/recommend.ts  model catalog and fit scores for suggestions
src/engine/limiter.ts    token buckets: total, per-download and priority rates
src/engine/file.ts       resumable download (.part, Range, SHA-256, retries)
src/engine/queue.ts      job queue: priority, parallel slots, pause/resume, state
src/engine/sidecar.ts    hydra-model.json metadata next to downloaded models
src/engine/ollama-pulls.ts  in-memory Ollama pull tracker (progress, speed, abort)
src/engine/tunnel.ts     local CONNECT tunnel so Ollama pulls obey the total limit
src/harness/scan.ts      read-only scan of provider folders for GGUF files and sidecars
src/harness/harnesses.ts harness rules, visibility states and host commands
src/providers/           huggingface.ts, modelscope.ts, ollama.ts (official APIs), lookup.ts (rate limit and cache)
src/chat/                chat store (chats.json, per-chat model memory) and chat backends (Ollama, OpenAI-compatible)
src/install/             install catalog (tools, OS methods, fixed commands), installed detection and job runner
src/routes/              API route modules (health, config, system, folders, huggingface, modelscope, lookups, suggestions, ollama, harness, downloads, chat, install)
ui/                      browser UI: plain ES modules (chat, install, models, suggestions, downloads, ollama, harness, folders, system)
tests/                   bun:test unit and API tests
Dockerfile, compose.yaml container image and local stack
```

## Security

This app is meant for local use. It has no login and binds to `127.0.0.1` by default. Do not expose it to the internet. See [SECURITY.md](SECURITY.md).

## Contributing

Ideas, bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
