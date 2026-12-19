# Hydra LLM Downloader

A local, Docker-first app to download LLMs, limit bandwidth, pick model folders, and make sure your model harnesses (Ollama, llama.cpp, LM Studio, and others) can find the files.

> Status: under active development. See [PLAN.md](PLAN.md) for the milestones.

## Quick start (Docker)

```bash
cp .env.example .env
docker compose up -d --build
```

Then open <http://127.0.0.1:8080>.

## Development

```bash
bun install
bun run dev      # server on http://127.0.0.1:8080 with the local ./hydra-data folder
bun test
bun run typecheck
```

## License

MIT. See [LICENSE](LICENSE).
