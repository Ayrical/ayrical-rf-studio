# syntax=docker/dockerfile:1.7
#
# Self-hosted Ayrical RF Studio server (ADR 0008): the web client, /api/v1 and /mcp in one container.
#
#   docker build -t ayrical-rf-studio .
#   docker run -p 127.0.0.1:8080:8080 -v rf-studio-data:/data \
#     -e RF_STUDIO_PUBLIC_URL=http://localhost:8080 -e RF_STUDIO_BOOTSTRAP_TOKEN=... ayrical-rf-studio
#
# See docs/self-hosting.md. The build stage compiles the browser NTIA ITM engine (Rust +
# Emscripten, pinned as in packages/itm-wasm/README.md), the web client, and the server bundle
# from the pnpm workspace. The runtime stage holds only the bundle, its migrations, the built
# web client, and the one native dependency (better-sqlite3).

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-slim AS build
ARG RUST_VERSION=1.97.0
ARG EMSDK_COMMIT=c59d6e841da55c2c21af32004c4c173cbd1c0f10
ARG EMSCRIPTEN_VERSION=4.0.23
ARG PNPM_VERSION=10.28.2
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    build-essential ca-certificates curl git python3 xz-utils \
  && rm -rf /var/lib/apt/lists/*
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:$PATH
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
  | sh -s -- -y --no-modify-path --profile minimal --default-toolchain "$RUST_VERSION" \
    --target wasm32-unknown-emscripten
RUN git init /opt/emsdk \
  && git -C /opt/emsdk remote add origin https://github.com/emscripten-core/emsdk.git \
  && git -C /opt/emsdk fetch --depth 1 origin "$EMSDK_COMMIT" \
  && git -C /opt/emsdk checkout --detach FETCH_HEAD \
  && /opt/emsdk/emsdk install "$EMSCRIPTEN_VERSION" \
  && /opt/emsdk/emsdk activate "$EMSCRIPTEN_VERSION"
RUN npm install --global "pnpm@$PNPM_VERSION"

WORKDIR /src
# Dependencies first, so source edits reuse the package download layer.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY patches ./patches
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile
# emsdk_env.sh puts its own Node first on PATH; keep the image's Node 22 for pnpm.
RUN bash -c 'node_bin=$(dirname "$(command -v node)") \
  && source /opt/emsdk/emsdk_env.sh >/dev/null \
  && export PATH="$node_bin:$PATH" \
  && pnpm --filter @ayrical-rf/itm-wasm build:wasm'
RUN pnpm --filter @ayrical-rf/web build \
  && pnpm --filter @ayrical-rf/server build \
  && pnpm --filter @ayrical-rf/server deploy --prod --legacy /out

FROM node:${NODE_VERSION}-slim AS runtime
ENV NODE_ENV=production \
  PORT=8080 \
  RF_STUDIO_DATA_DIR=/data \
  RF_STUDIO_WEB_DIR=/app/web
WORKDIR /app
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /src/apps/server/package.json ./package.json
COPY --from=build /src/apps/server/migrations ./migrations
# The bundle only: its source map (about 12 MB) stays out of the runtime image.
COPY --from=build /src/apps/server/dist/server.js ./dist/server.js
COPY --from=build /src/apps/web/dist ./web
COPY LICENSE NOTICE THIRD_PARTY_NOTICES.md TRADEMARKS.md ./
RUN install -d -o node -g node -m 0700 /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/api/v1/instance`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/server.js"]
