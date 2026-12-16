#!/usr/bin/env bash
# Production build and verification script for Business OS (Linux and Windows WSL2).
# Compiles production JS/Next.js artifacts (BOS_BUILD_PROFILE=production), proves zero dev routes
# remain, checks container image digest pins, and builds all production Docker images.
#
# Usage: bash infra/scripts/build-prod.sh [--yes] [--tag <tag>] [--skip-docker] [--run-gate] [--with-env]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/lib.sh"

REPO_ROOT="$(bos_repo_root)"
cd "$REPO_ROOT"

usage() {
  cat <<'EOF'
Usage: bash infra/scripts/build-prod.sh [options]

Builds production packages, apps, and Docker images with BOS_BUILD_PROFILE=production,
verifies zero dev routes or markers are emitted, and optionally runs tools/gate.sh or make-prod-env.sh.

Options:
  -y, --yes           Accept defaults without prompting
      --tag <tag>     Image tag for BOS_IMAGE_TAG (default: $BOS_IMAGE_TAG or dev)
      --skip-docker   Build and verify JS/Next.js outputs only (do not run docker build)
      --run-gate      Also run the full verification gate (bash tools/gate.sh)
      --with-env      Also run infra/scripts/make-prod-env.sh interactively
  -h, --help          Show this help
EOF
}

IMAGE_TAG="${BOS_IMAGE_TAG:-}"
BUILD_DOCKER=""
RUN_GATE=""
WITH_ENV=""

while (($# > 0)); do
  case "$1" in
    -y | --yes) export BOS_AUTO_YES=1; shift ;;
    --tag)
      [[ $# -ge 2 && -n "$2" ]] || { echo "build-prod: --tag requires a value" >&2; exit 2; }
      IMAGE_TAG="$2"; shift 2 ;;
    --skip-docker) BUILD_DOCKER=0; shift ;;
    --run-gate) RUN_GATE=1; shift ;;
    --with-env) WITH_ENV=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) echo "build-prod: unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

bos_warn_if_windows_mount "$REPO_ROOT"
bos_load_env_sh "$REPO_ROOT"

if [[ -z "$IMAGE_TAG" ]]; then
  IMAGE_TAG="$(bos_ask_value "Docker image tag (BOS_IMAGE_TAG)" "dev")"
fi

if [[ -z "$BUILD_DOCKER" ]]; then
  if bos_ask_yes_no "Build production Docker images (tag '$IMAGE_TAG')?" "y"; then
    BUILD_DOCKER=1
  else
    BUILD_DOCKER=0
  fi
fi

if [[ -z "$RUN_GATE" ]]; then
  if bos_ask_yes_no "Run full quality gate (bash tools/gate.sh: lint, typecheck, format, tests)?" "n"; then
    RUN_GATE=1
  else
    RUN_GATE=0
  fi
fi

if [[ -z "$WITH_ENV" ]]; then
  if bos_ask_yes_no "Create or update production .env via infra/scripts/make-prod-env.sh?" "n"; then
    WITH_ENV=1
  else
    WITH_ENV=0
  fi
fi

echo "==> Installing dependencies..."
pnpm install --frozen-lockfile

echo "==> Building production packages and apps (BOS_BUILD_PROFILE=production)..."
BOS_BUILD_PROFILE=production pnpm -r --if-present run build

echo "==> Verifying dev routes and markers are absent from production builds..."
node "$REPO_ROOT/apps/workspace/scripts/check-no-dev-routes.mjs" "$REPO_ROOT/apps/workspace/.next"
node "$REPO_ROOT/apps/workspace/scripts/check-no-dev-routes.mjs" "$REPO_ROOT/apps/portal/.next"

echo "==> Checking container image digest pins..."
node "$REPO_ROOT/infra/scripts/check-image-pins.mjs"

if [[ "$BUILD_DOCKER" -eq 1 ]]; then
  if ! command -v docker >/dev/null || ! docker info >/dev/null 2>&1; then
    echo "Docker daemon is not running or inaccessible. Start Docker or re-run with --skip-docker." >&2
    exit 1
  fi

  caddy_image="$(grep -E '^\s*image:\s*bos/caddy:' "$REPO_ROOT/infra/compose/compose.yaml" | head -n1 | awk '{print $2}')"
  caddy_image="${caddy_image:-bos/caddy:latest}"

  echo "==> Building production Docker images (tag=$IMAGE_TAG)..."
  docker build -f "$REPO_ROOT/apps/api/Dockerfile" -t "bos/api:${IMAGE_TAG}" "$REPO_ROOT"
  docker build --build-arg BOS_BUILD_PROFILE=production -f "$REPO_ROOT/apps/workspace/Dockerfile" -t "bos/workspace:${IMAGE_TAG}" "$REPO_ROOT"
  docker build --build-arg BOS_BUILD_PROFILE=production -f "$REPO_ROOT/apps/portal/Dockerfile" -t "bos/portal:${IMAGE_TAG}" "$REPO_ROOT"
  docker build -f "$REPO_ROOT/infra/login/Dockerfile" -t "bos/zitadel-login:${IMAGE_TAG}" "$REPO_ROOT"
  docker build -f "$REPO_ROOT/tools/seed-zitadel/Dockerfile" -t "bos/seed-zitadel:${IMAGE_TAG}" "$REPO_ROOT"
  docker build -f "$REPO_ROOT/infra/postgres/Dockerfile" -t bos/postgres:16 "$REPO_ROOT/infra/postgres"
  docker build -f "$REPO_ROOT/infra/caddy/Dockerfile" -t "$caddy_image" "$REPO_ROOT/infra/caddy"

  echo "==> Verifying zero dev routes inside built workspace and portal images..."
  verify_tmp="$(mktemp -d)"
  trap 'rm -rf "$verify_tmp"' EXIT
  for app in workspace portal; do
    cid="$(docker create "bos/${app}:${IMAGE_TAG}")"
    mkdir -p "$verify_tmp/$app"
    docker cp "$cid:/app/apps/${app}/.next" "$verify_tmp/$app/.next"
    docker rm "$cid" >/dev/null
    node "$REPO_ROOT/apps/workspace/scripts/check-no-dev-routes.mjs" "$verify_tmp/$app/.next"
  done
  rm -rf "$verify_tmp"
  trap - EXIT
fi

if [[ "$RUN_GATE" -eq 1 ]]; then
  echo "==> Running full repository gate..."
  bash "$REPO_ROOT/tools/gate.sh"
fi

if [[ "$WITH_ENV" -eq 1 ]]; then
  echo "==> Running make-prod-env.sh..."
  bash "$REPO_ROOT/infra/scripts/make-prod-env.sh"
fi

echo
echo "Production build complete (BOS_BUILD_PROFILE=production, tag=$IMAGE_TAG)."
if [[ "$BUILD_DOCKER" -eq 1 ]]; then
  echo "To run with the production compose overlay, generate a prod .env via:"
  echo "  bash infra/scripts/make-prod-env.sh --help"
  echo "Or test locally with dev compose overlay:"
  echo "  bash infra/scripts/app-up.sh"
fi
