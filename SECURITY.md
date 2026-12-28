# Security

## Design

Hydra LLM Studio is a local tool for the user who runs it. It has no login and no user accounts. It is not built to be exposed to a network or the internet.

- **Local bind.** The server listens on `127.0.0.1:18765` by default (`HOST` and `PORT` change this). If `HOST` is not a loopback address, the server prints a warning at startup. Docker Compose publishes the port on `127.0.0.1` only. Do not expose it to the internet or an untrusted network.
- **Request guard.** Every request (API and UI files) passes `checkRequest()` in `src/core/request-guard.ts`:
  - The `Host` header must be a loopback name: `localhost`, `*.localhost`, `127.x.x.x` or `[::1]`. Other names are accepted only when listed in `HYDRA_ALLOWED_HOSTS` (for a trusted local reverse proxy or VPN). This blocks DNS-rebinding tricks and LAN access by host name.
  - If the browser sends an `Origin` header, it must match the `Host` header exactly. `Origin: null` and non-http(s) origins are refused.
  - Requests with `Sec-Fetch-Site: cross-site` are refused.
  - Requests with a body (`POST`, `PUT`, `PATCH`, `DELETE`) must use `Content-Type: application/json`; simple HTML forms and `text/plain` calls are refused with 415.
  - Refused host, origin and cross-site requests get 403. JSON API errors look like `{ "error": "..." }`; static responses are plain text.
- **Response headers.** HTML pages send a strict Content Security Policy (`script-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `connect-src 'self'`). Static responses send `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`. API JSON sends `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- **Data folder.** `config.json`, `chats.json` and backups are created with owner-only permissions where the OS supports it (`0600` files, `0700` folder). The default data folder is `./hydrallmstudio-data` when you run from source. The installed exe uses the per-user folder `%LOCALAPPDATA%\HydraLLMStudio` on Windows (`~/Library/Application Support/HydraLLMStudio` on macOS, `~/.local/share/hydrallmstudio` on Linux) so the install folder stays read-only. `HYDRA_DATA_DIR` overrides both. Keep the folder private: `config.json` holds saved provider tokens.
- **Secrets.** Saved provider tokens and online API keys (OpenRouter, FreeLLMAPI, Anthropic, OpenAI) are stored in `config.json` (online keys under `providerOptions.<provider>.key`). On Windows the `0600` file mode is not enforced by the file system; there, the protection of `config.json` depends on the permissions of your user profile folder. API responses redact tokens (`"set"`); `/api/online` returns only `keyConfigured` and a short non-reversible `keyMasked` form (`abc…wxyz`, or `••••` for short keys). Keys are never written to logs, error messages or the repository. Backups strip keys that look like tokens, secrets, passwords, API keys or `key`.
- **Chat workspaces.** A workspace is an optional folder per chat. Workspace tools are confined to that folder: paths must be relative, absolute paths and `..` are refused, symlinks are resolved and paths that leave the folder are refused, writes through symlinks are refused, reads are capped at 64 KB, writes at 128 KB, and listings at 200 entries. The model can still create and replace files inside the folder it is given. Use a dedicated folder and keep backups.
- **Managed llama-server.** Hydra LLM Studio runs `llama-server` (or `llama serve`) with a fixed argument list and no shell. It listens on `127.0.0.1` only. The binary path comes from `HYDRA_LLAMA_SERVER_BIN`, a saved absolute path, `PATH` or known install folders.
- **Online provider APIs.** The server calls OpenRouter, Anthropic and OpenAI at their official https endpoints, and FreeLLMAPI at its configured http(s) address (default `http://127.0.0.1:3001`). A saved key is sent only to its own provider as the auth header or `x-api-key`, never in a URL or log. `HYDRA_OPENROUTER_URL`, `HYDRA_FREELLMAPI_URL`, `HYDRA_ANTHROPIC_URL` and `HYDRA_OPENAI_URL` are test/dev overrides. The FreeLLMAPI URL must be http(s) without user name, password, query or `#` part. Model lists and requests are filtered to chat models (non-text output models are left out). Keys are entered by the user in the Online tab and can be removed there at any time.
- **Local API detection.** **Detect** in Online sends short, read-only GET probes (2 s timeout) to the configured Ollama URL, FreeLLMAPI address, the saved llama.cpp URL and local OpenAI-compatible ports (`127.0.0.1:8081`, `1234`, `1337`, `8000`). Only services that answer are listed, with model ids and one-click **Use in Chat**. Results are not stored.
- **Default-location detection.** **Detect default locations** in Library reads only the standard model folders for the current OS user (Ollama store, Hugging Face and ModelScope caches, LM Studio and Jan folders) plus cache paths from `HF_HOME`, `HUGGINGFACE_HUB_CACHE` and `MODELSCOPE_CACHE`. It lists GGUF file names/sizes and Ollama manifest names without changing config. **Use this folder** changes a provider's download folder only after the user clicks it.
- **Ollama library browser.** Reads public pages on `ollama.com`; it sends no user data. `HYDRA_OLLAMA_LIBRARY_URL` is a test/dev override.
- **Install runner.** Commands come only from a fixed server-side catalog. The browser never sends command text. Many catalog commands download and run third-party install scripts (for example Ollama, Claude Code and FreeLLMAPI); those scripts are outside the control of Hydra LLM Studio. Installs are refused inside Docker.
- **Referral links.** The Install tab shows referral links for Buffy and FreeCode. The links are labelled as referral links in the app, and the author may receive a benefit when you use them.
- **Docker hardening.** The container runs as the unprivileged `bun` user (the entrypoint fixes `/data` ownership and drops privileges), with a read-only root file system, `no-new-privileges`, all Linux capabilities dropped except `CHOWN`, `SETUID`, `SETGID`, `DAC_OVERRIDE` and `FOWNER` for the entrypoint, and only the mounted data folder visible.
- **Installer.** The Windows installer is per-user (`PrivilegesRequired=lowest`) and does not need administrator rights. The installer and exe are not code-signed yet; Windows SmartScreen may warn.

## Not in scope

- No multi-user login, roles or remote access.
- No protection against a local user or process that can already read your files or your data folder.
- No sandbox for local model servers (Ollama, llama.cpp, LM Studio, Jan) or for downloaded model files. Run models you trust.

## Reporting a problem

Open a private security advisory on the GitHub repository (Security tab, "Report a vulnerability"). Include the version from `/api/health`, the steps to reproduce, and what an attacker could do. Do not open a public issue for a security problem.
