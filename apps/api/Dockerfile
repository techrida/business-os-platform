# syntax=docker/dockerfile:1
#
# One image, two entry points: `node dist/main.js` (API, the default) and `node dist/worker.js`
# (BullMQ worker). It also carries the migration runner for the compose `migrate` job:
# `node node_modules/@bos/db/dist/migrate.js`.
#
# Build context is the REPO ROOT (the workspace needs pnpm-lock.yaml and packages/*):
#   docker build -f apps/api/Dockerfile -t bos/api:dev .

ARG NODE_IMAGE=node:24-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9
ARG RUNTIME_IMAGE=gcr.io/distroless/nodejs24-debian12:latest@sha256:61f4f4341db81820c24ce771b83d202eb6452076f58628cd536cc7d94a10978b

# ---------------------------------------------------------------- build
FROM ${NODE_IMAGE} AS build
# CI=true stops pnpm from asking questions (there is no TTY in a build).
ENV CI=true
# Corepack is gone after Node 24, so pnpm comes from npm, installed from a lockfile (`npm ci`: integrity hashes).
# infra/pnpm-bootstrap pins the version; infra/pnpm-bootstrap.test.mjs keeps it equal to the root `packageManager`.
COPY infra/pnpm-bootstrap /pnpm-bootstrap
RUN npm ci --prefix /pnpm-bootstrap --ignore-scripts && ln -s /pnpm-bootstrap/node_modules/.bin/pnpm /usr/local/bin/pnpm
WORKDIR /repo

# 1. Manifests first: this layer (and the install below) is reused until a dependency changes.
#    Every workspace manifest is copied, or the frozen lockfile would not match the workspace.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/docs/package.json apps/docs/package.json
COPY apps/workspace/package.json apps/workspace/package.json
COPY apps/portal/package.json apps/portal/package.json
COPY packages/activity-browser/package.json packages/activity-browser/package.json
COPY packages/activity-server/package.json packages/activity-server/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/dev-accounts/package.json packages/dev-accounts/package.json
COPY packages/locale/package.json packages/locale/package.json
COPY packages/money-rules/package.json packages/money-rules/package.json
COPY packages/people-rules/package.json packages/people-rules/package.json
COPY packages/pm-core/package.json packages/pm-core/package.json
COPY packages/pdf-viewer/package.json packages/pdf-viewer/package.json
COPY packages/signature-pad/package.json packages/signature-pad/package.json
COPY packages/bff-core/package.json packages/bff-core/package.json
COPY tools/seed-zitadel/package.json tools/seed-zitadel/package.json
# `@bos/api...` = the API and the workspace packages it depends on, nothing else (no Next.js).
RUN --mount=type=cache,id=bos-pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir /pnpm-store --filter "@bos/api..."

# 2. Sources, then build: the workspace packages first (tsc), then the API (SWC via nest build).
COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY packages/db packages/db
COPY packages/locale packages/locale
COPY packages/money-rules packages/money-rules
COPY packages/people-rules packages/people-rules
COPY packages/pm-core packages/pm-core
COPY apps/api apps/api
RUN pnpm --filter @bos/contracts --filter @bos/db --filter @bos/locale --filter @bos/money-rules --filter @bos/people-rules --filter @bos/pm-core run build \
 && pnpm --filter @bos/api run build \
 # Tests are compiled too; they import vitest, which is not in the production image. The test doubles and fixtures
 # the tests share (fake virus scanner, harness, fixtures) are compiled as well and must not ship. Source maps are
 # deleted too: nothing starts Node with --enable-source-maps (Kuu, OQ-R7-10 a).
 && find apps/api/dist \( -name '*.test.js*' -o -name '*.map' \
      -o -name 'users.fakes.js*' -o -name 'harness.js*' -o -name 'quotation.fixture.js*' \
      -o -name 'invoice-test-rows.js*' -o -name 'fake-clamd.js*' -o -name 'evidence.fixture.js*' \
      -o -name 'delivery-order-fixture.js*' -o -name 'inventory-report-fixture.js*' \
      -o -name 'dispatched-delivery-fixture.js*' -o -name 'received-goods-fixture.js*' \
      -o -name 'payroll-outputs.fixture.js*' \
      -o -name '*.test-helpers.js*' -o -name '*.test-support.js*' \
      -o -name 'probe-clamd.js*' -o -name 'pm.fixture.js*' -o -name 'pm-project-fixture.js*' -o -name 'pm-documents.seed.js*' \
      -o -name '*.cross-tenant.js*' -o -path 'apps/api/dist/testing/*' \) -delete

