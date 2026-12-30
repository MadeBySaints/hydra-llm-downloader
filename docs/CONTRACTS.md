# Contracts

This file describes the core contracts of Hydra LLM Studio (package `hydrallmstudio`). Keep these contracts stable; add new fields instead of changing existing ones. Section 9 lists the additions in version 0.2.0.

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
| `PORT` | server | listen port, default 18765 |
| `HOST` | server | listen address, default `127.0.0.1` (Docker sets `0.0.0.0`) |
| `HYDRA_DATA_DIR` | config | data folder. Default `./hydrallmstudio-data` from source; the packaged exe uses a per-user folder (`userDataDir()`, section 9.1); Docker sets `/data` |
| `HYDRA_MOUNTS` | mounts | host path map, `containerPath=hostPath` pairs separated by `;` or newline |
| `HYDRA_IN_DOCKER` | mounts | `1`/`true` forces Docker mode, `0`/`false` forces local mode |
| `HYDRA_HOST_OS` | mounts | host OS name shown in the UI |

Docker Compose passes `HYDRA_DATA_DIR`, `HYDRA_MOUNTS`, `HYDRA_HOST_OS`, `HYDRA_OLLAMA_URL`, `HYDRA_LLAMACPP_URL`, `HYDRA_HF_LOOKUPS_PER_MIN` and `HYDRA_MODELSCOPE_LOOKUPS_PER_MIN`.

Version 0.2.0 adds `HYDRA_ALLOWED_HOSTS`, `HYDRA_LLAMA_SERVER_BIN`, `HYDRA_OLLAMA_LIBRARY_URL` and `HYDRA_UI_DIR`; see section 9.

## 3. API conventions

- JSON only, under `/api`. Success: the object itself. Errors: `{ "error": "message" }` with status 400 (bad input), 404 (not found), 405 (wrong method), 500 (unexpected). Use `json()`, `errorJson()`, `readJsonBody()` and `HttpError` from `src/routes/base.ts`.
- `ConfigError` thrown by config functions is mapped to 400 automatically by the router.
- Request bodies are limited to 1 MB.
- Every JSON response is `Cache-Control: no-store`; static UI files are `Cache-Control: no-cache`. Both send `X-Content-Type-Options: nosniff`.
- Since 0.2.0, `src/app.ts` runs `checkRequest()` before routing. Non-loopback `Host` (unless in `HYDRA_ALLOWED_HOSTS`), mismatched or `null` `Origin`, and `Sec-Fetch-Site: cross-site` get 403; body requests without `Content-Type: application/json` get 415. See section 9.

### Adding routes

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

### Core routes (stable)

`GET /api/health`

```json
{ "ok": true, "name": "hydrallmstudio", "version": "0.2.0", "uptime": 12.34 }
```

`GET /api/config` returns the full config (see section 4).

