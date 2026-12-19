# syntax=docker/dockerfile:1
# Hydra LLM Downloader: one image with the Bun server and the browser UI.
ARG BUN_IMAGE=oven/bun:1.4-alpine

# ---- Stage 1: typecheck and bundle check --------------------------------------
FROM ${BUN_IMAGE} AS build
WORKDIR /app
COPY package.json bun.lock tsconfig.json ./
RUN bun install --frozen-lockfile
COPY src ./src
COPY ui ./ui
RUN bun run typecheck && bun build src/server.ts --target=bun --outdir=/tmp/build-check

# ---- Stage 2: small runtime ---------------------------------------------------
FROM ${BUN_IMAGE} AS runtime
RUN apk add --no-cache su-exec
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    HYDRA_DATA_DIR=/data \
    HYDRA_IN_DOCKER=1 \
    HOME=/tmp
COPY --from=build --chown=root:root /app/package.json ./package.json
COPY --from=build --chown=root:root /app/src ./src
COPY --from=build --chown=root:root /app/ui ./ui
COPY --chown=root:root docker-entrypoint.sh /usr/local/bin/hydra-entrypoint
RUN chmod 755 /usr/local/bin/hydra-entrypoint \
    && mkdir -p /data \
    && chown bun:bun /data
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=8s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
ENTRYPOINT ["/usr/local/bin/hydra-entrypoint"]
CMD ["bun", "src/server.ts"]
