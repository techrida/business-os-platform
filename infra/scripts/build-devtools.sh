#!/usr/bin/env bash
# Setup and build Business OS in devtools mode (Linux and Windows WSL2).
# Runs per-machine setup checks, generates .env, builds packages and apps with BOS_BUILD_PROFILE=dev,
# starts the core Docker stack, exports the local CA, runs DB migrations, and seeds ZITADEL + dev personas.
#
# Usage: bash infra/scripts/build-devtools.sh [--yes] [--with-clamav] [--with-docker-apps] [--project <name>] [--skip-machine-setup]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/lib.sh"

REPO_ROOT="$(bos_repo_root)"
cd "$REPO_ROOT"

usage() {
  cat <<'EOF'
Usage: bash infra/scripts/build-devtools.sh [options]

Prepares, builds, migrates, and seeds Business OS with devtools (/dev/personas and Dev menu) enabled.

Options:
  -y, --yes                 Accept defaults without prompting
      --project <name>      Docker Compose project name (default: $COMPOSE_PROJECT_NAME or bos)
      --with-clamav         Start ClamAV container (files profile, ~1.8 GiB RAM)
      --with-docker-apps    Also build bos/api:dev, bos/workspace:dev, bos/portal:dev images (devtools enabled)
      --skip-machine-setup  Do not prompt to run dev-machine-setup.sh if tools are missing
  -h, --help                Show this help
EOF
}

WITH_CLAMAV=""
WITH_DOCKER_APPS=""
PROJECT_NAME="${COMPOSE_PROJECT_NAME:-}"
SKIP_MACHINE_SETUP=0

while (($# > 0)); do
  case "$1" in
    -y | --yes) export BOS_AUTO_YES=1; shift ;;
    --with-clamav) WITH_CLAMAV=1; shift ;;
    --with-docker-apps) WITH_DOCKER_APPS=1; shift ;;
    --skip-machine-setup) SKIP_MACHINE_SETUP=1; shift ;;
    --project)
      [[ $# -ge 2 && -n "$2" ]] || { echo "build-devtools: --project requires a value" >&2; exit 2; }
      PROJECT_NAME="$2"; shift 2 ;;
    -h | --help) usage; exit 0 ;;
    *) echo "build-devtools: unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

bos_warn_if_windows_mount "$REPO_ROOT"
bos_load_env_sh "$REPO_ROOT"

# 1. Check required host tools on Linux / WSL2.
collect_missing_tools() {
  missing_tools=()
  command -v node >/dev/null || missing_tools+=(node)
  command -v pnpm >/dev/null || missing_tools+=(pnpm)
  command -v docker >/dev/null || missing_tools+=(docker)
  command -v openssl >/dev/null || missing_tools+=(openssl)
  command -v curl >/dev/null || missing_tools+=(curl)
  command -v jq >/dev/null || missing_tools+=(jq)
}

collect_missing_tools
if [[ "${#missing_tools[@]}" -gt 0 ]]; then
  echo "Missing prerequisites: ${missing_tools[*]}" >&2
  if [[ "$SKIP_MACHINE_SETUP" -eq 0 ]] && bos_ask_yes_no "Run infra/scripts/dev-machine-setup.sh now to install missing prerequisites (Ubuntu/WSL2)?" "y"; then
    bash "$REPO_ROOT/infra/scripts/dev-machine-setup.sh"
    bos_load_env_sh "$REPO_ROOT"
    collect_missing_tools
    if [[ "${#missing_tools[@]}" -gt 0 ]]; then
      echo "Still missing prerequisites after setup: ${missing_tools[*]}. Open a new shell or install them manually, then retry." >&2
      exit 1
    fi
  else
    echo "Install Node 24, pnpm 11, Docker Compose v2, openssl, curl, and jq (or run: bash infra/scripts/dev-machine-setup.sh)." >&2
    exit 1
  fi
fi

bos_check_runtime_versions

if ! docker info >/dev/null 2>&1; then
  echo "Docker daemon is not running or current user lacks permission. Start Docker (or Docker Desktop on Windows) and retry." >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose v2 is not available. Install the docker-compose-v2 plugin (or Docker Desktop on Windows) and retry." >&2
  exit 1
fi

# 2. Per-machine questions (with sensible defaults).
if [[ -z "$PROJECT_NAME" ]]; then
  PROJECT_NAME="$(bos_ask_value "Docker Compose project name" "bos")"
fi
export COMPOSE_PROJECT_NAME="$PROJECT_NAME"

if [[ -z "$WITH_CLAMAV" ]]; then
  if bos_ask_yes_no "Enable ClamAV virus scanner container (files profile, ~1.8 GiB RAM)?" "n"; then
    WITH_CLAMAV=1
  else
    WITH_CLAMAV=0
  fi
fi

if [[ -z "$WITH_DOCKER_APPS" ]]; then
  if bos_ask_yes_no "Also build containerized devtools Docker images (bos/api, bos/workspace, bos/portal)?" "n"; then
    WITH_DOCKER_APPS=1
  else
    WITH_DOCKER_APPS=0
  fi
fi

TRUST_CA=0
if bos_is_wsl && command -v powershell.exe >/dev/null; then
  if bos_ask_yes_no "Trust local Caddy HTTPS CA in Windows browser store after core stack starts?" "y"; then
    TRUST_CA=1
  fi
fi

# 3. Ensure .env and stop any conflicting containers.
bash "$REPO_ROOT/infra/scripts/make-dev-env.sh"
bos_check_port_conflicts "$PROJECT_NAME" "$WITH_CLAMAV"

