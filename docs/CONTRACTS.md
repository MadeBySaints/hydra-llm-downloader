# Contracts for later milestones

This file describes what M0 provides and how M1-M4 plug into it. Keep these contracts stable; add new fields instead of changing existing ones.

## 1. Runtime and layout

- Bun + TypeScript, no runtime npm dependencies. Dev dependencies: `typescript`, `@types/bun`. Use Bun built-ins (`Bun.file`, `Bun.serve`, `Bun.spawn`, `fetch`, `node:*`) before adding anything.
- Server: `src/server.ts` starts `Bun.serve` with `fetch: createApp()` (`src/app.ts`). Requests under `/api` go to `handleRoute(routes, req, url)` (`src/router.ts`). Everything else is served from `ui/` by `src/static.ts`.
- `ui/` is served as-is. No bundler, no CDN, no external fonts or images.
- CSP on HTML: `script-src 'self'`, `style-src 'self' 'unsafe-inline'`, `img-src 'self' data:`, `connect-src 'self'`. Inline `<script>` and inline event handlers (`onclick=`) do not run. Attach listeners with `addEventListener`.
- Paths: stored folder paths are absolute with forward slashes on every OS (`C:/Users/me/data`, `/data/ollama`). Use `config.ts` helpers instead of building paths by hand.
- GB means GiB (1024^3 bytes) everywhere for RAM, VRAM and disk. MB/s limits are decimal (1,000,000 bytes per second) inside the engine; the UI shows "MB/s".

## 2. Environment variables

| Variable | Read by | Meaning |
|---|---|---|
| `PORT` | server | listen port, default 8080 |
| `HOST` | server | listen address, default `127.0.0.1` (Docker sets `0.0.0.0`) |
| `HYDRA_DATA_DIR` | config | data folder, default `./hydra-data` (Docker sets `/data`) |
| `HYDRA_MOUNTS` | mounts | host path map, `containerPath=hostPath` pairs separated by `;` or newline |
| `HYDRA_IN_DOCKER` | mounts | `1`/`true` forces Docker mode, `0`/`false` forces local mode |
| `HYDRA_HOST_OS` | mounts | host OS name shown in the UI |

Docker Compose passes `HYDRA_DATA_DIR`, `HYDRA_MOUNTS` and `HYDRA_HOST_OS`. A later milestone (M2) will add Ollama-related variables; document them here when you add them.

## 3. API conventions

- JSON only, under `/api`. Success: the object itself. Errors: `{ "error": "message" }` with status 400 (bad input), 404 (not found), 405 (wrong method), 500 (unexpected). Use `json()`, `errorJson()`, `readJsonBody()` and `HttpError` from `src/routes/base.ts`.
- `ConfigError` thrown by config functions is mapped to 400 automatically by the router.
- Request bodies are limited to 1 MB.
- Every response is `Cache-Control: no-store`.

### Adding routes in M1-M4

1. Create `src/routes/<feature>.ts`:

   ```ts
   import { json, type Route } from "./base.ts";

   export const featureRoutes: Route[] = [
     { method: "GET", path: "/api/feature/:id", handler: async ({ params }) => json({ id: params.id }) },
   ];
   ```

2. Spread it in `src/routes/index.ts`:

   ```ts
   import { featureRoutes } from "./feature.ts";
   export const routes: Route[] = [...healthRoutes, ..., ...featureRoutes];
   ```

3. Keep all feature logic in `src/<area>/` modules, not in the route file. Route handlers may be `async`.

### M0 routes (stable)

`GET /api/health`

```json
{ "ok": true, "name": "hydra-llm-downloader", "version": "0.1.0", "uptime": 12.34 }
```

`GET /api/config` returns the full config (see section 4).

`PATCH /api/config` accepts a partial object with any of `limits`, `maxParallel`, `systemOverrides`. Unknown top-level keys are rejected with 400. Returns the full updated config. Folders are not changed here; use the folder routes.

`GET /api/system`

```json
{
  "inDocker": true,
  "hostOS": "Windows 11",
  "os": "linux",
  "arch": "x64",
  "cpu": { "model": "AMD Ryzen 9 5900X 12-Core Processor", "cores": 6, "cgroupLimited": true },
  "ram": { "totalGB": 8, "cgroupLimited": true, "source": "cgroup" },
  "gpus": [{ "name": "NVIDIA GeForce RTX 4070", "vramGB": 12, "backend": "cuda", "source": "measured" }],
  "disk": { "path": "/data", "freeGB": 412.5, "totalGB": 1863.0 },
  "overridesApplied": [],
  "dataDir": "/data",
  "configPath": "/data/config.json"
}
```

- `ram.source` and `gpu.source` are `"manual"` when taken from `systemOverrides`.
- `overridesApplied` lists `"gpu"`, `"ram"`, `"hostOS"` when the matching override is active.
- `disk` is measured on `getDataDir()`.
- `hostOS` is `""` in Docker when neither `HYDRA_HOST_OS` nor a manual override is set.

`GET /api/folders`

```json
{
  "inDocker": true,
  "hostOS": "Windows 11",
  "dataDir": "/data",
  "mounts": [{ "containerPath": "/data", "hostPath": "C:\\Users\\you\\hydra-data" }],
  "roots": ["/data", "/data/ollama-mount"],
  "providers": [
    {
      "provider": "huggingface",
      "label": "Hugging Face",
      "path": "/data/huggingface",
      "defaultPath": "/data/huggingface",
      "hostPath": "C:\\Users\\you\\hydra-data\\huggingface",
      "persistent": true,
      "mount": "/data",
      "exists": true,
      "isDefault": true
    }
  ]
}
```

`providers` is always in this order: `huggingface`, `ollama`, `llamacpp`, `modelscope`.

Outside Docker (local mode), `inDocker` is `false`, `hostPath` equals `path`, every folder is `persistent`, and `roots` lists the existing drive roots and the home folder before the data dir. In Docker, `roots` lists the data dir and configured mounts.

`PUT /api/folders/:provider` with `{ "path": "/abs/folder" }`

- Validates the path (absolute, no `..`), creates the folder (`mkdir -p`), checks it is a writable directory, saves the config.
- Returns `{ "folder": <FolderInfo> }` (same shape as one item of `providers`).
- 400 on bad path / not writable / not a folder; 404 on unknown provider.

`POST /api/folders/:provider/reset` returns `{ "folder": <FolderInfo> }` with the default path.

`GET /api/fs/list?path=<absolute folder>`

- No `path` = `getDataDir()`.
- 404 when the folder does not exist, 400 when the path is invalid or not a folder.

```json
{
  "path": "/data",
  "parent": "/",
  "roots": ["/data", "/data/ollama-mount"],
  "entries": [{ "name": "huggingface", "path": "/data/huggingface", "persistent": true, "writable": true }],
  "truncated": false
}
```

- `entries`: subfolders only (symlinks that point to folders are included), sorted case-insensitively, at most 1000. Symlinked folders may not be allowed as download targets, so resolve them before saving if needed.
- `roots`: starts with existing drive roots and the home folder outside Docker, then the data dir and container paths of configured mounts, existing ones only.
- `parent`: `null` at a root, otherwise the parent folder path.

## 4. Config contract (`src/core/config.ts`)

```ts
export type ProviderId = "huggingface" | "ollama" | "llamacpp" | "modelscope";

export interface Limits {
  unlimited: boolean;        // default true
  totalMBps: number;         // default 10   (all jobs together)
  perDownloadMBps: number;   // default 5    (each normal job)
  priorityMBps: number;      // default 10   (each priority job; 2x perDownloadMBps)
}

export interface SystemOverrides {
  enabled: boolean;          // default false
  gpuName: string;           // "" = not set
  vramGB: number;            // 0 = not set
  backend: "cuda" | "rocm" | "metal" | "vulkan" | "cpu" | "";
  hostRamGB: number;         // 0 = not set
  hostOS: string;            // "" = not set
}

export interface AppConfig {
  folders: Record<ProviderId, string>;   // defaults: <DATA_DIR>/<provider>
  limits: Limits;
  maxParallel: number;                   // default 3, whole number 1..10
  systemOverrides: SystemOverrides;
  providerOptions: Record<string, unknown>; // free-form per-provider data, e.g. tokens
}
```

