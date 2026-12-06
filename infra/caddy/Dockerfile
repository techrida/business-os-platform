# Caddy with the caddy-ratelimit module (U3-07), built with xcaddy. Build context is infra/caddy.
# Bump the module version and the image tag in compose.yaml, .github/qa/registry.sh and
# .github/actions/qa-cache/action.yml together.
FROM caddy:2.11-builder-alpine@sha256:86e132d1d6db8850352b2dbc15f82a4cb25363ac305ee41e11405873e5931f37 AS builder
RUN xcaddy build --with github.com/mholt/caddy-ratelimit@v0.1.1-0.20260612195517-5625512f24f6

FROM caddy:2.11-alpine@sha256:78bd35025c7ba85961dd149ae670315129954e77abe2383ac47c89106b35ade9
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
RUN caddy list-modules | grep -qx 'http.handlers.rate_limit'
