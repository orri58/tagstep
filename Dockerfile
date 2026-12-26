# syntax=docker/dockerfile:1
# Self-hosted server image (ADR 0008). Same code as the Windows app; only how it runs differs.
# Build: docker buildx build --platform linux/amd64,linux/arm64 -t lernpilot:<version> .
# (the image name and LERNPILOT_* are from before the rename to Tagstep; installations depend on them, ADR 0013)
# The final stage has no RUN step, so an ARM64 image builds on an AMD64 machine without emulation: the four
# runtime packages are plain JavaScript.
ARG NODE_IMAGE=node:24-alpine

FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY product.json LICENSE vite.config.ts ./
COPY tools/licenses.ts tools/shiki-notices.ts tools/
COPY shared shared
COPY web web
RUN npm run build && mkdir -p /out/data

FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS deps
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM ${NODE_IMAGE}
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="Tagstep" \
      org.opencontainers.image.description="Digitales Lerntagebuch, selbst gehostet" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
ENV NODE_ENV=production \
    LERNPILOT_HOME=/data \
    LERNPILOT_HOST=0.0.0.0 \
    LERNPILOT_PORT=8080 \
    LERNPILOT_DEPLOYMENT=docker \
    TZ=Europe/Berlin
WORKDIR /app
COPY --from=deps /src/node_modules node_modules
COPY package.json product.json ./
COPY server server
COPY shared shared
COPY scripts/restore.ts scripts/healthcheck.mjs scripts/
COPY --from=build /src/dist dist
COPY --from=build /src/dist/lizenz.txt LIZENZEN/Tagstep.txt
# the node image carries no licence text of Node.js itself; the one of the Windows package (same major version)
COPY tools/package/node-v24.24.0-LICENSE.txt LIZENZEN/Node.js.txt
# packages of the Alpine base (GPL-2.0, LGPL-2.1 and others): list and licence texts, filled by tools/package/docker.mjs
COPY tools/package/docker-basis/ LIZENZEN/Basis-Abbild/
# the data folder belongs to the unprivileged user "node" (uid 1000) of the base image
COPY --from=build --chown=1000:1000 /out/data /data
VOLUME ["/data"]
USER 1000:1000
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=6s --start-period=40s --retries=3 CMD ["node", "scripts/healthcheck.mjs"]
CMD ["node", "server/main.ts"]
