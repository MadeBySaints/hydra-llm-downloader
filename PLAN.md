# Hydra LLM Studio: Plan

## Goal

A local app that downloads LLMs from safe sources, enforces bandwidth limits, remembers a download folder per provider, suggests models that fit the machine, and checks that model harnesses can find what was downloaded. It runs on your computer (Windows installer or standalone exe, or Bun) or in Docker with a browser UI on `127.0.0.1:18765`. The repo is meant to become an open source project.

**Version 0.2.0** adds the Hydra LLM Studio name, a Windows installer and exe build, a chat tab with per-chat model settings, estimates, scoped workspaces and compaction, the Start llama-server button, an online Ollama library browser, a local model library with space stats and safe deletes, all-disk space details, a local-only request guard, and backup/restore. See [README.md](README.md) and [docs/SETUP.md](docs/SETUP.md).

## Rules for sources

- Official HTTPS sources only. No torrents, no unknown mirrors.
- Show the licence before download. Verify SHA-256 when the source gives one.
- Tokens stay out of logs and out of the repo.

## Providers and default folders

| Provider | How models are fetched | Default folder (in container) | Host default | Override |
|---|---|---|---|---|
| Hugging Face | HTTPS from `huggingface.co` (single GGUF or full repo) | `/data/huggingface` | `~/.cache/huggingface/hub` | our per-provider folder setting |
| Ollama | Local Ollama API (`/api/tags`, `/api/pull`, `/api/delete`) | `/data/ollama` | `%USERPROFILE%\.ollama\models`, Linux service `/usr/share/ollama/.ollama/models` | app-managed Ollama server with `OLLAMA_MODELS` |
| llama.cpp | Loads GGUF files by path / shares HF cache | `/data/llamacpp` | HF cache for `-hf`; `LLAMA_CACHE` for `--model-url` | per-provider folder; `-m <path>` or `LLAMA_CACHE` |
| ModelScope | Official ModelScope API | `/data/modelscope` | chosen folder | per-provider folder setting |

Later (read-only scans of existing folders): LM Studio, Jan, GPT4All, text-generation-webui, vLLM/Transformers.

## Docker design

- One container runs the server, download engine, and web UI. Two-stage image, small runtime, non-root process (entrypoint fixes `/data` ownership, then drops to `bun`).
- `compose.yaml` publishes `127.0.0.1:${HYDRA_PORT:-18765}:18765` only. No login. Never expose to the internet.
- Host folder `${HYDRA_DATA_DIR:-./hydrallmstudio-data}` is mounted at `/data`. It holds `config.json` and one subfolder per provider.
- `HYDRA_MOUNTS` maps container mounts to host paths (for example `/data=/home/me/hydra-data`, pairs separated by `;`). The UI shows the real host path. In Docker, folders outside a mount are marked temporary.
- `HYDRA_HOST_OS` carries the host OS name into the container (optional).
- Read-only root file system, tmpfs `/tmp`, `no-new-privileges`, minimal capabilities for the entrypoint only.
- Health check hits `GET /api/health`.
- Optional compose profile `ollama` runs an Ollama server that shares `/data/ollama` and sends pulls through the app's local throttling tunnel (`HTTPS_PROXY=http://hydra:8888`). A host Ollama can be reached at `host.docker.internal:11434` (mapped via `host-gateway`), with no throttling unless that Ollama has its own limit.

## System awareness

- CPU and RAM: cgroup limits when present, otherwise host values.
- GPU: NVIDIA only when the container gets a GPU (`nvidia-smi`). Typed-in overrides in Settings cover all other cases: GPU name, VRAM, backend, host RAM, host OS. The System panel shows which values are measured and which are manual.
- Fit score: file size x 1.1 (context cache and overhead) against usable memory (VRAM for GPU, RAM for CPU). Labels: Great (<= 60%), Fits (<= 90%), Tight (<= 100%), Too large (> 100% or too little disk).
- Free disk comes from the mounted data folder.

## Download engine

