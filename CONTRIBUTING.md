# Contributing

Thanks for helping. Keep changes small, tested, and focused.

## Development setup

Requirements: Bun 1.4 or newer and Docker (for the container smoke test).

```bash
bun install
bun run dev        # http://127.0.0.1:8080, data in ./hydra-data
bun test
bun run typecheck
```

## Docker

```bash
cp .env.example .env
docker compose up -d --build
curl http://127.0.0.1:8080/api/health
docker compose down
```

Use a unique project name and port when you run more than one copy on a machine:

```bash
HYDRA_PORT=18080 HYDRA_DATA_DIR=./hydra-data-test docker compose -p hydra-dev up -d --build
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
- Use clear commit messages, for example `feat(engine): add resumable downloader`.

## Pull requests

Describe what changed, why, and how you checked it (commands and results). Screenshots of UI changes are welcome.
