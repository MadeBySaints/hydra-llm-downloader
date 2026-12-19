#!/bin/sh
# Hydra LLM Downloader entrypoint.
# Starts as root only to make sure the data folder is writable by the
# unprivileged "bun" user, then drops privileges before starting the app.
set -eu

DATA_DIR="${HYDRA_DATA_DIR:-/data}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"

  # Fix ownership of the top level only. Model files in subfolders are created
  # by the app user, so a recursive chown is not needed (and would be slow on
  # large model folders).
  chown bun:bun "$DATA_DIR" 2>/dev/null || true
  find "$DATA_DIR" -mindepth 1 -maxdepth 1 -exec chown bun:bun {} + 2>/dev/null || true

  if ! command -v su-exec >/dev/null 2>&1; then
    echo "hydra-entrypoint: su-exec is required when starting as root" >&2
    exit 1
  fi

  exec su-exec bun:bun "$@"
fi

# Started with an explicit user (for example `docker run --user 1000:1000`).
exec "$@"
