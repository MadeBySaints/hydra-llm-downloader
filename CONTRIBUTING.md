# Contributing

Thanks for helping. Keep changes small, tested, and focused.

## Development setup

Requirements: Bun 1.4 or newer. Docker is optional (needed only for the container path and smoke test).

```bash
bun install
bun run dev        # http://127.0.0.1:18765, data in ./hydrallmstudio-data
bun test
bun run typecheck
```

## Build the exe and Windows installer

```bash
bun run build:exe        # single-file dist/HydraLLMStudio.exe (UI embedded)
bun run build:installer  # exe + Windows setup (needs Inno Setup 6: winget install JRSoftware.InnoSetup)
```

Without Inno Setup, `scripts/build-installer.ps1` writes a portable zip in `dist/installer/`. The UI is embedded in the exe, so it runs as one file. Tests and local builds do not call the internet: mocks and temp folders only.

## Docker

```bash
cp .env.example .env
docker compose up -d --build
curl http://127.0.0.1:18765/api/health
docker compose down
```

Use a unique project name and port when you run more than one copy on a machine:

```bash
HYDRA_PORT=18080 HYDRA_DATA_DIR=./hydrallmstudio-data-test docker compose -p hydra-dev up -d --build
docker compose -p hydra-dev down
```

## Guidelines

- Use Bun built-ins before adding a dependency. Runtime dependencies need a good reason.
- Keep TypeScript strict (`bun run typecheck` must pass).
- Add tests for new logic. Use temp folders and a local test server; do not call the internet from tests.
- The UI has no build step and no CDN. Plain ES modules in `ui/`, styles in `ui/styles.css`.
- Escape all dynamic text you put into HTML with `hydra.escapeHtml`.
- Never commit tokens, `.env`, or downloaded models.
- Read `docs/CONTRACTS.md` before you add API routes or UI panels.
- API requests with a body need `Content-Type: application/json` (the request guard refuses other types).
- Update `docs/SETUP.md` when user steps change.
- Use clear commit messages, for example `feat(engine): add resumable downloader`.

## Pull requests

Describe what changed, why, and how you checked it (commands and results). Screenshots of UI changes are welcome.