- One job is one file. A model with several files is several jobs.
- Up to N jobs run at once (default 3, range 1-10).
- Resume: write to `<name>.part`, continue with an HTTP Range request, verify SHA-256 at the end, retry with backoff.
- Limits: total MB/s for all jobs, per-download MB/s for each job. Token buckets. "Unlimited" switch. Speeds shown live.
- Priority: each job is normal or priority. Priority jobs start first. When a limit is on, priority jobs get 2x the normal per-download rate by default, in their own limit box the user can change. They draw from the shared total first, so the total limit is never exceeded.
- Ollama pulls go through the local CONNECT tunnel when using the compose `ollama` profile, so limits apply there too.

## Harnesses

- For each downloaded model, show visible or not visible for each harness, and give copy-paste host commands (Windows, macOS, Linux tabs): set an env var, run `llama-cli -m <host path>`, `ollama create` from a GGUF, or a folder junction.
- Do not edit another app's settings without a click. In Docker the app gives commands for the host instead of running them.

## App shape

```
src/server.ts            Bun server, static UI, API router
src/core/config.ts       settings, per-provider folders, atomic save
src/core/mounts.ts       HYDRA_MOUNTS map, host paths, Docker detection
src/system/probe.ts      hardware, cgroup, disk probe
src/system/recommend.ts  fit score and picks
src/engine/              limiter, queue, file download (Range, .part, SHA-256)
src/providers/           huggingface, ollama, llamacpp, modelscope
src/harness/             detect harnesses, visibility checks, host commands
ui/                      browser UI (plain ES modules, no build step, no CDN)
```

## Milestones

- **M0 Foundation**: Dockerfile, compose, server with `/api/health`, config store, mount map, Docker-aware system probe, UI shell with working Folders panel (per-provider folder picker) and System panel (measured values + manual overrides). Open source files (README, LICENSE, SECURITY, CONTRIBUTING, .env.example, CI workflow to GHCR).
- **M1 Engine + Hugging Face**: token-bucket limiter, priority queue, resumable downloads, parallel jobs, HF search/resolve/download (GGUF and full repos, gated repo token, SHA-256 check), Models and Downloads panels.
- **M2 Ollama**: provider via Ollama API (list, pull with progress, remove), compose `ollama` profile, local HTTPS throttling tunnel, per-provider folder wiring.
- **M3 Harnesses + llama.cpp**: detect harnesses, visibility check for downloaded models, host commands per OS, llama.cpp guidance and `ollama create`, Folders & Harnesses panel.
- **M4 ModelScope + suggestions**: ModelScope provider (official API), read-only scans of existing model folders, system-aware suggestions (fit labels), Suggestions UI.

## Workflow (agent team)

- Each milestone is built on its own branch and git worktree under `.worktrees/<name>`.
- Branches: `feat/m0-foundation`, `feat/m1-engine-huggingface`, `feat/m2-ollama`, `feat/m3-harness`, `feat/m4-modelscope-recommend`.
- Agents commit to their branch. They never push, never switch branches in the main checkout, and never edit files outside their worktree.
- An independent reviewer agent verifies each branch (spec, code read, tests, Docker smoke test) and, when it passes, pushes the branch and opens the PR to `main`.
- The lead resolves conflicts and merges PRs one at a time.
- Every branch must keep the root rules: zero runtime dependencies when a Bun built-in does the job, strict TypeScript, tests for new logic, no secrets, no CDN assets, local-only binding by default.
- Agents that need Docker use a unique compose project name and port (for example `-p hydra-m1 -f compose.yaml` with `HYDRA_PORT=18081` and `HYDRA_DATA_DIR=./hydrallmstudio-data-test`) and clean up with `docker compose -p hydra-m1 down -v` when done.

## API conventions

- JSON under `/api`. Errors: `{ "error": "message" }` with proper status.
- `GET /api/health` -> `{ ok, name, version, uptime }`.
- Feature modules add route files under `src/routes/` and register them in the server router table.
- The UI is plain ES modules: `ui/app.js` exposes `window.Hydra` (api helper, panel registry, toast, formatters). Optional panel modules (`ui/models.js`, `ui/downloads.js`, `ui/harness.js`, `ui/suggestions.js`) are loaded if present.
