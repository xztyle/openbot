# syntax=docker/dockerfile:1
# The private release image, built on the VPS (linux/amd64 only), arranged so a small change rebuilds
# only what it touches. Each stage copies only the files it reads, from a named build context that
# build-vps.sh prepares:
#   deps-src     manifests, lockfile, patches and the install lifecycle scripts -> `bun install` layer
#   website-src  what the Cloudflare Worker and its website read              -> `api:build` layer
#   app-src      the whole checkout (Tailwind scans every file for class names)  -> `bun run build` layer
#   package-src  what electron-builder packages besides `out/` and node_modules -> packaging layer
#   full-src     the whole checkout, only for the `checks` target
# Targets: runtime (the image), website (the Worker files), checks (typechecks, run on request).
FROM oven/bun:1.4.2 AS bun-bin
FROM node:24-bookworm AS toolchain
COPY --from=bun-bin /usr/local/bin/bun /usr/local/bin/bun
ENV NODE_OPTIONS=--max-old-space-size=8192 OPENBOT_SKIP_SKIA=1 WRANGLER_SEND_METRICS=false
WORKDIR /src

# Changes only when a dependency, a patch or an install script changes.
FROM toolchain AS install
COPY --from=deps-src . .
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile

# The Worker and website. Unchanged website inputs and wrangler.jsonc make this a cache hit.
FROM install AS website-build
COPY --from=website-src . .
ARG PRIVATE_CONFIG_SHA
RUN --mount=type=secret,id=private_wrangler,required=true \
    test -n "$PRIVATE_CONFIG_SHA" && cp /run/secrets/private_wrangler apps/auth-api/wrangler.jsonc && bun run api:build

FROM scratch AS website
COPY --from=website-build /src/apps/auth-api/dist/ /dist/
COPY --from=website-build /src/apps/auth-api/migrations/ /migrations/

# The desktop app bundle.
FROM install AS app-build
COPY --from=app-src . .
RUN bun run build && bun run verify:preload

# The Linux package: the bundle, the installed modules and the files electron-builder lists.
FROM install AS package
COPY --from=package-src . .
COPY --from=app-build /src/out /src/out
RUN node node_modules/electron-builder/cli.js --linux dir --x64 --publish never \
    && chmod -R u+rwX,go=rX dist/linux-unpacked

# Typechecks and the translation check. Not part of the image: only built with --target checks.
FROM install AS checks
COPY --from=full-src . .
RUN bun run i18n:check && bun run typecheck:node && bun run typecheck:renderer && bun run typecheck:api

FROM ghcr.io/nightly-labs/openbot:0.51.1@sha256:f04294c28d65b8a6d1dfa275a58399a5c98449e5fa67737c21e78e563547934d AS runtime
USER root
RUN apt-get update && apt-get install -y --no-install-recommends bubblewrap nodejs python3 \
    && rm -rf /var/lib/apt/lists/*
# File previews (attachment-renditions-v1): LibreOffice turns Office files into PDFs, Poppler draws a
# PDF's first page, FFmpeg takes a video's first frame and an audio waveform. The nogui packages and
# no recommends keep it to about 600 MB. The fonts are metric-compatible with Calibri, Cambria, Arial
# and Times, so a converted deck keeps its layout. A layer of its own, so a code change never reruns it.
RUN apt-get update && apt-get install -y --no-install-recommends \
      libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui \
      poppler-utils ffmpeg \
      fonts-liberation2 fonts-crosextra-carlito fonts-crosextra-caladea fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*
# Google Flow (gflow-cli, MIT): the host runs it for the owner's Google account (src/backend/google-flow).
# It drives system Google Chrome (Playwright's channel "chrome", /opt/google/chrome), so the image has
# Chrome stable; libatomic1 is for Playwright's own Node driver. gflow lives in its own virtual
# environment at /opt/gflow, pinned, with the tts (Edge voices) and chain (ffmpeg joins, captions)
# extras. Its session and catalog are in the app's data folder, never in the image. Own layer.
ARG GFLOW_CLI_VERSION=0.110.0
RUN apt-get update && apt-get install -y --no-install-recommends python3-venv libatomic1 xauth \
    && curl -fsSL -o /tmp/google-chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb \
    && apt-get install -y --no-install-recommends /tmp/google-chrome.deb \
    && rm -f /tmp/google-chrome.deb /etc/apt/sources.list.d/google-chrome.list \
    && python3 -m venv /opt/gflow \
    && /opt/gflow/bin/pip install --no-cache-dir --disable-pip-version-check "gflow-cli[tts,chain]==${GFLOW_CLI_VERSION}" \
    && /opt/gflow/bin/gflow --version \
    && rm -rf /var/lib/apt/lists/*
COPY --from=package /src/dist/linux-unpacked/ /opt/OpenBot/app/
ARG REVISION
LABEL org.opencontainers.image.source=https://github.com/xztyle/openbot \
      org.opencontainers.image.revision=$REVISION
USER openbot
