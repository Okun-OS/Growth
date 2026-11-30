# OKUN Growth – ein Image für API (inkl. Web-App) und Worker.
# Prozesswahl zur Laufzeit über OKUN_PROCESS=api|worker|all (siehe scripts/start.mjs).
# Vor jedem Deploy (Railway: Pre-Deploy Command): `node --import tsx packages/core/src/cli/deploy.ts`
# (Rollen, Migrationen, Referenzdaten, erster Superadmin) – siehe docs/DEPLOY_RAILWAY.md. Im Image kein `pnpm …`:
# Corepack müsste pnpm zur Laufzeit erst herunterladen.

# Basis-Image (überschreibbar, z. B. für einen Registry-Spiegel: --build-arg NODE_IMAGE=mirror.gcr.io/library/node:22-bookworm-slim)
ARG NODE_IMAGE=node:22-bookworm-slim

FROM ${NODE_IMAGE} AS base
WORKDIR /app
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable

# Abhängigkeiten (eigene Ebene, damit Code-Änderungen sie nicht neu installieren)
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/integrations/package.json packages/integrations/
COPY packages/renderer/package.json packages/renderer/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile

# Quellcode und Web-App-Build
FROM deps AS build
COPY . .
RUN pnpm --filter @okun/web build

# Laufzeit: API und Worker laufen per tsx direkt aus den TypeScript-Quellen
FROM base AS runtime
ENV NODE_ENV=production \
    WEB_DIST_DIR=apps/web/dist \
    PORT=8080
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 8080
CMD ["node", "scripts/start.mjs"]