Exported functions and classes:

- `getConfig()`: cached config for the current `HYDRA_DATA_DIR` (reloads if the path changed).
- `loadConfig()`: force reload from disk. Missing file = defaults. Broken JSON is renamed to `config.json.corrupt-<timestamp>` and defaults are used. Invalid fields fall back to defaults field by field.
- `updateConfig(patch)`: validate with `applyConfigPatch`, save atomically (temp file + rename), update cache, return the new config.
- `setProviderFolder(provider, path)` / `resetProviderFolder(provider)`: validate and persist. They do not create folders.
- `getDataDir()`, `getConfigPath()`, `getDefaultProviderFolder(provider)`, `defaultConfig()`, `resetConfigCache()` (tests).
- `normalizeFolderPath(input)`: validates and normalizes a folder path; throws `ConfigError`.
- `assertProviderId(value)` / `isProviderId(value)`.
- Pure validators: `applyLimitsPatch(current, patch)`, `applySystemOverridesPatch(current, patch)`, `applyConfigPatch(current, patch)`, `sanitizeStoredConfig(raw, dataDir)`.

Rules to keep:

- **Priority 2x rule.** When `perDownloadMBps` changes and the old `priorityMBps` was exactly `2 * old perDownloadMBps`, `priorityMBps` becomes `2 * new perDownloadMBps`. If the patch also sets `priorityMBps`, or the user had changed priority away from 2x, priority keeps its value. Effective rates for the engine: when `limits.unlimited` is true, ignore all rates. Otherwise a normal job is capped by `min(perDownloadMBps, totalMBps)` and a priority job by `min(priorityMBps, totalMBps)`; the total across all running jobs never exceeds `totalMBps`. Priority jobs get tokens first.
- `providerOptions` is intentionally not patchable through `PATCH /api/config`. Add a dedicated route for tokens (for example `PUT /api/providers/huggingface/token`) and never log the value or return it unmasked.
- Do not store large job lists in `config.json`. Engine state (queue, partial downloads) must live in separate files under the data dir.

## 5. Mount contract (`src/core/mounts.ts`)

- `parseMounts(raw)` / `getMounts()`: `Mount[] = { containerPath, hostPath }[]`, first entry wins for duplicate container paths, `/` and paths with `..` are ignored.
- `toHostPath(containerPath, mounts?)`: longest matching mount prefix; `null` when no match. Handles Linux and Windows host styles.
- `describeFolder(folderPath, { inDocker?, mounts? }?)` returns `{ path, hostPath, persistent, mount }`. Outside Docker every local folder is persistent and its own host path. In Docker only paths inside a mount are persistent.
- `isInDocker()`, `getHostOS()`, `detectLocalOS()`, `joinHostPath(base, suffix)`, `normalizeContainerPath(path)`.
- Any new folder the app creates for a provider must be inside a mount when running in Docker, or the UI will warn that it is temporary. The default provider folders are always inside `/data`.

## 6. Probe contract (`src/system/probe.ts`)

- `probeSystem(config?)`: async, returns `SystemInfo` plus (through `/api/system`) `dataDir` and `configPath`.
- Measurement: cgroup v2 with v1 fallback; use cgroup CPU cores only when lower than host cores; use cgroup memory only when lower than host RAM and at least 64 MiB; GPU via `nvidia-smi` with a 2.5 s timeout; disk via `statfsSync` on the data dir (or nearest existing parent).
- `applyOverrides(measured, overrides)`: pure. Enabled + (`gpuName` or `vramGB > 0`) replaces all GPUs with one manual GPU (name defaults to `"Manual GPU"`, backend defaults to `"cpu"`); `hostRamGB > 0` replaces RAM (source `"manual"`, `cgroupLimited: false`); `hostOS` replaces the host OS string. Returns a copy, never mutates input.
- Pure parsers exported for tests: `parseCpuMax`, `parseCpuV1`, `parseMemoryMax`, `parseNvidiaSmi`.
- M4 recommendation code should consume `SystemInfo`: usable memory = manual or measured GPU VRAM when a GPU is present (backend not `cpu`), else RAM. Fit rule (from PLAN.md): `size * 1.1` vs usable memory; Great <= 60%, Fits <= 90%, Tight <= 100%, Too large > 100% or free disk too small.

## 7. UI extension contract

### Loading

`ui/index.html` loads only `/app.js` (an ES module). `ui/app.js` then:

1. mounts the built-in panels: `ui/folders.js` into `#folders-root`, `ui/system.js` into `#system-root`;
2. probes optional modules with `HEAD ./<name>.js` and, when the file exists, imports it and calls `mount(rootElement, window.Hydra)`;
3. activates the tab from the URL hash (default `models`) and calls the registered `onShow` hook for that panel.

| Optional module | Root element | Panel | Typical owner |
|---|---|---|---|
| `ui/models.js` | `#models-root` | Models | M1 (search + download UI), later extended by M4 |
| `ui/downloads.js` | `#downloads-root` | Downloads | M1 (queue, limits, priority controls) |
| `ui/suggestions.js` | `#suggestions-root` | Models (above `#models-root`) | M4 |
| `ui/harness.js` | `#harness-root` | Folders (below the folder cards) | M3 |

Rules:

- Export `async function mount(root, hydra)` (or `export function mount`). Replace `root.innerHTML` to take over the placeholder. Do not edit `index.html`, `app.js`, `folders.js` or `system.js` unless the contract truly cannot do the job; if you must, keep existing ids and hooks.
- A module may call `hydra.registerPanel("models", { onShow })` or `hydra.registerPanel("downloads", { onShow })` to refresh when its tab is shown. Only one hook per panel id; the last registration wins.
- `ui/harness.js` mounts once at startup in the Folders panel. It does not get a tab of its own. It can register `onShow` for `"folders"` only if it coordinates with folders.js (not recommended); instead refresh its own data after its actions and listen to config changes.
- Escape every dynamic string: use ``hydra.escapeHtml(value)`` inside template literals. Never put untrusted text into `innerHTML` without escaping.
- No inline scripts or inline event handlers. Use `addEventListener` or event delegation on your root element.
- Do not use external URLs (fonts, icons, libraries). Inline SVG is fine.
- The app is a single long-lived page. Poll with `setInterval` only while a job is running and clear timers when idle. Avoid leaking document-level listeners.

### `window.Hydra`

```ts
interface Hydra {
  api(path: string, options?: { method?: string; body?: unknown; headers?: Record<string, string>; signal?: AbortSignal }): Promise<any>;
  toast(message: string, kind?: "info" | "success" | "error"): void;
  escapeHtml(value: unknown): string;
  formatBytes(bytes: number, digits?: number): string;   // "1.5 GB"
  formatGB(value: number): string;                       // "12 GB"
  formatMBps(value: number): string;                     // "5 MB/s"
  formatNumber(value: number): string;                   // "1,234"
  getConfig(force?: boolean): Promise<AppConfig>;        // cached GET /api/config
  updateConfig(patch: object): Promise<AppConfig>;       // PATCH /api/config, updates cache, notifies listeners
  onConfigChange(listener: (config: AppConfig) => void): () => void;
  registerPanel(id: "models" | "downloads" | "folders" | "system", hooks: { onShow?: (panel: HTMLElement | null) => unknown }): void;
  getPanelElement(id: string): HTMLElement | null;
  setConfigCache(config: AppConfig): void;               // update the cache without a request
}
```

