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
- `roots`: data dir plus container paths of configured mounts, existing ones only.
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
