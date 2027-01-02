# syntax=docker/dockerfile:1
#
# Workspace (Next.js standalone output). Build context is the monorepo root:
#   docker build -f apps/workspace/Dockerfile -t bos/workspace:dev .
#
# Stage 1 installs and builds inside the monorepo. Stage 2 copies only Next's traced output,
# so the runtime image has no pnpm, no source and no dev dependencies.

FROM node:24-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9 AS build
# Corepack is deprecated, so pnpm comes from npm, installed from a lockfile (`npm ci`: integrity hashes).
# infra/pnpm-bootstrap pins the version; infra/pnpm-bootstrap.test.mjs keeps it equal to the root `packageManager`.
COPY infra/pnpm-bootstrap /pnpm-bootstrap
RUN npm ci --prefix /pnpm-bootstrap --ignore-scripts && ln -s /pnpm-bootstrap/node_modules/.bin/pnpm /usr/local/bin/pnpm
WORKDIR /repo
ENV NEXT_TELEMETRY_DISABLED=1 CI=1

# 1. Manifests first: this layer (and the install below) is reused until a dependency changes.
#    Every workspace manifest is copied, or the frozen lockfile would not match the workspace
#    (tools/policy/docker-manifests.test.mjs checks the list).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/docs/package.json apps/docs/package.json
COPY apps/workspace/package.json apps/workspace/package.json
COPY apps/portal/package.json apps/portal/package.json
COPY packages/activity-browser/package.json packages/activity-browser/package.json
COPY packages/activity-server/package.json packages/activity-server/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/locale/package.json packages/locale/package.json
COPY packages/money-rules/package.json packages/money-rules/package.json
COPY packages/people-rules/package.json packages/people-rules/package.json
COPY packages/pm-core/package.json packages/pm-core/package.json
COPY packages/pdf-viewer/package.json packages/pdf-viewer/package.json
COPY packages/signature-pad/package.json packages/signature-pad/package.json
COPY packages/bff-core/package.json packages/bff-core/package.json
COPY packages/dev-accounts/package.json packages/dev-accounts/package.json
COPY tools/seed-zitadel/package.json tools/seed-zitadel/package.json

# `workspace...` means the workspace app and everything it depends on (@bos/contracts).
# The cache mount keeps downloaded packages between builds; it is not part of the image.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store --filter "@bos/workspace..."

# 2. Sources. .dockerignore keeps node_modules, dist and .next out of the context, so the install above is kept.
COPY . .

# Builds @bos/contracts first (its dist is what Next resolves), then `next build`.
# Production is the default; devtools builds pass `--build-arg BOS_BUILD_PROFILE=dev`.
ARG BOS_BUILD_PROFILE=production
ENV BOS_BUILD_PROFILE=${BOS_BUILD_PROFILE}
RUN pnpm --filter "@bos/workspace..." build

# The app has no public/ yet, and COPY fails on a missing path. Stage the runtime tree into /out
# using the profile's distDir (.next for production, .next-devtools for dev; see next.config.ts)
# so `server.js` finds its matching static assets under both profiles.
RUN case "$BOS_BUILD_PROFILE" in \
      production) dist_dir=.next ;; \
      dev) dist_dir=.next-devtools ;; \
      *) echo "unsupported BOS_BUILD_PROFILE: $BOS_BUILD_PROFILE" >&2; exit 1 ;; \
    esac \
 && mkdir -p apps/workspace/public /out/apps/workspace/public "/out/apps/workspace/${dist_dir}/static" \
 && cp -a "apps/workspace/${dist_dir}/standalone/." /out/ \
 && cp -a "apps/workspace/${dist_dir}/static/." "/out/apps/workspace/${dist_dir}/static/" \
 && cp -a apps/workspace/public/. /out/apps/workspace/public/


FROM gcr.io/distroless/nodejs24-debian12:latest@sha256:61f4f4341db81820c24ce771b83d202eb6452076f58628cd536cc7d94a10978b AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    PATH=/nodejs/bin:/usr/local/bin:/usr/bin:/bin \
    HOME=/tmp \
    # Docker sets HOSTNAME to the container id, and the standalone server binds to it.
    # Without this override it would not listen on the container's network interface.
    HOSTNAME=0.0.0.0
WORKDIR /app

# With outputFileTracingRoot at the monorepo root, the standalone folder mirrors the repo:
# server.js sits at apps/workspace/server.js. Static files and public/ were staged into /out above.
COPY --from=build --chown=1000:1000 /out/ ./

USER 1000:1000
EXPOSE 3000

# Health checks live in infra/compose/compose.yaml, one per service.

# Path not yet confirmed by a build: check `ls apps/workspace/.next/standalone/apps/workspace`.
ENTRYPOINT []
CMD ["node", "apps/workspace/server.js"]