- `api` throws `Error` with the server's `error` message on non-2xx responses, and a friendly message when the server cannot be reached. `body` objects are sent as JSON automatically.
- Use `hydra.updateConfig` for limit changes so other panels (Downloads, System) stay in sync through `onConfigChange`.
- Downloads UI (M1) owns the limits form; `system.js` owns `systemOverrides`.

### Shared CSS (ui/styles.css)

Use these classes so new panels match the existing look. Variables live in `:root` (`--bg`, `--bg-soft`, `--surface`, `--surface-2`, `--surface-3`, `--border`, `--border-strong`, `--text`, `--text-soft`, `--muted`, `--accent`, `--accent-strong`, `--accent-ink`, `--info`, `--ok`, `--warn`, `--danger`, `--violet`, `--radius`, `--radius-sm`, `--shadow`, `--font`, `--mono`).

| Group | Classes |
|---|---|
| Layout | `panel-head`, `card-grid`, `card`, `card-head`, `card-title`, `card-actions`, `row`, `grow`, `muted`, `small`, `empty-state`, `loading` |
| Notices | `notice`, `notice-info`, `notice-error`, `notice-success`, `notice-warn`, `notice-actions` |
| Badges | `badge`, `badge-ok`, `badge-info`, `badge-warn`, `badge-danger`, `badge-manual`, `badge-muted` |
| Buttons | `btn`, `btn-primary`, `btn-ghost`, `btn-danger`, `btn-small`, `icon-btn` |
| Forms | `field` (label + control), `form-grid`, `field-wide`, `form-actions`, `form-error`, `switch`, `chip`, `path-input-row`, `root-chips` |
| Data display | `kv` / `dt` / `dd`, `path-value` (code chip), `stat-grid`, `stat-card`, `stat-label`, `stat-value`, `stat-value-small`, `stat-meta`, `gpu-row` |
| Lists | `dir-list`, `dir-item`, `dir-name`, `dir-icon` |
| Feedback | `toast-root`, `toast`, `toast-success`, `toast-error` (created by `hydra.toast`) |
| Modal | `modal-backdrop`, `modal`, `modal-header`, `eyebrow`, `modal-body`, `modal-footer`, `modal-note`, `modal-actions` |
| Provider dots | `provider-dot` + `provider-huggingface`, `provider-ollama`, `provider-llamacpp`, `provider-modelscope` |

Inputs (`input[type=text|number|password|search]`, `select`, `textarea`) are styled globally. Use `.field > span` for labels. Add new CSS at the end of `ui/styles.css` with a comment header for your feature; do not rename existing classes.

### Suggested shapes for later features

- `GET /api/limits` is not needed: limits live in `/api/config` (`limits`, `maxParallel`).
- Engine events for the Downloads panel: use Server-Sent Events at `GET /api/downloads/events` or poll `GET /api/downloads`; keep JSON objects stable and additive.
- Job shape (suggested): `{ id, provider, model, file, url, priority, status: "queued"|"running"|"paused"|"done"|"error", bytesDone, bytesTotal, speedBps, error?, targetPath }`.
- Provider adapter inputs: folder from `getConfig().folders[provider]`, optional token from `getConfig().providerOptions`, target must pass `describeFolder(...).persistent` check (warn or refuse when temporary in Docker).
- A download must write to `<final>.part`, resume with `Range`, and verify SHA-256 when the provider gives a digest. Do not overwrite an existing complete file unless the user asks.

## 8. Docker/dev conventions for agents

- One compose project per agent: `HYDRA_PORT=1808X HYDRA_DATA_DIR=./hydra-data-test docker compose -p hydra-mX up -d --build`, then `docker compose -p hydra-mX down` when done. Never use the default `8080` port for tests.
- Docker image build runs `bun run typecheck`; keep it green. The app runs as non-root `bun`; `/data` and `/tmp` are the only writable places. `HOME=/tmp`.
- The compose service has `read_only: true`. Do not write inside `/app` at runtime. Anything you persist belongs under `getDataDir()`.
- When M2 adds the Ollama service profile, give it a shared volume on `/data/ollama`, `OLLAMA_MODELS=/data/ollama`, and (for throttled pulls) `HTTPS_PROXY=http://hydra:8888` pointing at the app's tunnel. Do not publish Ollama's port beyond `127.0.0.1`.
- Tests: `bun test` must stay fast and offline. Use temp dirs via `HYDRA_DATA_DIR` and `Bun.serve({ port: 0 })`. Reset module state with `resetConfigCache()` where needed.
- Commit messages: conventional commits (`feat(m1): ...`). Keep `bun.lock` in sync with `package.json`.

## 9. M1 additions: download engine, downloads API, Hugging Face

### Engine (`src/engine/`)

- `limiter.ts`: `MB = 1_000_000`. `TokenBucket` (one per job; the rate is passed on every `take()` so config changes apply to the next chunk; burst = max(rate x 0.1 s, 64 KB)). `PriorityRateLimiter` (shared total budget; priority waiters are served before normal waiters, FIFO within a class; rate comes from a provider function that reads `getConfig().limits`; null = unlimited). Helpers: `jobRatePerSec(limits, priority)` (min of the job rate and the total rate), `totalRatePerSec(limits)`, `DownloadAbortedError`, `sleep(ms, signal)`.
- `file.ts`: `downloadFile(options)` writes `<target>.part`, resumes with `Range`, falls back to a fresh write on HTTP 200, accepts a complete `.part` on HTTP 416, splits large network reads into consume pieces, verifies SHA-256 before renaming (a mismatch removes the part), retries network / 429 / 5xx twice with backoff, keeps the `.part` on abort. Exports `DownloadHttpError` (with `status`, `retryable`), `partPathFor`, `hashFile`.
- `queue.ts`: `DownloadManager` manages jobs. One job = one file. Statuses: `queued | running | paused | done | error | cancelled`. Phase: `downloading | verifying | null`. Job shape:

  ```ts
  interface DownloadJob {
    id: string; provider: string; model: string; file: string; url: string;
    priority: boolean; status: JobStatus;
    bytesDone: number; bytesTotal: number; speedBps: number;
    error: string | null; targetPath: string;
    sha256: string | null; verified: boolean | null; phase: JobPhase | null;
    createdAt: string; updatedAt: string; finishedAt: string | null;
    meta?: { repo?: string; revision?: string; license?: string | null; gated?: boolean | string | null };
  }
  ```

  - Jobs start priority-first then FIFO, at most `config.maxParallel` at a time. Limits and maxParallel are re-read while jobs run. Auth headers are built at request time (`headersForJob(job.provider)`) and never stored on a job or in state files.
  - State is saved atomically to `<DATA_DIR>/downloads.json` (debounced). On restart `running` jobs become `paused` (keeps the `.part`); `queued` jobs start again.
  - Methods: `enqueue(spec)`, `snapshot()` -> `{ jobs, activeCount, totalSpeedBps, counts, limits, maxParallel }`, `setPriority(id, priority)` (queued/running only), `action(id, "pause" | "resume" | "retry")`, `removeOrCancel(id)`, `clearFinished()`, `shutdown()`. Errors: `JobActionError` with `status` 404 / 409 / 400.
  - `getDownloadManager()` returns the API singleton; `resetDownloadManagerForTests()` resets it.
- `sidecar.ts`: when a job with `meta.repo` completes, `<model folder>/hydra-model.json` is created or updated: `{ provider, repo, revision, model, license, gated, files: [{ path, size, sha256, verified }], completedAt, updatedAt }`. `path` is repo-relative. M3 should read this file (and/or scan for `*.gguf`) to list downloaded models. Completed files are never deleted by the manager; cancelling deletes only the `.part`.
- Hugging Face destination: `<config.folders.huggingface>/<repo>/<repo file path>`, for example `/data/huggingface/org/name/sub/model-Q4_K_M.gguf`. Changed through `PUT /api/folders/huggingface`.

### Downloads API

