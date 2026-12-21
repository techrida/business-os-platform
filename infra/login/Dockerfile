# syntax=docker/dockerfile:1
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS dependencies

WORKDIR /src
RUN apk add --no-cache git \
    && git clone --depth=1 --branch v4.20.8 https://github.com/zitadel/zitadel.git . \
    && test "$(git rev-parse HEAD)" = b09dcc6d75c66d0d1f115b63b0a30db7ee0a98f1 \
    && corepack enable pnpm

COPY infra/login/patches/dependencies.patch /tmp/
RUN git apply --check /tmp/dependencies.patch \
    && git apply /tmp/dependencies.patch \
    && pnpm --filter @zitadel/zitadel --filter @zitadel/login... install --frozen-lockfile \
    && pnpm --filter @zitadel/proto generate \
    && pnpm --filter @zitadel/client build

FROM dependencies AS overlay
COPY infra/login/patches/login.patch infra/login/patches/otp.patch infra/login/patches/design.patch infra/login/patches/footer.patch infra/login/patches/theme.patch infra/login/patches/reset.patch infra/login/patches/loginname.patch infra/login/patches/noaccess.patch infra/login/patches/invite.patch infra/login/patches/totp-setup.patch infra/login/patches/recovery.patch infra/login/patches/freshness.patch infra/login/patches/invite-cancelled.patch infra/login/patches/factor-freshness.patch infra/login/patches/key-names.patch infra/login/patches/key-added.patch infra/login/patches/noaccess-reason.patch infra/login/patches/passkey-email.patch infra/login/patches/reauthenticate-mfa.patch /tmp/
RUN git apply --check /tmp/login.patch /tmp/otp.patch \
    && git apply /tmp/login.patch /tmp/otp.patch \
    && git apply --check /tmp/design.patch \
    && git apply /tmp/design.patch \
    && git apply /tmp/footer.patch \
    && git apply /tmp/theme.patch \
    && git apply /tmp/reset.patch \
    && git apply /tmp/loginname.patch \
    && git apply /tmp/noaccess.patch \
    && git apply /tmp/invite.patch \
    && git apply /tmp/totp-setup.patch \
    && git apply --check /tmp/recovery.patch \
    && git apply /tmp/recovery.patch \
    && git apply --check /tmp/freshness.patch \
    && git apply /tmp/freshness.patch \
    && git apply --check /tmp/invite-cancelled.patch \
    && git apply /tmp/invite-cancelled.patch \
    && git apply --check /tmp/factor-freshness.patch \
    && git apply /tmp/factor-freshness.patch \
    && git apply --check /tmp/key-names.patch \
    && git apply /tmp/key-names.patch \
    && git apply --check /tmp/key-added.patch \
    && git apply /tmp/key-added.patch \
    && git apply --check /tmp/noaccess-reason.patch \
    && git apply /tmp/noaccess-reason.patch \
    && git apply --check /tmp/passkey-email.patch \
    && git apply /tmp/passkey-email.patch \
    && git apply --check /tmp/reauthenticate-mfa.patch \
    && git apply /tmp/reauthenticate-mfa.patch
COPY infra/login/overlay/ apps/login/
COPY packages/locale/src/theme-mode.ts apps/login/src/lib/
COPY apps/workspace/src/styles/tokens.css apps/workspace/src/styles/token-overrides.css apps/login/src/styles/

FROM overlay AS test
# The upstream API tests generate a temporary RSA fixture using the OpenSSL CLI.
RUN apk add --no-cache openssl
COPY infra/login/patches/otp-tests.patch infra/login/patches/reset-tests.patch infra/login/patches/loginname-tests.patch infra/login/patches/noaccess-tests.patch infra/login/patches/invite-tests.patch infra/login/patches/totp-setup-tests.patch infra/login/patches/recovery-tests.patch infra/login/patches/freshness-tests.patch infra/login/patches/invite-cancelled-tests.patch infra/login/patches/factor-freshness-tests.patch infra/login/patches/key-added-tests.patch infra/login/patches/noaccess-reason-tests.patch infra/login/patches/recovery-bfcache-tests.patch infra/login/patches/passkey-email-tests.patch infra/login/patches/reauthenticate-mfa-tests.patch /tmp/
RUN git apply --check /tmp/otp-tests.patch /tmp/reset-tests.patch /tmp/loginname-tests.patch /tmp/noaccess-tests.patch /tmp/invite-tests.patch \
    && git apply /tmp/otp-tests.patch /tmp/reset-tests.patch /tmp/loginname-tests.patch /tmp/noaccess-tests.patch /tmp/invite-tests.patch \
    && git apply --check /tmp/totp-setup-tests.patch \
    && git apply /tmp/totp-setup-tests.patch \
    && git apply --check /tmp/recovery-tests.patch \
    && git apply /tmp/recovery-tests.patch \
    && git apply --check /tmp/freshness-tests.patch \
    && git apply /tmp/freshness-tests.patch \
    && git apply --check /tmp/invite-cancelled-tests.patch \
    && git apply /tmp/invite-cancelled-tests.patch \
    && git apply --check /tmp/factor-freshness-tests.patch \
    && git apply /tmp/factor-freshness-tests.patch \
    && git apply --check /tmp/key-added-tests.patch \
    && git apply /tmp/key-added-tests.patch \
    && git apply --check /tmp/noaccess-reason-tests.patch \
    && git apply /tmp/noaccess-reason-tests.patch \
    && git apply --check /tmp/recovery-bfcache-tests.patch \
    && git apply /tmp/recovery-bfcache-tests.patch \
    && git apply --check /tmp/passkey-email-tests.patch \
    && git apply /tmp/passkey-email-tests.patch \
    && git apply --check /tmp/reauthenticate-mfa-tests.patch \
    && git apply /tmp/reauthenticate-mfa-tests.patch
RUN pnpm --filter @zitadel/login test-unit --maxWorkers=4

FROM overlay AS build
ENV NEXT_PUBLIC_BASE_PATH=/ui/v2/login \
    NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @zitadel/login build

# Match the upstream standalone image layout, user, environment and entrypoint.
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5
WORKDIR /app
RUN addgroup --system --gid 1001 nodejs \
    && adduser --system --uid 1001 nextjs \
    && mkdir -p /.env-file \
    && touch /.env-file/.env \
    && chown -R nextjs:nodejs /.env-file

COPY --from=build --chown=nextjs:nodejs /src/apps/login/.next/standalone ./
COPY --from=build /src/apps/login/LICENSE /app/LICENSE.zitadel-login

USER nextjs
ENV HOSTNAME="::" \
    PORT="3000" \
    NODE_ENV="production" \
    NODE_OPTIONS="--use-openssl-ca --require /app/load-ssl-cert-dir.cjs" \
    SSL_CERT_FILE="/etc/ssl/certs/ca-certificates.crt" \
    ZITADEL_TLS_ENABLED="false" \
    OTEL_SERVICE_NAME="zitadel-login" \
    OTEL_EXPORTER_OTLP_PROTOCOL="http/protobuf"

HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD ["/usr/local/bin/node", "/app/healthcheck.mjs", "/ui/v2/login/ready"]
ENTRYPOINT ["/app/entrypoint.sh", "node", "apps/login/server.js"]