# 3. Production dependencies only. `--legacy` because pnpm 11's default deploy needs
#    `injectWorkspacePackages: true` in pnpm-workspace.yaml (a root file this image does not own).
RUN --mount=type=cache,id=bos-pnpm-store,target=/pnpm-store \
    pnpm --filter @bos/api --prod deploy --legacy --store-dir /pnpm-store /out

# The checks below turn a wrong layout into a build failure instead of a crash at runtime.
# The first one fails the build when a test double, fixture or source map is still in dist (a new test-support
# file needs its name in the delete above).
RUN test -z "$(find apps/api/dist \( -name '*.map' -o -name '*fake*' -o -name '*fixture*' -o -name 'harness.js*' \
      -o -name '*-test-rows.js*' -o -name 'probe-clamd.js*' -o -name '*.seed.js*' -o -name '*.test.js*' \
      -o -name '*.test-helpers.js*' -o -name '*.test-support.js*' \
      -o -name '*.cross-tenant.js*' -o -path 'apps/api/dist/testing/*' \))" \
 && test -f apps/api/dist/main.js \
 && test -f apps/api/dist/worker.js \
 && test -f /out/node_modules/@bos/db/dist/index.js \
 && test -f /out/node_modules/@bos/contracts/dist/index.js \
 && test -f /out/node_modules/@bos/locale/dist/index.js \
 && test -f /out/node_modules/@bos/money-rules/dist/index.js \
 && test -f /out/node_modules/@bos/people-rules/dist/index.js \
 && test -f /out/node_modules/@bos/pm-core/dist/index.js

# The empty documents folder for the runtime stage, which has no shell to create it.
RUN mkdir -p /files

# ---------------------------------------------------------------- runtime
FROM ${RUNTIME_IMAGE} AS runtime
# Distroless keeps node in /nodejs/bin, off the default PATH; compose and CI run `node ...` commands in this image.
# uid 1000 has no passwd entry here, so HOME is set for anything that asks for a home folder.
ENV NODE_ENV=production \
    PATH=/nodejs/bin:/usr/local/bin:/usr/bin:/bin \
    HOME=/tmp
WORKDIR /app

# Production node_modules from `pnpm deploy`, and the compiled API (copied from the build
# tree because deploy only packs files a package.json `files` list or ignore rules allow).
COPY --from=build --chown=1000:1000 /out/node_modules ./node_modules
COPY --from=build --chown=1000:1000 /repo/apps/api/package.json ./package.json
COPY --from=build --chown=1000:1000 /repo/apps/api/dist ./dist
# The compose `migrate` job runs `node node_modules/@bos/db/dist/migrate.js` from this working directory: the deployed
# @bos/db package already carries its dist, its migrations folder and its `"type": "module"` package.json, so no
# second copy of packages/db is needed.

# Document storage (P1, StorageAdapter). A named volume mounted here copies this directory's
# owner on first use, so owning it as uid 1000 lets the non-root api and worker write to it.
COPY --from=build --chown=1000:1000 /files /var/lib/bos/files

# Never run as root: uid 1000, as the node user of the previous base.
USER 1000:1000

# 3001 = API, 9464 = API metrics (internal network only), 9465 = worker metrics and /health.
EXPOSE 3001 9464 9465

# Health checks live in infra/compose/compose.yaml, one per service (api, worker); the migrate job needs none.

ENTRYPOINT []
CMD ["node", "dist/main.js"]
