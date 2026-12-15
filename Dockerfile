# syntax=docker/dockerfile:1

# ForgeLite production image: builds the React SPA (@forgelite/web) and the
# Fastify BFF (@forgelite/api), then ships a pruned Node 24 runtime that serves
# the built SPA from WEB_DIST.
#
# Build from the repository root (deploy/compose.yaml does this for you):
#     docker build -t forgelite/web:0.1.0 .
#
# The Node base image is pinned to the Node 24 LTS major line. Before shipping
# to production, pin the exact patch and digest, e.g.
#     node:24.<patch>.0-bookworm-slim@sha256:<digest>
# and rebuild on the Node security cadence (spec §6.5 supply chain).
#
# Debian (glibc) rather than Alpine (musl) on purpose: the lockfile's
# platform-specific optional dependencies (e.g. the rolldown native binding
# used by Vite) are resolved for glibc on the development/CI host, and mixing
# musl and glibc across the build and runtime stages is a recurring source of
# "cannot find native binding" failures.
ARG NODE_IMAGE=node:24-bookworm-slim

# ---------------------------------------------------------------------------
# 1. Build all workspaces (dev dependencies included here only).
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV npm_config_update_notifier=false \
    npm_config_fund=false
# The production image must ship the LIVE ForgeLite app, not the demo/mock
# prototype. Vite inlines this at build time (apps/web reads
# import.meta.env.VITE_LIVE_API); override with
#     docker build --build-arg VITE_LIVE_API=false .
# only when you intentionally want the demo image.
ARG VITE_LIVE_API=true
ENV VITE_LIVE_API=${VITE_LIVE_API}
# Manifests only, so the dependency layer caches independently of source.
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/api/package.json apps/api/package.json
RUN npm ci
COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
# Root script builds every workspace with a build script:
#   @forgelite/web -> apps/web/dist (Vite)
#   @forgelite/api -> apps/api/dist (tsc)
RUN npm run build

# ---------------------------------------------------------------------------
# 2. Production dependency tree for the BFF only: no devDependencies, no build
#    tooling and no frontend-only packages (React, fonts, icon library, Vite).
#    The SPA is prebuilt static output and needs no node_modules at runtime.
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
ENV npm_config_update_notifier=false \
    npm_config_fund=false
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/api/package.json apps/api/package.json
RUN npm ci --omit=dev --workspace @forgelite/api --include-workspace-root

# ---------------------------------------------------------------------------
# 3. Minimal runtime image. Runs as the unprivileged node user (UID/GID 1000);
#    only the BFF production dependencies are installed.
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
LABEL org.opencontainers.image.title="ForgeLite web + BFF" \
      org.opencontainers.image.description="ForgeLite React SPA and Fastify BFF served from one image" \
      org.opencontainers.image.licenses="UNLICENSED"
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8787 \
    WEB_DIST=/app/apps/web/dist \
    npm_config_update_notifier=false \
    npm_config_fund=false

COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
# @forgelite/shared is a type-only workspace package; copy it so workspace
# symlinks resolve and future runtime helpers stay available.
COPY --from=build --chown=node:node /app/packages/shared ./packages/shared
COPY --from=build --chown=node:node /app/apps/api/dist ./apps/api/dist
COPY --from=build --chown=node:node /app/apps/web/dist ./apps/web/dist
COPY --chown=node:node package.json ./package.json
COPY --chown=node:node apps/api/package.json ./apps/api/package.json
COPY deploy/docker-entrypoint.sh /usr/local/bin/forgelite-entrypoint
RUN chmod 0755 /usr/local/bin/forgelite-entrypoint

USER node
EXPOSE 8787

# Liveness for `docker run` without Compose. Compose overrides it with its own
# healthcheck; /api/health stays up even when Forgejo is unavailable.
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
	CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Maps Compose secret files (*_FILE) to the environment names the BFF expects,
# then runs the API server; @fastify/static serves apps/web/dist at WEB_DIST.
ENTRYPOINT ["/usr/local/bin/forgelite-entrypoint"]
CMD ["node", "apps/api/dist/server.js"]