- `GET /api/downloads` -> snapshot above. The UI polls it at about 2 Hz only while a job is queued or running.
- `PATCH /api/downloads/:id` body `{ priority?: boolean, action?: "pause" | "resume" | "retry" }` (one or both keys; unknown keys 400) -> `{ job }`. 404 unknown id; 409 action not allowed in the current status (for example priority on a paused job, pause on a done job).
- `DELETE /api/downloads/:id`: queued/running/paused jobs are cancelled (status `cancelled`, `.part` removed, job stays in the list); done/error/cancelled jobs are removed from the list (finished files stay on disk) -> `{ ok: true, removed: boolean, job }`.
- `POST /api/downloads/clear` -> `{ removed: n }` removes done/error/cancelled jobs only. Paused jobs stay.

### Hugging Face API and provider

- `GET /api/huggingface/search?q=<text>&gguf=1&limit=20` -> `{ models: [{ id, author, downloads, likes, gated, tags, lastModified, pipelineTag }] }`. `gguf=1` adds `filter=gguf`. 400 on empty q or limit outside 1..50; 401 / 404 / 429 / 502 / 503 / 504 on upstream problems, each with a readable `error`.
- `GET /api/huggingface/model?repo=org/name&revision=main` -> `{ repo, revision, gated, license, files: [{ path, size, sha256, isGguf, isMmproj, quant }], totalGgufBytes, hasGguf, targetFolder, targetFolderPersistent }`. Files are sorted: main GGUF by quant order, then `mmproj` vision projectors, then other files. `targetFolderPersistent` mirrors `describeFolder(targetFolder).persistent`.
- `POST /api/huggingface/downloads` body `{ repo, revision?, files: string[], priority?: boolean }` -> `{ jobs, warnings }`. The server fetches model info itself (sizes and SHA-256), validates each file path against the repo, never trusts client URLs, and returns the existing job with a warning when the same target is already queued/running/paused. 400 for bad repo / file / body; 401 / 404 for gated or missing models.
- Token routes: `GET /api/providers/huggingface/token` -> `{ configured, masked }` (for example `hf_…abcd`); `PUT /api/providers/huggingface/token` body `{ token }` -> same shape; `DELETE /api/providers/huggingface/token` -> `{ configured: false, masked: null }`. The token is stored in `config.json` under `providerOptions.huggingface.token` (helpers `setProviderOption` / `removeProviderOption` in `src/core/config.ts`). `GET /api/config` and `PATCH /api/config` redact secret-looking option keys to `"set"` (`publicConfig` in `src/routes/config.ts`), so the raw token never returns to a client. Never log it.
- Provider (`src/providers/huggingface.ts`): official base `https://huggingface.co`. `HYDRA_HF_BASE_URL` overrides it for tests and dev only (the test suite points it at a local mock). Exports: `searchModels`, `getModelInfo`, `validateRepo`, `validateRevision`, `sanitizeRepoFilePath`, `modelDirectory`, `targetPathForFile`, `buildResolveUrl`, `parseQuant`, `isGguf`, `isMmproj`, `parseModelInfo`, `mergeTreeIntoInfo`, `parseSearchResults`, `getHfToken`, `maskToken`, `buildAuthHeaders`, `headersForJob`, `HuggingFaceError` (with `status`), `hfBaseUrl`, `HF_DEFAULT_BASE`.
- M2 (Ollama): add `src/providers/ollama.ts` and `src/routes/ollama.ts`. Plain file pulls can reuse the manager by enqueueing jobs with `provider: "ollama"`; pulls through the Ollama API need their own progress adapter. Limits are read from `getConfig().limits`; keep `hydra.updateConfig` the single place where they change.
- M4 (suggestions): reuse `searchModels` / `getModelInfo` (sizes in `files[].size`) for fit scoring. `ui/suggestions.js` mounts into `#suggestions-root` and can send users to `#models` for downloading.

### UI modules added in M1

- `ui/models.js` mounts into `#models-root`: search form, GGUF toggle, collapsible token form, result cards, model detail with file checkboxes, selection toolbar, priority checkbox and Download button. Starting a download sets `location.hash = "#downloads"`.
- `ui/downloads.js` mounts into `#downloads-root`: limits form (No limit switch, Total MB/s, Per-download MB/s, Priority MB/s, Parallel 1-10), queue summary, job cards with progress, live speed, badges and actions. It polls `GET /api/downloads` every 500 ms only while a job is queued/running and refreshes when the tab is shown. Saving the limits form sends only changed fields; editing Per-download alone lets the server apply the 2x priority rule.
- CSS for both modules is at the end of `ui/styles.css` under the "M1" header (`.hf-*` and `.dl-*` classes).

## 10. M2 additions: Ollama provider, pulls API and throttling tunnel

### Environment variables

| Variable | Read by | Meaning |
|---|---|---|
| `HYDRA_OLLAMA_URL` | provider, harness | Ollama base URL. Default: `http://ollama:11434` in Docker, `http://127.0.0.1:11434` locally. Config key `providerOptions.ollama.url` is used when the env var is not set |
| `HYDRA_TUNNEL_PORT` | server | When set, the server starts the local HTTP CONNECT throttling tunnel on this port (compose sets `8888`). Empty or invalid = tunnel off |
| `HYDRA_TUNNEL_HOST` | tunnel | Tunnel listen address. Default: `0.0.0.0` in Docker, `127.0.0.1` locally |

### Provider (`src/providers/ollama.ts`)

- Base URL: official Ollama API only (`/api/version`, `/api/tags`, `/api/pull`, `/api/delete`). `HYDRA_OLLAMA_URL` overrides the base URL for tests and for an Ollama on the host (`http://host.docker.internal:11434`).
- Exports: `ollamaBaseUrl`, `normalizeOllamaUrl`, `validateModelName`, `getOllamaStatus`, `listOllamaModels`, `deleteOllamaModel`, `parseTagsResponse`, `parsePullLine`, `pullOllamaModel`, `unreachableHint`, `OllamaError` (with `status`), `OLLAMA_LOCAL_URL`, `OLLAMA_DOCKER_URL`.
- `OllamaError.status` maps to our API: 400 bad input, 404 model not found, 502 upstream problem, 503 unreachable, 504 timeout.
- Model names must match `name`, `name:tag`, `namespace/name` or `namespace/name:tag`; no paths, URLs or whitespace.
- `pullOllamaModel` sends `POST /api/pull` with `{ model, stream: true }`, reads NDJSON progress events, and resolves only after a `status: "success"` event. An `error` event becomes `OllamaError` (404 when it says not found, else 502). Connect timeout is 8 s; the stream itself has no timeout and can be stopped with `signal`.

### Pull tracker (`src/engine/ollama-pulls.ts`)

- `OllamaPullTracker` keeps pulls in memory (Ollama owns the download and its layers). `start(model)` returns `{ pull, reused }`; a second start for the same running model returns the existing pull. `get(id)`, `snapshot()` -> `{ pulls, activeCount, totalSpeedBps }`, `abort(id)` (stops waiting; Ollama may continue in the background), `shutdown()`.
- Pull shape: `{ id, model, status: "running"|"done"|"error"|"aborted", bytesDone, bytesTotal, speedBps, percent, statusText, error, startedAt, updatedAt, finishedAt }`. Bytes are summed across layer digests. Speed uses a 2.5 s sample window.
- `getOllamaPullTracker()` and `resetOllamaPullTrackerForTests()`.

