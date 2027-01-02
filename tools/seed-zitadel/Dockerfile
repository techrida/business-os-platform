# syntax=docker/dockerfile:1
#
# The production bootstrap (src/bootstrap-prod.ts) as a self-contained image, so a host without the repository (a
# release bundle) can run it. Default: `node dist/bootstrap-prod.js`; the last step is
# `node dist/bootstrap-prod.js --finalize`.
#
# Build context is the REPO ROOT (the workspace needs pnpm-lock.yaml and packages/*):
#   docker build -f tools/seed-zitadel/Dockerfile -t bos/seed-zitadel:dev .
#
# The image runs as `node`, but the compose service overrides that with `user: '0'`: admin.pat in the zitadel-admin
# volume is written root-owned by zitadel-api (which runs as uid 0), --finalize deletes it from that root-owned
# directory, and the runtime files are chowned to the owner of BOS_RUNTIME_DIR, which only root may do.

ARG NODE_IMAGE=node:24-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9

# ---------------------------------------------------------------- build
FROM ${NODE_IMAGE} AS build
# CI=true stops pnpm from asking questions (there is no TTY in a build).
ENV CI=true
# Same pnpm setup as apps/api/Dockerfile: installed from infra/pnpm-bootstrap's lockfile, version pinned there.
COPY infra/pnpm-bootstrap /pnpm-bootstrap
RUN npm ci --prefix /pnpm-bootstrap --ignore-scripts && ln -s /pnpm-bootstrap/node_modules/.bin/pnpm /usr/local/bin/pnpm
WORKDIR /repo

# 1. Manifests first. Every workspace manifest is copied, or the frozen lockfile would not match the workspace.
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
# `@bos/seed-zitadel...` = the seed and the workspace packages it depends on (@bos/contracts, @bos/db).
RUN --mount=type=cache,id=bos-pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir /pnpm-store --filter "@bos/seed-zitadel..."

# 2. Sources, then the same build as `pnpm --filter "@bos/seed-zitadel..." run build` (dependencies first).
COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY packages/db packages/db
COPY tools/seed-zitadel tools/seed-zitadel
RUN pnpm --filter "@bos/seed-zitadel..." run build \
 # tsconfig.build.json already leaves the tests out; source maps go too (nothing runs with --enable-source-maps).
 && find tools/seed-zitadel/dist -name '*.map' -delete

# 3. Production dependencies only. `--legacy` for the same reason as apps/api/Dockerfile (no
#    injectWorkspacePackages in pnpm-workspace.yaml).
RUN --mount=type=cache,id=bos-pnpm-store,target=/pnpm-store \
    pnpm --filter @bos/seed-zitadel --prod deploy --legacy --store-dir /pnpm-store /out

# A wrong layout fails the build here instead of the bootstrap at runtime.
RUN test -z "$(find tools/seed-zitadel/dist \( -name '*.map' -o -name '*.test.js*' \))" \
 && test -f tools/seed-zitadel/dist/bootstrap-prod.js \
 && test -f /out/node_modules/@bos/contracts/dist/index.js \
 && test -d /out/node_modules/pg \
 && test -d /out/node_modules/zod \
 && test -d /out/node_modules/otplib

# ---------------------------------------------------------------- runtime
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /repo/tools/seed-zitadel/package.json ./package.json
COPY --from=build --chown=node:node /repo/tools/seed-zitadel/dist ./dist

USER node

CMD ["node", "dist/bootstrap-prod.js"]