# If containerized app services from this project are running, stop them so Caddy routes cleanly to host dev servers.
app_services=(api worker workspace portal gotenberg)
running_apps="$(bos_dc "$REPO_ROOT" --profile app ps --status running -q "${app_services[@]}" 2>/dev/null || true)"
if [[ -n "$running_apps" ]]; then
  echo "Stopping existing containerized app services in project '$PROJECT_NAME'..."
  bos_dc "$REPO_ROOT" --profile app stop "${app_services[@]}" >/dev/null
fi

# 4. Install dependencies and build packages + devtools Next.js builds.
echo "==> Installing workspace dependencies..."
pnpm install --frozen-lockfile
# Avoid redundant pnpm 11 auto-installs on the immediately following build/migrate calls.
export pnpm_config_verify_deps_before_run="${pnpm_config_verify_deps_before_run:-false}"

echo "==> Building packages and devtools apps (BOS_BUILD_PROFILE=dev)..."
BOS_BUILD_PROFILE=dev pnpm -r --if-present run build
node "$REPO_ROOT/apps/workspace/scripts/check-no-dev-routes.mjs" --profile dev "$REPO_ROOT/apps/workspace/.next-devtools"

# 5. Start Docker infrastructure (core + optional files), export CA, migrate, seed, verify.
bos_caddy_upstream_host_defaults
profiles=(--profile core)
wait_timeout=300
if [[ "$WITH_CLAMAV" -eq 1 ]]; then
  profiles+=(--profile files)
  wait_timeout=600
fi

echo "==> Starting Docker infrastructure (${profiles[*]}, project=$PROJECT_NAME)..."
# Compose recreates Caddy automatically only if its upstream env vars differ (e.g. after a containerized run).
bos_dc "$REPO_ROOT" "${profiles[@]}" up -d --wait --wait-timeout "$wait_timeout"

echo "==> Exporting local Caddy root CA..."
bash "$REPO_ROOT/infra/scripts/export-dev-ca.sh"
export NODE_EXTRA_CA_CERTS="$REPO_ROOT/.dev/caddy-root.crt"

if [[ "$TRUST_CA" -eq 1 ]]; then
  bos_trust_dev_ca "$REPO_ROOT" || echo "Warning: Windows CA import did not complete; you can re-run trust-dev-ca.ps1 later." >&2
elif ! bos_is_wsl; then
  bos_trust_dev_ca "$REPO_ROOT" || true
fi

echo "==> Running database migrations..."
bash "$REPO_ROOT/infra/scripts/migrate-dev.sh"

echo "==> Seeding ZITADEL roles, OIDC clients, and dev personas..."
bos_dc "$REPO_ROOT" --profile tools run --rm seed-zitadel

if [[ ! -f "$REPO_ROOT/.dev/login-client.pat" ]]; then
  echo "==> Provisioning local dev login-client token (.dev/login-client.pat)..."
  zitadel_cid="$(bos_dc "$REPO_ROOT" --profile core ps -q zitadel-api | head -n 1)"
  if [[ -z "$zitadel_cid" ]]; then
    echo "build-devtools: zitadel-api container is not running; cannot provision .dev/login-client.pat." >&2
    exit 1
  fi
  admin_pat_tmp="$(mktemp "$REPO_ROOT/.dev/.admin.pat.XXXXXX")"
  trap 'rm -f "$admin_pat_tmp"' EXIT
  chmod 600 "$admin_pat_tmp"
  docker cp "$zitadel_cid:/zitadel/admin/admin.pat" "$admin_pat_tmp"
  chmod 600 "$admin_pat_tmp"
  (
    set -a
    # shellcheck disable=SC1091
    source "$REPO_ROOT/.dev/zitadel.env"
    set +a
    NODE_ENV=development \
      NODE_EXTRA_CA_CERTS="$REPO_ROOT/.dev/caddy-root.crt" \
      BOS_DEV_BOOTSTRAP_TOKEN_FILE="$admin_pat_tmp" \
      BOS_DEV_LOGIN_CLIENT_TOKEN_FILE="$REPO_ROOT/.dev/login-client.pat" \
      node "$REPO_ROOT/infra/scripts/dev-login-client.mjs" >/dev/null
  )
  rm -f "$admin_pat_tmp"
  trap - EXIT
  chmod 600 "$REPO_ROOT/.dev/login-client.pat" "$REPO_ROOT/.dev/personas.json" 2>/dev/null || true
fi

echo "==> Verifying core stack..."
bash "$REPO_ROOT/infra/scripts/check-core.sh"

# 6. Optional devtools Docker images.
if [[ "$WITH_DOCKER_APPS" -eq 1 ]]; then
  echo "==> Building devtools Docker images..."
  docker build -f "$REPO_ROOT/apps/api/Dockerfile" -t bos/api:dev "$REPO_ROOT"
  docker build --build-arg BOS_BUILD_PROFILE=dev -f "$REPO_ROOT/apps/workspace/Dockerfile" -t bos/workspace:dev "$REPO_ROOT"
  docker build --build-arg BOS_BUILD_PROFILE=dev -f "$REPO_ROOT/apps/portal/Dockerfile" -t bos/portal:dev "$REPO_ROOT"
fi

echo
echo "Devtools build and setup complete!"
bos_print_urls
project_flag=""
if [[ "$PROJECT_NAME" != "bos" ]]; then
  project_flag=" --project $PROJECT_NAME"
fi
echo
echo "Next: start all dev servers with:"
echo "  bash infra/scripts/run-dev.sh${project_flag}"
echo "Or in background:"
echo "  bash infra/scripts/run-dev.sh --bg${project_flag}"