`PATCH /api/config` accepts a partial object with any of `limits`, `maxParallel`, `resumeOnLaunch`, `systemOverrides`. Unknown top-level keys are rejected with 400. Returns the full updated config. Folders are not changed here; use the folder routes.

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
  "disks": [{ "path": "/", "label": "/", "freeGB": 412.5, "totalGB": 1863.0, "usedGB": 1450.5 }],
  "overridesApplied": [],
  "dataDir": "/data",
  "configPath": "/data/config.json"
}
```

- `ram.source` and `gpu.source` are `"manual"` when taken from `systemOverrides`.
- `overridesApplied` lists `"gpu"`, `"ram"`, `"hostOS"` when the matching override is active.
- `disk` is measured on `getDataDir()`.
- `disks` lists every volume visible to the process: Windows drive letters, or `df -kP` volumes on POSIX. The data folder volume is always included. Added in 0.2.0.
- `hostOS` is `""` in Docker when neither `HYDRA_HOST_OS` nor a manual override is set.

`GET /api/folders`

```json
{
  "inDocker": true,
  "hostOS": "Windows 11",
  "dataDir": "/data",
  "mounts": [{ "containerPath": "/data", "hostPath": "C:\\Users\\you\\hydrallmstudio-data" }],
  "roots": ["/data", "/data/ollama-mount"],
  "defaultModelsDir": "/data",
  "providers": [
    {
      "provider": "huggingface",
      "label": "Hugging Face",
      "path": "/data/huggingface",
      "defaultPath": "/data/huggingface",
      "hostPath": "C:\\Users\\you\\hydrallmstudio-data\\huggingface",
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

`PUT /api/folders/default` with `{ "path": "/abs/folder" }`

- Sets `defaultModelsDir`. Validates the path (absolute, no `..`), creates the folder (`mkdir -p`), checks it is a writable directory, saves the config.
- Provider folders that equal the old default (`<old defaultModelsDir>/<provider>`) move to `<new defaultModelsDir>/<provider>`. Custom provider folders stay where they are.
- Returns `{ "defaultModelsDir": "/abs/folder", "providers": [<FolderInfo>...] }`.
- 400 on bad path / not writable / not a folder.

`POST /api/folders/default/reset` sets `defaultModelsDir` back to `getDataDir()` with the same rules and response shape.

`PUT /api/folders/:provider` with `{ "path": "/abs/folder" }`

- Validates the path (absolute, no `..`), creates the folder (`mkdir -p`), checks it is a writable directory, saves the config.
- Returns `{ "folder": <FolderInfo> }` (same shape as one item of `providers`).
- 400 on bad path / not writable / not a folder; 404 on unknown provider.

`POST /api/folders/:provider/reset` returns `{ "folder": <FolderInfo> }` with the default path under `defaultModelsDir`.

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
  defaultModelsDir: string;              // default: DATA_DIR; base for default provider folders
  folders: Record<ProviderId, string>;   // defaults: <defaultModelsDir>/<provider>
  limits: Limits;
  maxParallel: number;                   // default 3, whole number 1..10
  resumeOnLaunch: boolean;               // default true; resume interrupted downloads on launch
  systemOverrides: SystemOverrides;
  providerOptions: Record<string, unknown>; // free-form per-provider data, e.g. tokens
}
```

Exported functions and classes:

- `getConfig()`: cached config for the current `HYDRA_DATA_DIR` (reloads if the path changed).
- `loadConfig()`: force reload from disk. Missing file = defaults. Broken JSON is renamed to `config.json.corrupt-<timestamp>` and defaults are used. Invalid fields fall back to defaults field by field.
- `updateConfig(patch)`: validate with `applyConfigPatch`, save atomically (temp file + rename), update cache, return the new config.
- `setProviderFolder(provider, path)` / `resetProviderFolder(provider)`: validate and persist. They do not create folders. `resetProviderFolder` resets to `<defaultModelsDir>/<provider>`.
- `setDefaultModelsDir(path)`: validate and persist the default models folder; default provider folders follow the new base, custom ones stay put. Does not create folders.
- `getDataDir()`, `getConfigPath()`, `getDefaultProviderFolder(provider, baseDir = getDataDir())`, `defaultConfig()`, `resetConfigCache()` (tests).
- `normalizeFolderPath(input)`: validates and normalizes a folder path; throws `ConfigError`.
- `assertProviderId(value)` / `isProviderId(value)`.
- Pure validators: `applyLimitsPatch(current, patch)`, `applySystemOverridesPatch(current, patch)`, `applyConfigPatch(current, patch)`, `sanitizeStoredConfig(raw, dataDir)`.

Rules to keep:

- **Priority 2x rule.** When `perDownloadMBps` changes and the old `priorityMBps` was exactly `2 * old perDownloadMBps`, `priorityMBps` becomes `2 * new perDownloadMBps`. If the patch also sets `priorityMBps`, or the user had changed priority away from 2x, priority keeps its value. Effective rates for the engine: when `limits.unlimited` is true, ignore all rates. Otherwise a normal job is capped by `min(perDownloadMBps, totalMBps)` and a priority job by `min(priorityMBps, totalMBps)`; the total across all running jobs never exceeds `totalMBps`. Priority jobs get tokens first.
- `resumeOnLaunch` must be a boolean in a patch (400 otherwise). Stored non-boolean values fall back to `true`; `defaultConfig()` sets `true`.
- `defaultModelsDir` is stored as an absolute normalized path. Missing or invalid stored values fall back to `DATA_DIR`. Provider folders without a stored value default to `<defaultModelsDir>/<provider>`. It is not patchable through `PATCH /api/config`; use `PUT /api/folders/default`.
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
- Pure parsers exported for tests: `parseCpuMax`, `parseCpuV1`, `parseMemoryMax`, `parseNvidiaSmi`, and since 0.2.0 `parseDfOutput`.
- Since 0.2.0: `listDisks(dataDir?, platform?)` returns `VolumeInfo[]` (`path`, `label`, `freeGB`, `totalGB`, `usedGB`), `diskSpaceFor(path)` measures any folder, and `SystemInfo.disks` carries the list through `/api/system`.
- Model recommendation code should consume `SystemInfo`: usable memory = manual or measured GPU VRAM when a GPU is present (backend not `cpu`), else RAM. Fit rule: `size * 1.1` vs usable memory; Great <= 60%, Fits <= 90%, Tight <= 100%, Too large > 100% or free disk too small.

## 7. UI extension contract

### Loading

`ui/index.html` loads only `/app.js` (an ES module). `ui/app.js` then:

1. mounts the built-in panels: `ui/folders.js` into `#folders-root`, `ui/system.js` into `#system-root`;
2. probes optional modules with `HEAD ./<name>.js` and, when the file exists, imports it and calls `mount(rootElement, window.Hydra)`;
3. activates the tab from the URL hash (default `models`) and calls the registered `onShow` hook for that panel.

| Optional module | Root element | Panel | Purpose |
|---|---|---|---|
| `ui/models.js` | `#models-root` | Models | Models browser (search, filters, download UI) |
| `ui/downloads.js` | `#downloads-root` | Downloads | Download queue, limits and priority controls |
| `ui/suggestions.js` | `#suggestions-root` | Models (above `#models-root`) | Model suggestions |
| `ui/harness.js` | `#harness-root` | Folders (below the folder cards) | Harness visibility |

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
- The Downloads UI owns the limits form and the `resumeOnLaunch` checkbox; `system.js` owns `systemOverrides` and the **Start when I sign in** / **Quit Hydra LLM Studio** controls.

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

## 8. Docker and development conventions

- One compose project per test run: `HYDRA_PORT=1808X HYDRA_DATA_DIR=./hydrallmstudio-data-test docker compose -p hydra-test up -d --build`, then `docker compose -p hydra-test down` when done. Never use the default `18765` port for tests.
- Docker image build runs `bun run typecheck`; keep it green. The app runs as non-root `bun`; `/data` and `/tmp` are the only writable places. `HOME=/tmp`.
- The compose service has `read_only: true`. Do not write inside `/app` at runtime. Anything you persist belongs under `getDataDir()`.
- The Ollama service profile (`--profile ollama`) uses a shared volume on `/data/ollama`, `OLLAMA_MODELS=/data/ollama`, and (for throttled pulls) `HTTPS_PROXY=http://hydra:8888` pointing at the app's tunnel. Do not publish Ollama's port beyond `127.0.0.1`.
- Tests: `bun test` must stay fast and offline. Use temp dirs via `HYDRA_DATA_DIR` and `Bun.serve({ port: 0 })`. Reset module state with `resetConfigCache()` where needed.
- Commit messages: conventional commits (for example `feat(downloads): ...`). Keep `bun.lock` in sync with `package.json`.

## 9. Download engine, downloads API, Hugging Face

### Engine (`src/engine/`)

- `limiter.ts`: `MB = 1_000_000`. `TokenBucket` (one per job; the rate is passed on every `take()` so config changes apply to the next chunk; burst = max(rate x 0.1 s, 64 KB)). `PriorityRateLimiter` (shared total budget; priority waiters are served before normal waiters, FIFO within a class; rate comes from a provider function that reads `getConfig().limits`; null = unlimited). Helpers: `jobRatePerSec(limits, priority)` (min of the job rate and the total rate), `totalRatePerSec(limits)`, `DownloadAbortedError`, `sleep(ms, signal)`.
- `file.ts`: `downloadFile(options)` writes `<target>.part`, resumes with `Range`, falls back to a fresh write on HTTP 200, accepts a complete `.part` on HTTP 416, splits large network reads into consume pieces, verifies SHA-256 before renaming (a mismatch removes the part), retries network / 429 / 5xx twice with backoff, keeps the `.part` on abort. Exports `DownloadHttpError` (with `status`, `retryable`), `partPathFor`, `hashFile`. `hashFile(path, signal?, onProgress?)` reads the file once in 4 MB chunks and calls `onProgress(hashedBytes, totalBytes)` at most every 500 ms and once at the end; verification progress comes in `DownloadProgress.checkBytesDone` / `checkBytesTotal` (only during phase `verifying`).
- `queue.ts`: `DownloadManager` manages jobs. One job = one file. Statuses: `queued | running | paused | done | error | cancelled`. Phase: `downloading | verifying | null`. Job shape:

  ```ts
  interface DownloadJob {
    id: string; provider: string; model: string; file: string; url: string;
    priority: boolean; status: JobStatus;
    bytesDone: number; bytesTotal: number; speedBps: number;
    error: string | null; targetPath: string;
    sha256: string | null; verified: boolean | null; phase: JobPhase | null;
    checkBytesDone: number; // bytes hashed so far while phase is "verifying" (0 otherwise)
    autoResume?: boolean; // true on paused jobs interrupted by shutdown or crash so launch can resume them
    createdAt: string; updatedAt: string; finishedAt: string | null;
    meta?: { repo?: string; revision?: string; license?: string | null; gated?: boolean | string | null };
  }
  ```

  - Jobs start priority-first then FIFO, at most `config.maxParallel` at a time. Limits and maxParallel are re-read while jobs run. Auth headers are built at request time (`headersForJob(job.provider)`) and never stored on a job or in state files.
  - State is saved atomically to `<DATA_DIR>/downloads.json` (debounced). On restart, jobs saved as `running` from a crash become `paused` with `autoResume: true`; on shutdown, running jobs become `paused` with `autoResume: true`. When `config.resumeOnLaunch` is true (default), loading converts `paused` jobs with `autoResume: true` to `queued` (normal scheduler resumes them) and clears the marker; jobs paused by hand have no marker and stay paused, and when `resumeOnLaunch` is false interrupted jobs stay paused. `queued` jobs start again.
  - Methods: `enqueue(spec)`, `snapshot()` -> `{ jobs, activeCount, totalSpeedBps, counts, limits, maxParallel }`, `setPriority(id, priority)` (queued/running only), `action(id, "pause" | "resume" | "retry")`, `removeOrCancel(id)`, `clearFinished()`, `shutdown()`, `loadOnLaunch()`. Errors: `JobActionError` with `status` 404 / 409 / 400.
  - `getDownloadManager()` returns the API singleton and eagerly loads state on creation (`loadOnLaunch()`), so startup can resume interrupted jobs without waiting for `/api/downloads`; `resetDownloadManagerForTests()` resets it.
- `sidecar.ts`: when a job with `meta.repo` completes, `<model folder>/hydra-model.json` is created or updated: `{ provider, repo, revision, model, license, gated, files: [{ path, size, sha256, verified }], completedAt, updatedAt }`. `path` is repo-relative. The model scanners read this file (and scan for `*.gguf`) to list downloaded models. Completed files are never deleted by the manager; cancelling deletes only the `.part`.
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
- Ollama (`src/providers/ollama.ts`, `src/routes/ollama.ts`): plain file pulls can reuse the manager by enqueueing jobs with `provider: "ollama"`; pulls through the Ollama API need their own progress adapter. Limits are read from `getConfig().limits`; keep `hydra.updateConfig` the single place where they change.
- Suggestions: reuse `searchModels` / `getModelInfo` (sizes in `files[].size`) for fit scoring. `ui/suggestions.js` mounts into `#suggestions-root` and can send users to `#models` for downloading.

### UI modules

- `ui/models.js` mounts into `#models-root`: search form, GGUF toggle, collapsible token form, result cards, model detail with file checkboxes, selection toolbar, priority checkbox and Download button. Starting a download sets `location.hash = "#downloads"`.
- `ui/downloads.js` mounts into `#downloads-root`: ongoing downloads list (`#dl-active-list`) above the limits form (No limit switch, Total MB/s, Per-download MB/s, Priority MB/s, Parallel 1-10). The list groups `running`, `queued`, `paused` and `error` jobs from `GET /api/downloads` by model repo, with an overall progress bar, saved/total size, percent, speed and time left per group. Each file row shows its own progress bar, size, percent, speed or phase (`verifying` shows "Checking file" with checked size, percent, check speed and time left), and Pause / Resume / Retry / Cancel or Remove actions. While a file is being checked, its bar shows how far the SHA-256 check has got. `totalSpeedBps` in the snapshot counts downloading jobs only. Group actions pause, resume, retry failed or cancel all jobs for that repo. Running Ollama pulls from `GET /api/ollama/pulls` show under "Ollama pulls" with **Stop waiting**. It refreshes when the tab is shown and polls every 1 s only while the tab is visible. Rows update in place instead of rebuilding the list, so scroll position and button focus stay while progress updates. Saving the limits form sends only changed fields; editing Per-download alone lets the server apply the 2x priority rule.
- CSS for both modules is at the end of `ui/styles.css` under the "Models panel (Hugging Face) and Downloads panel" header (`.hf-*` and `.dl-*` classes).

## 10. Ollama provider, pulls API and throttling tunnel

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
- `OLLAMA_MODELS=/data/ollama` stores models in the shared data volume (`/data/ollama` on the host: `${HYDRA_DATA_DIR:-./hydrallmstudio-data}/ollama`).
- `HTTPS_PROXY=http://hydra:8888`, `NO_PROXY=localhost,127.0.0.1,hydra,ollama`: Ollama pulls pass through the app's tunnel, so the total limit applies to them.
- The `hydra` service sets `HYDRA_OLLAMA_URL` (default `http://ollama:11434`) and `HYDRA_TUNNEL_PORT=8888`.
- Without the profile, the Downloads tab shows that Ollama is not reachable and how to start it (or set `HYDRA_OLLAMA_URL` for an Ollama on the host).

### UI module

- The `ui/ollama.js` module and `#ollama-root` form were removed in 0.2.0. Ollama pulls are started from model cards in **Models** and **Library**, with progress on each card; see section 16. The `/api/ollama/*` routes are unchanged.

## 11. Harness visibility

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
- The live Ollama check is read-only: `getOllamaStatus({ url?, timeoutMs?, fetchImpl? })` calls `GET <url>/api/tags` (1.2 s timeout) and never throws. URL order: `HYDRA_OLLAMA_URL`, `providerOptions.ollama.url`, then `http://ollama:11434` in Docker or `http://127.0.0.1:11434` locally. It shares the env var and defaults with the Ollama provider.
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

### UI module

- `ui/harness.js` mounts into `#harness-root` in the Folders panel: Docker note, harness reference cards (env var, default host folder for the selected OS), downloaded model cards with app path, host path, and one visibility row per harness with state badge and reason. **Show commands** opens copy-paste commands with Windows / macOS / Linux tabs and a Copy button. Polls about every 4 s only while the Folders panel is visible and refreshes when the tab is opened. CSS is at the end of `ui/styles.css` under the "Harnesses & model visibility (Folders panel)" header (`.harness-*`, `.hm-*` classes).

## 12. ModelScope and suggestions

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
- `ui/models.js` now has a provider switch (Hugging Face | ModelScope) in the Models header. Search, model files, downloads and the token form use `/api/huggingface/*` or `/api/modelscope/*` and `/api/providers/<provider>/token` according to the selected provider. Switching providers resets search results and detail. CSS is at the end of `ui/styles.css` under the "Model suggestions and provider switch (Models panel)" header (`.hf-provider-*`, `.sg-*` classes).

## 13. Model browser and lookup rate limiting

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
- A lookup note under the search row shows the active provider's limit, free slots now and cache minutes from `/api/lookups`; it refreshes after every lookup. 429 errors appear as a notice with the server message, which includes the wait time. CSS is at the end of `ui/styles.css` under the "Model browser: sort control, lookup limit note, load more" header (`.hf-sort-select`, `.hf-lookup-note`, `.hf-more`, `.hf-end-note`).

## 14. Chat harness and installer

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

Errors before streaming (unreachable server, model missing, HTTP error) return a normal JSON error with status 503, 404 or 502. In that case the user message and an assistant message with `error: true` are saved. A mid-stream failure sends an `error` event and saves the partial text (or the error text when no text arrived) with `error: true`. When the client stops the request, the partial text that arrived is saved as a normal assistant message. When a reply finishes with no text (for example when Max tokens cuts off thinking), an assistant message with empty content and its `finishReason` is saved. The UI shows it as `(The model returned an empty reply.)`; empty assistant messages are not sent back to the model and are left out of compaction.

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
- CSS is at the end of `ui/styles.css` under the "Chat harness and installer" header (`.chat-*`, `.inst-*`). Tests: `tests/chat.test.ts` and `tests/install.test.ts`.

## 9. Hydra LLM Studio 0.2.0 additions

Version 0.2.0 renames the app to **Hydra LLM Studio** (package `hydrallmstudio`, `APP_NAME = "hydrallmstudio"`, `APP_TITLE = "Hydra LLM Studio"`, version `0.2.0` in `src/core/version.ts`). Existing `HYDRA_*` environment variables and the `window.Hydra` UI global stay for compatibility. The default data folder is `./hydrallmstudio-data` from source. The packaged executable uses a per-user data folder (`userDataDir()` in `src/core/config.ts`): `%LOCALAPPDATA%\HydraLLMStudio` on Windows, `~/Library/Application Support/HydraLLMStudio` on macOS, and `$XDG_DATA_HOME/hydrallmstudio` or `~/.local/share/hydrallmstudio` on Linux. `HYDRA_DATA_DIR` overrides both. Where sections above show the old name or default folder, this section wins.

### 9.1 Environment variables added in 0.2.0

| Variable | Read by | Meaning |
|---|---|---|
| `HYDRA_ALLOWED_HOSTS` | request guard | Extra host names accepted in `Host` (and matching `Origin`), comma or space separated, no scheme or port. Default empty. |
| `HYDRA_LLAMA_SERVER_BIN` | llama-server manager | Full path to `llama-server` or `llama`. Highest priority for binary lookup. |
| `HYDRA_OLLAMA_LIBRARY_URL` | Ollama library browser | Base URL for the online Ollama library pages. Default `https://ollama.com`. Tests point it at a local mock. |
| `HYDRA_UI_DIR` | static files | UI folder override. Otherwise `resolveUiRoot()` checks `<moduleDir>/ui` (inside the exe this is the embedded UI), `<moduleDir>/../ui`, `<exe dir>/ui`, then the source `ui/` folder. |
| `HYDRA_NO_WINDOW` | server | Set to `1` to skip opening the app window and the Windows tray icon on startup (tests, headless use). Docker never opens a window. A second start with this set only prints the running URL and exits. |

`isPackagedExecutable()` returns true when the running file is named `HydraLLMStudio.exe` or `hydrallmstudio`; only then does `getDataDir()` use `userDataDir()`. Source runs, tests and Docker keep their existing defaults.

Single instance (`src/server.ts`, `src/window.ts`): when Hydra LLM Studio already runs on the target port, a new normal start opens (or reopens) the app window at the running server URL and exits 0. It does not start a second server or fail with a port error. A start with `--background`, `HYDRA_NO_WINDOW=1` or in Docker exits without opening a window (the headless modes only print the running URL). A port held by another program still fails normally (on Windows, a native startup error message box shows the error and `app.log` path). In a normally launched instance on Windows with a tray icon, closing the app window keeps the server and downloads running; the tray menu opens the window again (`POST /api/desktop/open-window`) or quits fully (`POST /api/desktop/quit`). On other systems, or when the tray helper does not start, closing the app window shuts it down (`onWindowClosed`). An early exit of the browser launcher never triggers shutdown by mistake.

System tray (`src/tray.ts`, Windows only): `startTray({ url, exePath?, logPath? })` returns `{ pid, close() }` or `null` (non-Windows, PowerShell not found, first spawn failure). It runs a hidden Windows PowerShell WinForms helper (`-NoProfile -NonInteractive -Sta -WindowStyle Hidden -EncodedCommand`, UTF-16LE base64) that shows a notification-area icon with a menu: **Open Hydra LLM Studio** (also double-click) posts `/api/desktop/open-window`; **Quit Hydra LLM Studio** posts `/api/desktop/quit`. The helper checks `GET /api/health` every ~6 s and stops after 3 consecutive failures (about 18 s) when the server stops. It watches for `TaskbarCreated` with an `Add-Type` NativeWindow subclass and makes the icon visible again after an Explorer restart. The helper script wraps its body in a top-level try/catch: an error writes `Hydra tray helper error: ...` to stderr and exits 1, and a normal stop writes a short stop note to stderr and exits 0. While the server runs, the helper is supervised: the server drains the helper's stderr (bounded tail), watches the child process exit, and classifies the exit with `classifyTrayExit()`. A clean tray-menu Quit or other clean stop is expected and does not restart; a clean health-check stop is expected but starts one fresh helper because the server still runs; anything else is logged as `exited unexpectedly` and restarts with backoff. Stderr is parsed for the stop message; PowerShell CLIXML stderr framing is ignored and decoded; numeric-only noise such as `-1` is ignored. Each exit is logged as `[tray]` lines in the console/app log and as timestamped lines in `logPath` (the server passes `<DATA_DIR>/tray.log`; capped at 64 KB, old content trimmed, write errors ignored). A restart starts a new helper after ~1 s. If a helper exits in under 30 s, the delay doubles up to 30 s (1, 2, 4, 8, 16, 30, 30, ...); after 30 s of stable running the delay and attempt count reset to 1 s and 1. A failed start is logged and retried the same way; the handle stays non-null and the desktop actions stay registered while a new helper starts. `close()` (server shutdown) stops the helper, cancels a pending restart timer, and never restarts it. Pure exit helpers `formatTrayExitReason`, `parseTrayStopMessage` and `classifyTrayExit`, and the injectable `createTraySupervisor` factory, are exported for tests. `buildTrayScript`, `encodePowerShellCommand` and `powershellExePath` are exported. `setDesktopActions({ openWindow, quit })` registers the server controls; `desktopOpenWindow()` returns null and `desktopQuit()` returns false without them. Routes (`src/routes/desktop.ts`): `POST /api/desktop/open-window` -> `{ ok: true, opened, kind, browser? }` (`kind` is `window`, `browser`, `none` or `already-open`), `POST /api/desktop/quit` -> `{ ok: true }` then the server stops after ~250 ms; both return 409 when desktop controls are not registered. `GET /api/desktop/startup` -> `{ ok: true, supported, enabled, path?, reason? }`; `PUT /api/desktop/startup` body `{ enabled: boolean }` -> same shape, creates or removes `%APPDATA%/Microsoft/Windows/Start Menu/Programs/Startup/Hydra LLM Studio.lnk` for the packaged Windows exe with argument `--background` (400 bad body, 409 outside the packaged Windows app or in Docker, 500 on PowerShell failure). `src/core/startup-shortcut.ts` exports `startupFolder`, `startupShortcutPath`, `startupPowerShellPath`, `getStartupStatus`, `setStartupEnabled`, `StartupShortcutError`, `STARTUP_SHORTCUT_NAME` and `STARTUP_ARGUMENT`. `src/server.ts` registers them only for a loopback desktop launch with a tray icon, and tracks one window: closing it with a tray active logs that the app stays in the tray, and Open shows the window again. The window tracks the Edge/Chrome child; closing the window stops downloads only when no tray is active.

App log and startup errors (`src/core/app-log.ts`, `src/core/error-dialog.ts`): `installAppLog({ logPath? })` wraps `console.log`, `warn` and `error`, mirrors each call to `<DATA_DIR>/app.log` with an ISO timestamp (single line capped at 8,000 chars, file capped at 256 KB on whole lines, errors ignored, never throws, mode 0600) and returns `{ logPath, maxBytes, close() }`. The server installs it before the first startup message. On Windows, a `Bun.serve` failure that is not another Hydra instance shows a native message box with the error and log path (`showStartupErrorDialog`, hidden PowerShell WinForms, 120 s bound) unless Docker or `HYDRA_NO_WINDOW=1`. `--background` in argv starts the server, tray and desktop actions with no app window; desktop/background startup calls `getDownloadManager()` so the saved queue loads and can auto-resume. The default-browser fallback hides the `cmd` window on Windows.

Start at sign-in (`src/core/startup-shortcut.ts`): supported on the packaged Windows exe only (not Docker). Creates or removes `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Hydra LLM Studio.lnk` with target `process.execPath`, arguments `--background` and working directory = exe folder through a hidden PowerShell `WScript.Shell` call; paths pass through environment variables, not script text.

Windows packaging and CI: `scripts/build-exe.ts` passes `--windows-hide-console` and Windows metadata flags (`--windows-icon` from `assets/hydra.ico`, title, publisher, description, copyright and version `x.y.z.0` from `package.json`) on Windows. `installer/windows/HydraLLMStudio.iss` adds a default-checked `startup` task creating `{userstartup}\Hydra LLM Studio.lnk` with parameters `--background`. `.github/workflows/windows.yml` runs typecheck, tests, the exe build and the installer build on Windows; `.github/workflows/release.yml` attaches the exe and installer to a `v*` GitHub release. Builds remain unsigned.

### 9.2 Request guard (`src/core/request-guard.ts`)

`createApp()` calls `checkRequest(req)` before every route and static file.

- `Host` must parse and be loopback (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1` in brackets) or in `HYDRA_ALLOWED_HOSTS`. Otherwise 403.
- `Origin`, when present, must be `http:`/`https:` and its `host` must equal the `Host` header exactly and be an accepted host. `null` origin is refused. Otherwise 403.
- `Sec-Fetch-Site: cross-site` is refused with 403.
- `POST`/`PUT`/`PATCH`/`DELETE` with a body (non-zero `Content-Length` or `Transfer-Encoding`) must have media type `application/json`; otherwise 415. A body-less request needs no content type.
- API failures use JSON `{ "error": "message" }`; static failures are plain text.
- Server startup prints a warning when `HOST` is not loopback.

### 9.3 Chat settings, workspace, compaction and streaming

`Chat` gains `workspace: string | null` and `settings: ChatSettings`. `ChatSummary` gains `workspace`. Stored file version is 2; corrupt `chats.json` is renamed `chats.json.corrupt-<ms>` and the store starts empty. Files are saved atomically with mode `0600`.

`ChatSettings` defaults and limits (`src/chat/store.ts`):

| Field | Default | Range |
|---|---|---|
| `systemPrompt` | `""` | string up to 8,000 chars (NUL refused), trimmed |
| `temperature` | `0.7` | 0–2, rounded to 2 decimals |
| `topP` | `0.9` | 0–1, rounded to 2 decimals |
| `topK` | `40` | integer 0–200 |
| `maxTokens` | `0` | integer 0–131072 (0 = server default) |
| `contextSize` | `8192` | integer 512–131072 |
| `seed` | `null` | `null` or integer 0–2147483647 |
| `maxSteps` | `6` | integer 1–20 |

- `POST /api/chats` and `PATCH /api/chats/:id` accept `workspace` (absolute existing folder path or `null`; relative, missing, non-folder or `..` paths → 400) and `settings` (partial patch for PUT-style merge on create from defaults; unknown keys and out-of-range values → 400).
- `PUT /api/chat/settings` accepts `llamacppUrl` and/or `llamaServerBin` (absolute path, ≤500 chars, no control characters; empty string resets). Returns `{ ok, llamacppUrl, effectiveLlamacppUrl, llamacppUrlSource, llamaServerBin }`.
- `buildBackendTurns(chat, settings, workspace)` (exported from `src/routes/chat.ts`): adds a system turn with `systemPrompt` and, when a workspace is set, the workspace note; takes up to the last 40 non-error non-empty messages; trims the oldest to fit `contextSize` after reserving `max(256, min(maxTokens > 0 ? maxTokens : 1024, floor(contextSize / 4)))` and system tokens; always keeps the newest message; maps `summary: true` messages to `{ role: "user", content: "Summary of the earlier conversation in this chat:\n<summary>" }`. Assistant replies with empty content are kept as stored history entries but are not sent back to the model. When a reply has text before a tool round, the saved text and the next round are joined with a newline. The chat UI estimate counts the current system prompt and workspace note too, and the tool-step estimate states the 64 KB (about 16,000 token) read limit instead of giving a fixed per-round figure.
- Per-chat lock: one stream or compaction per chat. A second request gets 409. Deleting a busy chat also gets 409.
- `POST /api/chats/:id/messages` events (NDJSON): `delta`, `tool` (`{ name, summary, ok }`), `notice` (`{ message }` for the step limit or the token limit), `done` (`{ message, chat, finishReason }`), `error`. Saved assistant messages gain `toolsUsed: string[]` and `finishReason: string | null`.
- Tool loop: when a workspace is set, `WORKSPACE_TOOL_SPECS` are sent to the backend. Tool calls run server-side (`executeWorkspaceTool`), the result is sent back as a `tool` turn, and the loop continues while `step < settings.maxSteps`; then a `notice` is sent and the reply is saved. Without a workspace no tools are sent.
- Backends (`src/chat/backends.ts`): `streamChatRound()` yields `delta`, `tool_calls` (`{ calls: [{ id, name, arguments }] }`) and `done` (`{ finishReason }`); supports Ollama tool calls and OpenAI SSE/aggregated tool calls. `ollamaOptionsFromSettings()` maps temperature, topP, topK (>0), maxTokens (>0 → `num_predict`), contextSize (`num_ctx`) and seed. `openAiParamsFromSettings()` maps temperature, topP, maxTokens (>0 → `max_tokens`) and seed. `openChatStream()` remains as a text-only wrapper.
- `POST /api/chats/:id/compact`: body `{ keepRecent?: 2 (integer 0–50), provider?, model? }`. Uses the chat's model (or overrides) to summarize all older non-error messages (transcript capped near 60,000 chars), then `store.applyCompaction()` replaces them with one `summary: true` assistant message plus the kept recent messages. Returns `{ chat, removed, summaryMessage }`. 400 when there is no model or nothing to remove; 409 while busy; 502 on an empty summary.
- Workspace (`src/chat/workspace.ts`): `WORKSPACE_TOOL_SPECS` (`workspace_list`, `workspace_read`, `workspace_write`), `executeWorkspaceTool(root, name, args)`, `listWorkspace`, `readWorkspaceFile`, `writeWorkspaceFile`, `isWorkspaceFolder`, `isPathInside`, `workspaceSystemNote`. Limits: read ≤ 64,000 bytes and no NUL byte; write ≤ 128,000 bytes and no NUL; list ≤ 200 entries; symlinks skipped in lists; existing paths and write parents must resolve inside the real root; writing through a symlink is refused.
- Token estimate (`src/chat/tokens.ts`): `estimateTokens(text) = text ? max(1, ceil(text.length / 4)) : 0`; `estimateChatTokens` skips error notices.

### 9.4 Local library and Ollama library

- `GET /api/library` → `LibrarySnapshot` from `buildLibrary()`: `files` (scanned GGUF models plus `inUse: boolean`), `ollama` (`{ reachable, url, error, models, totalBytes }`), `folders` (one per provider: `provider, label, path, hostPath, persistent, exists, fileCount, totalBytes, freeGB, totalGB`), `totals` (`fileCount, fileBytes, ollamaCount, ollamaBytes, totalBytes`).
- `DELETE /api/library/files` body `{ key }`: only keys returned by the server scan; 404 unknown, 409 when the managed llama-server serves that file, 400 bad body; returns `{ ok, key, path, name, freedBytes }`.
- `GET /api/ollama/library?q=&sort=popular|newest` → `{ models, query, sort }`; `q` ≤ 100 chars, `sort` must be `popular` or `newest` (400 otherwise). Reads `ollama.com/search?q=&o=` or `ollama.com/library?o=`, parses model cards (`name`, `description`, `pulls`, `pullLabel`, `tagsCount`, `capabilities`, `sizes`) with `parseOllamaSearchHtml()`.
- `GET /api/ollama/library/:name` → `{ model, tags }`; tags are parsed with `parseOllamaTagsHtml()` (`tag`, `label`, `sizeLabel`, `sizeBytes`, `context`, `digest`). Invalid names → 400; missing model or empty tags → 404; network errors → 502. Results are cached in memory for 5 minutes.
- Pure helpers exported for tests: `parseOllamaSearchHtml`, `parseOllamaTagsHtml`, `parseSizeLabel`, `decodeHtmlEntities`, `clearOllamaLibraryCacheForTests`. The parsers accept both the older card markup (`title="... downloads"`, `N tags`) and the live text format (`122M Pulls`, `93 Tags`, `<div title="...">`), and merge repeated tag anchors so a short link does not hide size/context/digest details of the detailed card.

### 9.5 Managed llama-server

- `src/engine/llama-server.ts`: `resolveLlamaServerBinary()` order is `HYDRA_LLAMA_SERVER_BIN`, saved `providerOptions.llamacpp.serverBin`, `PATH` (`llama-server`, then `llama`), then known folders. Windows known folders: `%LOCALAPPDATA%/Microsoft/WinGet/Links`, `~/.local/bin`, `~/.llama-app`. macOS/Linux: `~/.local/bin`, `~/.llama-app`, `/usr/local/bin`, `/opt/homebrew/bin`, `/usr/bin`. Style is `llama-server` or `llama` from the file name.
- Argv is fixed: `[bin, "-m", modelPath, "--host", "127.0.0.1", "--port", String(port), "-c", String(contextSize)]`; for style `llama`, insert `"serve"` after the binary. No shell.
- `LlamaServerManager.start({ key, port?, contextSize? })`: key must be a scanned, non-mmproj model; port 1024–65535 (default 8081); contextSize 512–1048576 (default 8192); 409 if already starting/running. Sets `providerOptions.llamacpp.url = http://127.0.0.1:<port>`. Polls `GET /v1/models` (30 s timeout, 400 ms poll). Caps `outputTail` at 4,000 chars with ANSI stripped. Process exit switches to `error` with the exit code (or `stopped` on code 0). `stop()` kills and resets; `shutdown()` stops without waiting and runs on server shutdown.
- State: `{ status: "stopped"|"starting"|"running"|"error", pid, modelKey, modelPath, modelName, port, contextSize, startedAt, finishedAt, error, outputTail, binary, binaryStyle, chatUrl, chatUrlFromEnv }`.
- Routes: `GET /api/llama-server` returns `{ server, binary, inDocker }`; `POST /api/llama-server/start` (`{ key, port?, contextSize? }`) returns 202 `{ server }`; `POST /api/llama-server/stop` returns 200 `{ server }`.
- Test hooks: `resetLlamaServerManagerForTests(options?)`; `LlamaServerManager` accepts `spawn`, `fetchImpl`, `scan`, `resolveBinary`, `pollIntervalMs`, `readyTimeoutMs`.

### 9.6 Backups

- `src/core/backup.ts`: backups live in `<dataDir>/backups/backup-YYYYMMDD-HHMMSS-mmm-<6 hex>.json`, up to `MAX_BACKUPS = 20` (oldest removed by mtime then name). Payload: `{ format: "hydrallmstudio-backup", version: 1, createdAt, app: { name, version }, reason, config, chats }`. `config` is copied with provider option keys matching `/token|secret|password|api[_-]?key/i` removed. Model files and workspace contents are not included.
- `restoreBackup(name)` validates the name (`^backup-[A-Za-z0-9-]+\.json$`), JSON, format, version ≤ 1, and presence of `chats`/`config`. It makes a `before-restore` safety backup first, replaces config (`replaceConfig`) and chats (`replaceAll`), and returns `{ ok, backup, chats, safetyBackup }`.
- Routes: `GET /api/backups`, `POST /api/backups` (`{ reason? }`, empty body allowed) → 201, `POST /api/backups/:name/restore`, `GET /api/backups/:name/download`, `DELETE /api/backups/:name`. Bad names → 400, missing → 404.

### 9.7 UI and tests

- `PANEL_IDS` is now `chat`, `models`, `library`, `downloads`, `folders`, `install`, `system`, `backup`; the default tab is `chat`. `ui/library.js` and `ui/backup.js` are optional modules alongside the others.
- Chat UI: workspace bar and folder picker modal (reuses `GET /api/fs/list`), Chat settings panel with sliders and pre-save estimate boxes, Server panel (URL + llama-server path), **Start llama-server** panel, **Compact**, streaming tool/notice rendering, summary and token-limit message styles.
- Library UI: local totals, folder cards, Ollama model list with delete, GGUF list with delete, Ollama library search/sort, model cards, tags and Pull. Backup UI: create, list, download, restore (reloads page), delete.
- System UI adds **Disks and volumes** from `system.disks` and marks the volume that holds `system.dataDir`. It also has the app controls card: **Start when I sign in** (calls `/api/desktop/startup`, disabled with a reason when unsupported) and **Quit Hydra LLM Studio** (confirms, POSTs `/api/desktop/quit`, handles 409 in headless mode).
- Tests added: `tests/request-guard.test.ts`, `tests/chat-features.test.ts`, `tests/library.test.ts`, `tests/ollama-library.test.ts`, `tests/llama-server.test.ts`, `tests/backup.test.ts`, `tests/disks-static.test.ts`. Desktop lifecycle tests: `tests/app-log.test.ts`, `tests/error-dialog.test.ts`, `tests/startup-shortcut.test.ts`, `tests/startup-route.test.ts`, `tests/startup-resume.test.ts`; `tests/tray-supervisor.test.ts` covers exit classification, retries and stderr noise.

## 16. 0.2.0 additions: Models browser, Library tabs, Downloads settings, Online providers

### Online providers (`src/providers/online.ts`, `src/routes/online.ts`)

- Providers: `openrouter`, `freellmapi`, `anthropic`, `openai`. Keys live in `config.providerOptions.<id>.key`, the FreeLLMAPI address in `config.providerOptions.freellmapi.url`. Any safe provider key is allowed by `setProviderOption` / `removeProviderOption` (`/^[a-z0-9][a-z0-9_-]{0,31}$/`).
- Base URLs: OpenRouter `https://openrouter.ai/api/v1`, Anthropic `https://api.anthropic.com/v1`, OpenAI `https://api.openai.com/v1`, FreeLLMAPI `http://127.0.0.1:3001` (or the saved URL). Test/dev overrides: `HYDRA_OPENROUTER_URL`, `HYDRA_FREELLMAPI_URL`, `HYDRA_ANTHROPIC_URL`, `HYDRA_OPENAI_URL` (`normalizeOnlineUrl` accepts http(s) only, no credentials, query or hash, max 500 chars).
- Exports: `ONLINE_PROVIDER_IDS`, `ONLINE_PROVIDER_LABELS`, `ONLINE_FEATURES`, `getOnlineKey`, `maskOnlineKey` (`abc…wxyz`, `••••` for keys up to 8 chars), `onlineBaseUrl`, `anthropicHeaders`, `parseOpenRouterModels`, `parseFreeLlmApiModels`, `parseAnthropicModels`, `parseOpenAiModels`, `loadOnlineProvider`, `getOnlineSnapshot`, `detectLocalApis`.
- Parsers keep chat models only: ids matching embedding/audio/image/video patterns are skipped, and OpenRouter models whose `output_modalities` excludes `text` are skipped. Models carry `{ id, name, contextLength, free, features, pageUrl }`; features are drawn from provider metadata and name patterns (`tools`, `vision`, `reasoning`, `code`, `embeddings`, `audio`).
- `detectLocalApis()` sends read-only GET probes (2 s timeout) to Ollama (`/api/tags`), FreeLLMAPI (`/v1/models`), the saved llama.cpp URL and local `127.0.0.1:8081`, `1234`, `1337`, `8000` (`/v1/models`). Only reachable services are returned: `{ id, label, url, reachable: true, modelCount, models (first 30), chatProvider: "ollama"|"llamacpp"|"freellmapi", chatUrl, hint }`.
- Routes: `GET /api/online` -> `{ providers, detected }`; `GET /api/online/detect` -> `{ detected }`; `GET /api/online/:provider/models` -> `{ provider, models, status, error }`; `PUT /api/online/:provider` body `{ key?, url? }` (url only for `freellmapi`; key trimmed, max 512 chars, no whitespace, empty clears) -> `{ ok: true, keyConfigured, keyMasked, url }`; `DELETE /api/online/:provider/key` -> `{ ok: true, keyConfigured: false, keyMasked: null }`. Unknown provider 404; unknown body fields 400.
- Redaction: `publicConfig()` (`src/routes/config.ts`) and `backupConfig()` (`src/core/backup.ts`) treat option keys matching `/token|secret|password|api[_-]?key|^key$/i` as secret, so online `key` values return as `"set"` from `/api/config` and are stripped from backups. `/api/online` never returns a key, only `keyConfigured` and `keyMasked`.
- OpenRouter key check: `/models` is public, so when an OpenRouter key is saved `loadOnlineProvider` also probes `GET <base>/key` with Bearer auth. A 401/403 (or another non-OK answer) sets status `error` with the message "OpenRouter refused the API key" (or "Could not verify..."), keeps the public model list and sets `error`; it never reports `connected`. Anthropic and OpenAI are checked by their `/models` response.
- Chat backends (`src/chat/backends.ts`): `openrouter`, `freellmapi` and `openai` use the OpenAI-compatible `/chat/completions` SSE path (with tool calls); `anthropic` uses native Messages streaming (`x-api-key`, `anthropic-version: 2023-06-01`, `max_tokens`, system turn, tool_use / tool_result blocks). `GET /api/chat/models` lists six backends: `ollama`, `llamacpp`, `openrouter`, `freellmapi`, `anthropic`, `openai`; chat provider ids accept all six.
- Model-aware sampling (`src/chat/backends.ts`): `isOpenAiReasoningModel(model)` matches o-series and GPT-5 ids (with or without a vendor prefix). For `openai` and `openrouter`, those models omit `temperature`, `top_p` and `seed`; `openai` sends `max_completion_tokens` instead of `max_tokens`. Anthropic requests clamp `temperature` and `top_p` to 0..1 (Hydra's slider allows temperature up to 2).
- Install catalog (`src/install/catalog.ts`) adds `freellmapi`, `claude-code` and `codex-cli` with fixed server-side argv, installed detection and update methods; client input still never supplies command text. On Windows, FreeLLMAPI adds runnable winget Microsoft Store methods: `winget` (`winget install --id 9PBN6G8K2B7F --source msstore --exact --accept-source-agreements --accept-package-agreements`) and `winget-update` (`winget upgrade --id 9PBN6G8K2B7F --source msstore --accept-source-agreements --accept-package-agreements`). The Docker `cli` and `update` methods stay copy-only on Windows.
- UI: new **Online** tab (`ui/online.js`, `ui/styles-online.css`). It shows detected local APIs, provider key forms, per-provider model browsers (search, free-only, feature filter, sort, Show more in pages of 60) and a **Tools** section from `/api/install`. **Use in Chat** stores `localStorage["hydra.chat.pendingModel"] = { provider, model }` and opens `#chat`; `ui/chat.js` consumes and removes it on show/load. Model cards only offer **Use in Chat** when the provider has a saved key and `status.state === "connected"` (otherwise they show "Save a key to chat" or "Key not verified"). Detected llama.cpp-family APIs save `llamacppUrl` through `PUT /api/chat/settings`, then set the pending model and open `#chat`; connected FreeLLMAPI detection sets the pending model (`freellmapi`) directly. Tool cards show **Install** or **Update** for the first runnable method (update method when installed), call `POST /api/install/run` with `{ tool, method }` after a confirm dialog, poll `GET /api/install/jobs/:id`, show the job badge and last 4,000 characters of output, and refresh `/api/install` when done; **More options** opens the Install tab. On coding errors, `ui/online.js` keeps the job output visible and reports a lost connection after five failed polls.

### Models browser (`src/providers/model-meta.ts`, `src/routes/models.ts`, `ui/models.js`, `ui/suggestions.js`)

- `model-meta.ts`: `MODEL_FEATURES`, `deriveModelFeatures`, `estimateParamsB`, `estimateModelSizeBytes`, `modelPageUrl`. Hugging Face and ModelScope search/info results gain `url`, `pageUrl`, `features`, `paramsB`, `estimatedSizeBytes`; Hugging Face info adds `contextLength`; Ollama library models gain `pageUrl` and `features`. All fields are additive to the existing shapes.
- `GET /api/models/machine` -> `{ usableMemoryGB, memorySource, memoryLabel, ramGB, freeDiskGB, diskTotalGB, overridesApplied }` from `probeSystem()` and `usableMemory()`. It drives the **Fits this PC** filter (on by default) in `ui/models.js`.
- `ui/models.js`: source tabs for Hugging Face, ModelScope and Ollama library; card grid with clickable title and **Open page ↗** links, a Features section, feature chips, GGUF-only filter, Fits this PC filter, Uncensored only filter (client-side match of uncensored/abliterated words in name, tags and description), sorting, **Download** on cards with per-card progress and pause/resume/cancel from `/api/downloads`, and inline Ollama library sizes with pulls from `/api/ollama/pulls`. Starting a download no longer redirects to `#downloads`. `ui/suggestions.js` shows progress on its cards too. CSS: `ui/styles-models.css`.

### Library (`src/library/detect.ts`, `src/routes/library.ts`, `ui/library.js`)

- `GET /api/library/detect` -> `{ locations }` from `detectDefaultLocations()`. Candidates: `~/.ollama/models` (plus system Ollama stores on Linux) read via manifests; `HF_HOME`/`HUGGINGFACE_HUB_CACHE` and `~/.cache/huggingface/hub` and `%LOCALAPPDATA%/huggingface/hub`; ModelScope cache; LM Studio and Jan model folders. Each location: `{ provider, label, path, exists, configured, fileCount, totalBytes, files (up to 6 sample GGUF), ollamaModels?, note }`. Read-only; never throws on missing/unreadable folders.
- `src/harness/scan.ts` now also includes symlinked GGUF files (for example Hugging Face cache snapshots linked to blobs), while symlinked folders are still skipped.
- `ui/library.js`: tabs **Local models**, **Ollama**, **Hugging Face**, **llama.cpp**, **ModelScope**, **Ollama library** with counts; card grids for GGUF files and Ollama models; **Detect default locations** panel with **Use this folder** for GGUF locations (saved through `PUT /api/folders/:provider`); capability/installed filters and sort for Ollama library; **View tags / Hide tags** expands tag cards inside the selected Ollama library card (`grid-column: 1 / -1`) at the same scroll position; pulls start from tag cards with progress on the model card. Opening the Ollama library tab (including the first time, and the Ollama tab on `onShow`) always calls `loadPulls()`, so pulls started from Models show progress in Library. CSS: `ui/styles-library.css`.

### Downloads panel (`ui/downloads.js`, `ui/styles-downloads.css`)

- `#panel-downloads` holds the ongoing downloads list (`#dl-active-card`: grouped job rows with progress bars, live speed, time left and pause/resume/retry/cancel controls), the bandwidth and parallelism form (`#dl-limits-form`) and help cards with links to Models, Library and Online. The list updates rows in place on each poll, so it keeps scroll position and button focus and does not jump to the top. It has no model download box or installed model list; `ui/ollama.js` and `#ollama-root` were removed. The same progress also shows on the model cards that started each download or pull. Below the limits form is the **Resume interrupted downloads on launch** checkbox (`resumeOnLaunch`, default on), saved immediately through `PATCH /api/config`.