### Ollama routes (`src/routes/ollama.ts`)

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/ollama/status` | - | `{ reachable, url, version, inDocker, hint }` (never an error for network problems) |
| GET | `/api/ollama/models` | - | `{ models: [{ name, sizeBytes, modifiedAt, digest, details: { family, parameterSize, quantizationLevel } }] }` sorted by name |
| DELETE | `/api/ollama/models` | `{ name }` | `{ ok: true, name }`; 404 when the model does not exist; 400 on unknown fields or bad names |
| GET | `/api/ollama/pulls` | - | `{ pulls, activeCount, totalSpeedBps }` |
| POST | `/api/ollama/pulls` | `{ model }` | `{ pull, reused }`; 400 on bad model names or unknown fields; starts the pull in the background |
| POST | `/api/ollama/pulls/:id/abort` | - | `{ pull }`; 404 unknown pull |

Errors are `{ error }` with status 400, 404, 502, 503 or 504.

### Shared limiter and throttling tunnel

- `src/engine/limiter.ts` adds `getSharedRateLimiter()` and `resetSharedRateLimiterForTests()`. The singleton `PriorityRateLimiter` reads `getConfig().limits` on every wait, so limit changes apply to running downloads and tunnel traffic. `DownloadManager` uses this shared limiter; its total budget covers queued jobs and Ollama tunnel traffic.
- `src/engine/tunnel.ts`: `parseConnectTarget(requestLine)`, `parseTunnelPort(raw)`, `startTunnel({ port, host?, limiter? })` -> `{ host, port, close() }`, `startTunnelFromEnv()`. The tunnel is a minimal HTTP CONNECT proxy. It rejects non-CONNECT requests with 405, bad targets with 400, oversized handshakes with 431. Bytes from the upstream server to the client pass through `limiter.acquire(bytes, false, signal)` in 64 KB pieces as normal-class (non-priority) traffic. Upload bytes are relayed without limit. It only listens when started; compose never publishes its port.
- `src/server.ts` calls `startTunnelFromEnv()` after `Bun.serve` and closes the tunnel on shutdown.

### Compose profile `ollama`

- `docker compose --profile ollama up -d --build` starts an `ollama/ollama` service on the compose network only (`expose: 11434`, no published ports).
- `OLLAMA_MODELS=/data/ollama` stores models in the shared data volume (`/data/ollama` on the host: `${HYDRA_DATA_DIR:-./hydra-data}/ollama`).
- `HTTPS_PROXY=http://hydra:8888`, `NO_PROXY=localhost,127.0.0.1,hydra,ollama`: Ollama pulls pass through the app's tunnel, so the total limit applies to them.
- The `hydra` service sets `HYDRA_OLLAMA_URL` (default `http://ollama:11434`) and `HYDRA_TUNNEL_PORT=8888`.
- Without the profile, the Downloads tab shows that Ollama is not reachable and how to start it (or set `HYDRA_OLLAMA_URL` for an Ollama on the host).

### UI module added in M2

- `ui/ollama.js` mounts into `#ollama-root` at the top of the Downloads panel: connection status badge and notice, a pull form, active and finished pulls with progress bar, speed and abort/pull-again actions, and the installed model list with delete. It polls `GET /api/ollama/pulls` every 600 ms only while a pull is running. CSS is at the end of `ui/styles.css` under the M2 header (`.ol-*` classes).

## 11. M3 additions: harness visibility

### Scan (`src/harness/scan.ts`)

- `scanModels(options?)` does a read-only scan of the provider folders (`getConfig().folders` by default) and returns `ScannedModel[]`. Never throws on missing or unreadable folders. Skips symlinks, caps depth (`MAX_SCAN_DEPTH = 6`) and entries (`MAX_SCAN_FILES = 2000`).
- `ScannedModel`: `{ key, name, file, provider, quant, sizeBytes, path, hostPath, persistent, isMmproj, sourceRepo, revision, license, sha256, verified, modifiedAt }`. `key` is `<provider>:<path>`.
- Finds `*.gguf` files and merges the nearest `hydra-model.json` sidecar in the same or a parent folder (`repo`, `revision`, `model`, `license`, `files[{ path, size, sha256, verified }]`). Broken sidecars are ignored. Display name = sidecar `model`, else the file name without `.gguf`.
- Order: provider order (`huggingface`, `ollama`, `llamacpp`, `modelscope`), main GGUF files before `mmproj`, then by name.
- Options for tests: `folders`, `locationFor` (defaults to `describeFolder`), `maxDepth`, `maxFiles`. Exports `SIDECAR_NAME`, `MAX_SCAN_DEPTH`, `MAX_SCAN_FILES`.

### Harness rules (`src/harness/harnesses.ts`)

- `HARNESS_DEFINITIONS`: llama.cpp, Ollama, LM Studio, Jan, GPT4All, text-generation-webui, Transformers / vLLM. Each has `{ id, name, kind: "cli"|"runtime"|"app"|"library", envVar, defaultFolders: { windows, macos, linux }, notes }`.
- `computeVisibility(model, context?)` returns one entry per harness: `{ harnessId, harnessName, state: "visible"|"action"|"unavailable", reason, commands: { windows, macos, linux } }`.
  - Files that are not persistent on the host (no `hostPath`, or outside a mount in Docker) are `unavailable` for every harness.
  - llama.cpp: `visible` for GGUF files with `llama-cli -m <host path>` and `llama-server -m <host path>`; `mmproj` files get `--mmproj` commands.
  - Ollama: `visible` only when the live `/api/tags` check finds the suggested model name (`hydra-<slug>-<quant>`); else `action` with `ollama create` commands (Modelfile). `mmproj` is `unavailable`.
  - LM Studio, Jan, GPT4All, text-generation-webui: `visible` when the host path is inside that app's models folder (known folder-name patterns or `context.harnessFolders[harnessId]`); else `action` with copy-paste link commands (PowerShell junction on Windows, `ln -s` on macOS and Linux) to point the app's models folder at the download folder.
  - Transformers / vLLM: `visible` when the host path is inside the Hugging Face cache layout (`.cache/huggingface/hub/`); else `action` with `vllm serve <path>` and a Transformers `from_pretrained(..., gguf_file=...)` one-liner. `mmproj` is `unavailable`.
- The live Ollama check is read-only: `getOllamaStatus({ url?, timeoutMs?, fetchImpl? })` calls `GET <url>/api/tags` (1.2 s timeout) and never throws. URL order: `HYDRA_OLLAMA_URL`, `providerOptions.ollama.url`, then `http://ollama:11434` in Docker or `http://127.0.0.1:11434` locally. It shares the env var and defaults with M2.
- Host commands use the host OS from `HYDRA_HOST_OS` / `getHostOS()`. Paths are quoted for PowerShell (single quotes, `''` escape) or POSIX shell (single quotes, `'\''` escape).
- Exported helpers for tests: `hostOsToKey`, `suggestOllamaName`, `slugify`, `quotePosix`, `quotePowerShell`, `dirnameHost`, `isPathInsideHostFolder`, `parseOllamaTags`, `resolveOllamaUrl`, `harnessDefinition`.
- Visibility is based on file locations and folder names. Hydra does not read or change another app's index or settings, and never runs commands on the host.

### Harness API (`src/routes/harness.ts`)

`GET /api/harness`

```json
{
  "inDocker": true,
  "hostOS": "Windows 11",
  "defaultOS": "windows",
  "harnesses": [ { "id": "llamacpp", "name": "llama.cpp", "kind": "cli", "envVar": "LLAMA_CACHE", "defaultFolders": { "windows": "...", "macos": "...", "linux": "..." }, "notes": "..." } ],
  "ollama": { "reachable": false, "url": "http://ollama:11434" },
  "models": [ { "key": "...", "name": "...", "file": "...", "provider": "huggingface", "quant": "Q4_K_M", "sizeBytes": 0, "path": "/data/...", "hostPath": "C:/...", "persistent": true, "isMmproj": false, "sourceRepo": "org/name", "revision": "main", "license": "mit", "sha256": "...", "verified": true, "modifiedAt": "...", "visibility": [ { "harnessId": "llamacpp", "harnessName": "llama.cpp", "state": "visible", "reason": "...", "commands": { "windows": "...", "macos": "...", "linux": "..." } } ] } ]
}
```

- `defaultOS` is `windows`, `macos`, `linux`, or `null` when the host OS is unknown.
- 500 `{ error }` only when the scan itself fails unexpectedly.

