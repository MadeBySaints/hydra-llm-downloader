# Hydra LLM Downloader

A local, Docker-first app to download LLMs, limit bandwidth, pick a model folder per provider, and make sure your model harnesses (Ollama, llama.cpp, LM Studio, and others) can find the files.

> **Status: M0 foundation.** The Docker setup, config store, folder picker and system panel work today. The download engine, providers, harness checks and model suggestions arrive in the next milestones. See [PLAN.md](PLAN.md).

## Features

Working now (M0):

- **Runs in Docker.** One container serves the app and the browser UI on `127.0.0.1:8080`. Nothing is exposed to the network.
- **One folder per provider, remembered.** Hugging Face, Ollama, llama.cpp and ModelScope each keep their own download folder. Pick it in the UI with a folder browser; it is saved in the config and survives restarts.
- **Host path mapping.** Tell the app where the container's `/data` folder is on your machine, and it shows the real host path. Folders outside a host mount are marked *temporary*.
- **System aware.** Reads CPU, memory and disk from the machine, respects Docker limits (cgroup), detects NVIDIA GPUs when the container has one, and lets you enter GPU, VRAM, RAM and host OS by hand for everything Docker cannot see.

Planned:

| Milestone | What it adds |
|---|---|
| M1 | Download engine: parallel downloads, total and per-download bandwidth limits, priority downloads (2x rate by default), pause/resume, SHA-256 checks. Hugging Face search and download (GGUF file or full repo). |
| M2 | Ollama provider through its API, an optional Ollama service in Compose, and a local throttling tunnel so limits also apply to Ollama pulls. |
| M3 | Harness checks: is a model visible to Ollama, llama.cpp, LM Studio and others? Copy-paste fixes for your host (env vars, `llama-cli -m`, `ollama create`, folder junctions). |
| M4 | ModelScope provider, read-only scans of existing model folders, and model suggestions that fit your hardware. |

## Quick start (Docker)

Requirements: Docker with Compose v2 or newer.

```bash
cp .env.example .env
docker compose up -d --build
```

Open <http://127.0.0.1:8080>.

- **Folders** tab: set the download folder for each provider.
- **System** tab: check what the container can see, and enter your real GPU / RAM if it cannot.

Stop it with `docker compose down`. Your files and settings stay in `./hydra-data` (or the folder you set as `HYDRA_DATA_DIR`).

### How folders work in Docker

The host folder `${HYDRA_DATA_DIR:-./hydra-data}` is mounted at `/data` inside the container. It holds:

```
hydra-data/
  config.json          settings, including the folder for each provider
  huggingface/         default folder for Hugging Face downloads
  ollama/              default folder for Ollama models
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

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `HYDRA_PORT` | `8080` | Port on `127.0.0.1` for the browser UI |
| `HYDRA_DATA_DIR` (Compose) | `./hydra-data` | Host folder mounted at `/data` |
| `HYDRA_HOST_OS` | empty | Host OS name shown in the System panel, for example `Windows 11` |
| `HYDRA_MOUNTS` | compose default | Host path mapping shown in the UI and used in host commands |
| `HYDRA_DATA_DIR` (app) | `./hydra-data` | Data folder inside the app. Compose sets it to `/data` |
| `HOST` / `PORT` (app) | `127.0.0.1` / `8080` | Listen address. Compose sets `HOST=0.0.0.0` inside the container |

Provider folders, bandwidth limits, priority rate, parallel download count and manual hardware details are saved in `config.json` in the data folder.

> **Windows tip:** in `.env`, use forward slashes (`C:/Users/you/hydra-data`) or double backslashes. An absolute `HYDRA_DATA_DIR` makes the host paths shown in the UI directly usable in a terminal.
>
> **Git Bash note:** put `HYDRA_MOUNTS` in `.env`, not inline on the command line. Git Bash rewrites values that start with `/` (like `/data=C:/...`) into Windows paths, so the container would see no mounts and mark every folder temporary.

## System awareness in Docker

A container sees only part of the machine. Hydra handles this in two ways:

1. **Measured values.** CPU count and memory respect container limits (cgroups). The disk card uses the mounted data volume. An NVIDIA GPU is detected only when the container is given one (`nvidia-smi`), for example with Docker Desktop's GPU support or the NVIDIA Container Toolkit.
2. **Manual details.** In the System panel, turn on *Use manual details* and enter GPU name, VRAM, GPU backend (CUDA, ROCm, Metal, Vulkan, CPU), host RAM and host OS. Manual values replace the measured ones and are marked *manual* in the UI. Later milestones use these values for model suggestions.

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

All API routes are JSON under `/api`. Errors look like `{ "error": "message" }`.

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

See [docs/CONTRACTS.md](docs/CONTRACTS.md) for request and response shapes and for the UI extension contract.

## Project structure

```
src/server.ts            starts the HTTP server
src/app.ts               request handler (API + static files)
src/router.ts            small route matcher
src/core/config.ts       settings, per-provider folders, atomic save
src/core/mounts.ts       HYDRA_MOUNTS map, host paths, Docker detection
src/system/probe.ts      CPU, RAM, GPU, disk, cgroup, manual overrides
src/routes/              API route modules (health, config, system, folders)
ui/                      browser UI: plain ES modules, no build step, no CDN
tests/                   bun:test unit and API tests
Dockerfile, compose.yaml container image and local stack
```

## Security

This app is meant for local use. It has no login and binds to `127.0.0.1` by default. Do not expose it to the internet. See [SECURITY.md](SECURITY.md).

## Contributing

Ideas, bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
