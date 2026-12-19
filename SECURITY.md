# Security

## Design

Hydra LLM Downloader is a local tool. It has no login and no access control.

- The Docker setup publishes the UI on `127.0.0.1` only. Do not expose it to the internet or to an untrusted network.
- The container runs with a read-only root file system, `no-new-privileges`, and only the Linux capabilities the entrypoint needs to fix `/data` ownership and drop to the unprivileged `bun` user.
- The app reads only from its data folder and the folders you mount into the container. API paths are validated and cannot contain `..`.
- Download sources are limited to official HTTPS endpoints. Files are checked with SHA-256 when the source publishes one.
- Provider tokens are never written to logs and never committed to the repository.

## Reporting a problem

Open a private security advisory on the GitHub repository (Security tab, "Report a vulnerability"). Include the version, the steps to reproduce, and what an attacker could do. Do not open a public issue for a security problem.