### UI module added in M3

- `ui/harness.js` mounts into `#harness-root` in the Folders panel: Docker note, harness reference cards (env var, default host folder for the selected OS), downloaded model cards with app path, host path, and one visibility row per harness with state badge and reason. **Show commands** opens copy-paste commands with Windows / macOS / Linux tabs and a Copy button. Polls about every 4 s only while the Folders panel is visible and refreshes when the tab is opened. CSS is at the end of `ui/styles.css` under the M3 header (`.harness-*`, `.hm-*` classes).

## 12. M4 additions: ModelScope and suggestions

### Environment variable

| Variable | Read by | Meaning |
|---|---|---|
| `HYDRA_MODELSCOPE_BASE_URL` | provider | ModelScope base URL. Default `https://modelscope.cn`. Test/dev override only (the test suite points it at a local mock server) |

### ModelScope provider (`src/providers/modelscope.ts`)

- Official base: `https://modelscope.cn`. Requests send a browser `User-Agent` (ModelScope's web API rejects non-browser clients) and `Accept: application/json`; an optional token is sent as `Authorization: Bearer <token>`.
- Exports: `modelscopeBaseUrl`, `validateModelScopeRepo`, `validateModelScopeRevision`, `sanitizeModelScopeFilePath`, `modelScopeDirectory`, `modelScopeTargetPathForFile`, `buildModelScopeResolveUrl`, `getModelScopeToken`, `maskModelScopeToken`, `modelScopeHeadersForJob`, `parseModelScopeSearchResults`, `parseModelScopeDetails`, `parseModelScopeFiles`, `searchModelScopeModels`, `getModelScopeModelInfo`, `ModelScopeError` (with `status`), `MODELSCOPE_DEFAULT_BASE`, `MODELSCOPE_USER_AGENT`.
- Repos must have the form `owner/name`. Revisions default to `master` (ModelScope's default branch) and reject `..` / empty parts. File paths use the same `sanitizeRepoFilePath` rules as Hugging Face (via a ModelScope error wrapper).
- Search: `PUT /api/v1/dolphin/models` with JSON body `{ PageSize: <limit>, PageNumber: 1, SortBy: "Default", Target: "", SingleCriterion: [], Name: <q> }` (the openapi list endpoint ignores the query). Answer: `{ Code, Data: { Model: { Models: [{ Path, Name, Downloads, Stars, Tags, Tasks, LastUpdatedTime }], TotalCount } } }`. id = `Path/Name`; likes come from `Stars`; `LastUpdatedTime` (unix seconds) becomes an ISO date; `pipelineTag` is the first `Tasks[].Name`. With `ggufOnly` results are filtered client-side: the id must contain `gguf` or a tag must be `gguf`. Junk ids and duplicates are skipped. 400 on empty q or limit outside 1..50.
- Files: `GET /api/v1/models/{owner}/{name}/repo/files?Revision=<rev>&Recursive=true` -> `{ Code, Data: { Files: [{ Path, Size, Sha256, Type }] } }`. Entries with `Type` other than `blob` (for example `tree`), invalid paths and duplicates are skipped. Files sort main GGUF (by quant order), then `mmproj`, then other files; the shape matches the Hugging Face file shape `{ path, size, sha256, isGguf, isMmproj, quant }`. Details (`GET /api/v1/models/{owner}/{name}` -> `Data.License`, `Data.Gated`) are merged in best effort: `{ repo, revision, gated, license, files, totalGgufBytes, hasGguf }`.
- Download URL: `<base>/<owner>/<name>/resolve/<revision>/<file path>` (each segment URI-encoded). ModelScope answers a Range request with **HTTP 200** and `Content-Range: bytes N-M/total`, sending only the rest of the file.
- Engine support (`src/engine/file.ts`): on HTTP 200, when `Content-Range` starts at the current `.part` offset (> 0), the new bytes are appended to the existing part and `total` comes from `Content-Range`. Otherwise HTTP 200 still restarts the file from zero. This keeps resume and SHA-256 verification correct for ModelScope.
- Job auth: `DownloadManager` builds headers at request time; for `provider: "modelscope"` it calls `modelScopeHeadersForJob()` (token from `providerOptions.modelscope.token`), otherwise the Hugging Face `headersForJob(provider)`. Tokens are never stored on jobs, logged, or returned in clear text.
- Error status map: 400 bad input, 401/403 refused access (token hint), 404 not found, 429 rate limit, 502 upstream error or unexpected answer, 503 unreachable, 504 timeout.

### ModelScope routes (`src/routes/modelscope.ts`)

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/modelscope/search?q=<text>&gguf=1&limit=20` | - | `{ models: [{ id, author, downloads, likes, gated, tags, lastModified, pipelineTag }] }` |
| GET | `/api/modelscope/model?repo=owner/name&revision=master` | - | `{ repo, revision, gated, license, files, totalGgufBytes, hasGguf, targetFolder, targetFolderPersistent }` |
| POST | `/api/modelscope/downloads` | `{ repo, revision?, files: string[], priority? }` | `{ jobs, warnings }`; 400 for bad repo / file / body; 401 / 404 for private or missing models |
| GET | `/api/providers/modelscope/token` | - | `{ configured, masked }` (for example `ms_…9876`) |
| PUT | `/api/providers/modelscope/token` | `{ token }` | same shape; token saved under `providerOptions.modelscope.token`; never returned in clear text |
| DELETE | `/api/providers/modelscope/token` | - | `{ configured: false, masked: null }` |

- `GET/PATCH /api/config` redacts the saved token to `"set"` through the existing `publicConfig` logic.
- Destination: `<config.folders.modelscope>/<owner>/<name>/<file path>`. Completed jobs write the `hydra-model.json` sidecar with `provider: "modelscope"` (repo, revision, licence, gated, files with SHA-256 and verified flag). The server fetches model info itself, validates each file against the repo, and never trusts client URLs. Same target already queued/running/paused returns the existing job with a warning.
- Token validation: string, trimmed, non-empty, at most 512 characters, no whitespace. Unknown fields in bodies are rejected with 400.

### Suggestions (`src/system/recommend.ts`, `src/routes/suggestions.ts`)

- `MODEL_CATALOG`: 11 curated GGUF models on Hugging Face with repo, GGUF file paths (including split parts), total bytes, parameter count, licence and a short summary. File names and sizes were checked against the Hugging Face API: SmolLM2 360M (Q8_0), Ministral 3 3B (Q4_K_M), Phi-4 mini (Q4_K_M), Llama 3.1 8B (Q4_K_M), DeepSeek R1 Distill Llama 8B (Q4_K_M), Gemma 4 12B (Q4_K_M), GPT-OSS 20B (MXFP4), Mistral Small 3.2 24B (Q4_K_M), Qwen3.8 27B (UD-Q4_K_M), Qwen4 35B A3B (UD-Q4_K_M, 2 parts), Llama 3.3 70B (Q4_K_M).
- `usableMemory(system)`: VRAM of the first GPU with `backend !== "cpu"` and `vramGB > 0` (manual or measured), else total RAM. Returns `{ memoryGB, source: "gpu" | "ram", label }`.
- `rateFit(sizeBytes, memoryGB, freeDiskGB)`: needed = `sizeBytes * 1.1 / GiB`; percent = needed / usable memory x 100 (0.1 rounding). `too-large` when percent > 100, memory is unknown (0), or free disk (when known, > 0) is below the needed GB; `great` <= 60%; `fits` <= 90%; `tight` <= 100%. Returns `{ rating, ratingLabel, percentOfMemory, memoryNeededGB, diskShort }`.
- `recommendModels(system)` scores every catalog entry and sorts: great, fits, tight, too-large; within fitting ratings the largest first, within too-large the smallest first. Returns `{ system: { usableMemoryGB, memorySource, memoryLabel, ramGB, freeDiskGB, diskTotalGB, inDocker, hostOS, overridesApplied }, suggestions: [{ id, repo, name, quant, files, sizeBytes, sizeGB, paramsB, license, summary, memoryNeededGB, percentOfMemory, rating, ratingLabel, diskShort }] }`.
- `GET /api/suggestions` runs `probeSystem()` (so manual overrides in `systemOverrides` apply) and returns the `recommendModels` result. 500 `{ error }` only when the probe fails.
- `ui/suggestions.js` mounts into `#suggestions-root` above the Models panel: memory and disk summary, the top 4 suggestions (with Show all), rating badges, fit lines and a **Download** button that queues the model files through `POST /api/huggingface/downloads` and switches to `#downloads`. It reloads when config changes (for example after System overrides are saved) and has a Refresh button.
- `ui/models.js` now has a provider switch (Hugging Face | ModelScope) in the Models header. Search, model files, downloads and the token form use `/api/huggingface/*` or `/api/modelscope/*` and `/api/providers/<provider>/token` according to the selected provider. Switching providers resets search results and detail. CSS is at the end of `ui/styles.css` under the M4 header (`.hf-provider-*`, `.sg-*` classes).

## 13. M5 additions: model browser and lookup rate limiting

### Lookup gate (`src/providers/lookup.ts`)

- Every outbound metadata lookup (search/browse, model details and file lists) goes through one shared `LookupGate` per provider: `huggingface` and `modelscope`. File downloads do not use the gate; they keep the bandwidth limiter.
- Token bucket: `limitPerMinute` with a `burst` capacity. Defaults: Hugging Face 30/min, burst 10; ModelScope 20/min, burst 8. Override with `HYDRA_HF_LOOKUPS_PER_MIN` and `HYDRA_MODELSCOPE_LOOKUPS_PER_MIN` (whole number >= 1; `burst = min(limit, default burst)`). The env is read on first use; invalid values fall back to the default.
- When no token is free, a lookup waits in FIFO order. If the estimated wait is over 15 s, the gate rejects with `LookupBusyError` (HTTP 429). A lookup slot is used once per gate call, also when one model info lookup makes two upstream requests (files plus details or tree fallback).
- Cache: successful answers live in memory for 5 minutes (search/browse pages) or 10 minutes (model info), up to 300 entries per provider (least recently used entries leave first). Cache keys include the provider base URL, a 12-character SHA-256 tag of the auth token (never the token itself) and all query parameters, so adding or removing a token misses old entries. Cached answers return at once and use no slot. Errors are never cached.
- Single-flight: concurrent lookups for the same key share one upstream call.
- `LookupGate.run(key, work, ttlMs, { bypassCache: true })` skips the cache read for an explicit refresh. It still needs a lookup slot (429 is possible), replaces the cached entry on success and leaves the old entry when the refresh fails.
- Cache keys are JSON arrays (provider, kind, base URL, token tag and query parts), so no delimiter collision is possible. Compose passes `HYDRA_HF_LOOKUPS_PER_MIN` and `HYDRA_MODELSCOPE_LOOKUPS_PER_MIN` from `.env` with the defaults 30 and 20.
- Unit tests that pass a custom `fetchImpl` bypass the gate.

### Browse and search routes

`GET /api/huggingface/search?q=&gguf=1&limit=20&sort=downloads&cursor=`

- `q` may be empty or missing: Hydra then browses popular models and sends no `search` parameter to Hugging Face.
- `sort`: `downloads` (default), `likes`, `trending` (HF `trendingScore`), `recent` (HF `lastModified`). Other values: 400.
- `limit`: 1..50, default 20. `cursor`: opaque token from `nextCursor` of the previous page, at most 2000 characters, no control characters; sent upstream as the `cursor` parameter.
- Returns `{ models: [...], nextCursor: string | null }`. `nextCursor` comes from the `Link: <...>; rel="next"` response header of Hugging Face.
- `GET /api/huggingface/model?repo=...&refresh=1` (or `refresh=true`) skips the model-info cache read and uses a lookup slot.

`GET /api/modelscope/search?q=&gguf=1&limit=20&page=1`

- `q` may be empty or missing: Hydra then browses models (`Name: ""`).
- `limit`: 1..50, default 20. `page`: 1..1000, default 1 (sent as `PageNumber`). Sort order is ModelScope's default (`SortBy: "Default"`); there is no sort parameter.
- The GGUF filter runs after the lookup, so a page can contain fewer than `limit` models. `hasMore` is `page * limit < total` when `TotalCount` is present, else whether a full raw page came back.
- Returns `{ models: [...], page, pageSize, total: number | null, hasMore }`. `total` is ModelScope's `TotalCount`.
- `GET /api/modelscope/model?repo=...&refresh=1` (or `refresh=true`) skips the model-info cache read and uses a lookup slot.

### Rate limit error

When a lookup cannot get a slot in time, both search routes, both model routes and the download routes answer:

- HTTP 429, header `Retry-After: <seconds>`, body `{ "error": "Lookup limit for <provider> reached to avoid spamming the service. Try again in <n> s.", "retryAfterSeconds": <n> }`.

### `GET /api/lookups`

Returns the current gate state for each provider:

```json
{
  "providers": {
    "huggingface": {
      "label": "Hugging Face",
      "limitPerMinute": 30,
      "burst": 10,
      "available": 9,
      "queued": 0,
      "nextSlotInSeconds": 0,
      "cachedLookups": 4,
      "upstreamLookups": 2,
      "cacheEntries": 2,
      "searchCacheMinutes": 5,
      "modelCacheMinutes": 10,
      "limitEnvVar": "HYDRA_HF_LOOKUPS_PER_MIN"
    },
    "modelscope": {}
  }
}
```

### UI (`ui/models.js`)

- The Models panel browses automatically: one page of popular models for the active provider (empty query = browse). Typing a query and pressing Search searches instead. The sort select (Most downloads, Trending, Most likes, Recently updated) applies to Hugging Face; it is disabled for ModelScope, which has only its default order.
- **Load more** appends the next page (HF cursor, ModelScope `page + 1`) and skips duplicate ids. **GGUF only** is sent as `gguf=1`; for ModelScope a note explains that filtering happens after the lookup, and the UI asks for 50 raw items per page so enough GGUF models remain.
- **Refresh files** in the model detail view sends `refresh=1`, so it always asks the provider for fresh model info (one lookup slot) instead of showing the cached file list.
- A lookup note under the search row shows the active provider's limit, free slots now and cache minutes from `/api/lookups`; it refreshes after every lookup. 429 errors appear as a notice with the server message, which includes the wait time. CSS is at the end of `ui/styles.css` under the M5 header (`.hf-sort-select`, `.hf-lookup-note`, `.hf-more`, `.hf-end-note`).

## 14. Chat harness and installer (M6)

### Chat storage (`src/chat/store.ts`)

- File: `<dataDir>/chats.json`, shape `{ "version": 1, "chats": [...] }`. Writes are atomic (`.tmp` + rename). The store is cached per data folder and reloads when `HYDRA_DATA_DIR` changes. A broken file starts with no chats instead of stopping the app.
- Chat: `{ id, title, createdAt, updatedAt, provider, model, messages }`. `provider` is `"ollama"` or `"llamacpp"`; `provider` and `model` hold the values last used in this chat (`null` before first use).
- Message: `{ id, role: "user" | "assistant", content, createdAt, provider, model, error? }`.
- Default title is `"New chat"`. The first user message sets the title from its text (single line, 48 characters max, ending in `…` when cut) unless the chat already has a custom title.
- Limits: title 80 characters, user message 32,000 characters, assistant message 500,000 characters. Assistant content may be empty. User content is trimmed and must not be empty.
- Messages with `error: true` are notices saved in the chat. The UI shows them in an error style. They are not sent to the model as history.
- `ChatStoreError` carries the HTTP status: 400 for invalid input, 404 for a missing chat.

### Chat routes (`src/routes/chat.ts`)

| Method | Path | Notes |
|---|---|---|
| GET | `/api/chat/models` | `{ backends, llamacppUrl, llamacppUrlSource, ollamaUrl }`. Never fails when a server is down. Backend: `{ id, label, url, reachable, error, models }`; model: `{ id, label, sizeBytes, meta }`. Ollama models whose names identify them as embedding-only (`embed`, `bge`, `gte`, `minilm`; see `isEmbeddingModel`) are left out of the chat model list. |
| PUT | `/api/chat/settings` | `{ llamacppUrl }`. Accepts an http(s) URL without credentials, query or hash; stored without a trailing slash. An empty string resets the saved value. Returns `{ ok, llamacppUrl, effectiveLlamacppUrl, llamacppUrlSource }`. |
| GET | `/api/chats` | `{ chats }` summaries, newest `updatedAt` first. Summary: `{ id, title, createdAt, updatedAt, provider, model, messageCount }`. |
| POST | `/api/chats` | Optional `{ title?, provider?, model? }` → 201 `{ chat }`. |
| GET | `/api/chats/:id` | `{ chat }` or 404. |
| PATCH | `/api/chats/:id` | `{ title?, provider?, model? }`, at least one field. Changing `provider` or `model` updates the chat's remembered model. Returns `{ chat }`. |
| DELETE | `/api/chats/:id` | `{ ok: true, id }` or 404. |
| POST | `/api/chats/:id/messages` | `{ content, provider?, model? }`. Missing provider/model fall back to the chat's remembered values; if both are still missing → 400 before anything is saved. |

Message flow: validate input → save the user message → save `provider`/`model` on the chat (remember last model) → call the backend → stream the reply. History sent to the backend is the last 40 non-error messages with non-empty content. The stream is NDJSON (`Content-Type: application/x-ndjson`):

- `{ "type": "delta", "content": "..." }` for each text delta.
- `{ "type": "done", "message": {...}, "chat": {summary} }` when the reply is saved.
- `{ "type": "error", "error": "..." }` when the backend fails after streaming started.

Errors before streaming (unreachable server, model missing, HTTP error) return a normal JSON error with status 503, 404 or 502. In that case the user message and an assistant message with `error: true` are saved. A mid-stream failure sends an `error` event and saves the partial text (or the error text when no text arrived) with `error: true`. When the client stops the request, the partial text that arrived is saved as a normal assistant message. When a reply finishes with no text, `(The model returned an empty reply.)` is saved.

Backends (`src/chat/backends.ts`):

- Ollama: base URL from `HYDRA_OLLAMA_URL`, then `providerOptions.ollama.url`, then `http://127.0.0.1:11434` (`http://ollama:11434` in Docker). Uses `POST /api/chat` with `stream: true` and reads NDJSON lines (`message.content`, `done`, `error`).
- OpenAI-compatible (provider id `llamacpp`): base URL from `HYDRA_LLAMACPP_URL`, then `providerOptions.llamacpp.url`, then `http://127.0.0.1:8081` (`http://host.docker.internal:8081` in Docker). Adds `/v1` when the base URL does not already end with it. Lists `GET <base>/v1/models` (`data[].id`) and streams `POST <base>/v1/chat/completions` with `stream: true`, reading SSE `data:` lines (`choices[0].delta.content`, `[DONE]`, `error`).
- Backend connection errors use `ChatBackendError` with a status (400 bad input, 404 missing model, 503 unreachable, 504 no answer in time, 502 upstream error). The wait for response headers is limited to 90 seconds by default, because a local model may need time to load; streaming itself has no time limit. The server sets Bun `idleTimeout: 255` in `src/server.ts` so a long pause before the next token does not cut the stream.

### Install catalog and jobs (`src/install/`)

- Tools: `ollama`, `llamacpp`, `lmstudio`, `jan`. Public tool: `{ id, name, summary, portHint, installed, foundAt, methods }`. Public method: `{ id, kind: "cli" | "gui" | "winget", label, description, command, url, runnable, note }`. The server-side `argv` arrays are never included in API output.
- `detectInstallOs()` uses the current platform natively. In Docker it maps `HYDRA_HOST_OS` with `hostOsToKey`; if that is empty the catalog uses `os: null` and only GUI download links. `canRun` is true only outside Docker with a known OS; every method's `runnable` includes this condition.
- Methods: Windows has winget for Ollama (`Ollama.Ollama`), llama.cpp (`ggml.llamacpp`), LM Studio (`ElementLabs.LMStudio`) and Jan (`Jan.Jan`), plus PowerShell CLI scripts for Ollama (`irm https://ollama.com/install.ps1 | iex`) and llama.cpp (`irm https://llama.app/install.ps1 | iex`). macOS and Linux have no winget methods: llama.cpp has the llama.app shell installer (`curl -LsSf https://llama.app/install.sh | sh`, runnable) and Homebrew (copy-only); Ollama's shell script (`curl -fsSL https://ollama.com/install.sh | sh`) is copy-only because it can ask for a password. GUI methods are official download pages only (`ollama.com/download`, `llama.app`, GitHub releases, `lmstudio.ai/download`, `jan.ai/download`).
- Installed detection is read-only: `Bun.which` lookups plus a few standard install paths per OS.
- `resolveInstallMethod(tool, method)` returns the fixed `argv` for a runnable, non-GUI method on the current OS, or `null`. No install command argument ever comes from client input.
- Jobs (`src/install/jobs.ts`): one running job per tool (409 for a second request). Commands are spawned with a fixed `argv` (no shell), stdout and stderr combined, output capped at 60,000 characters (newest kept), last 20 finished jobs kept. Job: `{ id, tool, toolName, method, label, command, status: "running" | "done" | "error", exitCode, output, startedAt, finishedAt }`.

### Install routes (`src/routes/install.ts`)

| Method | Path | Notes |
|---|---|---|
| GET | `/api/install` | `{ os, osLabel, inDocker, canRun, note, tools }`. |
| POST | `/api/install/run` | `{ tool, method }` → 202 `{ job }`. 400 for unknown fields, unknown tool or method, GUI methods, copy-only methods, Docker or unknown OS. 409 while a job for that tool is running. |
| GET | `/api/install/jobs/:id` | `{ job }` or 404. |

### UI (`ui/chat.js`, `ui/install.js`)

- `PANEL_IDS` in `ui/app.js` is `chat`, `models`, `downloads`, `folders`, `install`, `system`. The fallback panel is `chat`. Both new modules are in `OPTIONAL_MODULES` with root ids `chat-root` and `install-root`, and both use the `registerPanel` `onShow` hook.
- Chat: saved-chat sidebar (title and remembered model per item), **New chat**, **Rename**, **Delete**, a model picker grouped by backend, **Refresh models**, and **Server settings** for the llama.cpp / LM Studio / Jan URL. A chat's remembered model stays selectable as "not found now" when its server is down. Messages render with escaped HTML, fenced code blocks with a **Copy** button, inline code and bold. The composer sends on **Enter**, adds a line on **Shift+Enter**, and shows **Stop** while streaming. Changing the picker on an existing chat PATCHes the chat. A new chat is created on the first Send. The last pick is stored in `localStorage` (`hydra.chat.lastModel`) only as the default for new chats. When there is no saved pick, a new chat prefers a model offered by the llama.cpp server, then the smallest Ollama chat model by file size.
- Install: card per tool with installed badge and found path, method rows with a kind badge, **Copy** for commands, **Open download page** for GUI methods, **Run install** with a confirmation dialog, and a live output console polled from `/api/install/jobs/:id`. Output stays after the job ends until **Hide output**. The catalog refreshes when the panel opens and after a job ends, so installed badges update.
- CSS is at the end of `ui/styles.css` under the M6 header (`.chat-*`, `.inst-*`). Tests: `tests/chat.test.ts` and `tests/install.test.ts`.
