#!/usr/bin/env bash
# Shared bash helpers for Business OS dev/devtools/prod scripts.
# Sourced by build-devtools.sh, run-dev.sh, and build-prod.sh; not executed directly.

bos_repo_root() {
  cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P
}

bos_is_wsl() {
  [[ -n "${WSL_DISTRO_NAME:-}" ]] || grep -qiE 'microsoft|wsl' /proc/version 2>/dev/null
}

bos_is_windows_mount() {
  local path=$1
  [[ "$path" =~ ^/mnt/[a-zA-Z](/|$) ]]
}

bos_warn_if_windows_mount() {
  local root=$1
  if bos_is_wsl && bos_is_windows_mount "$root"; then
    cat >&2 <<EOF
note: repository is on a Windows mount ($root).
      Docker bind mounts and Next/Nest file watchers work faster when cloned inside WSL
      (for example ~/src/business-os-platform). Continuing from here anyway.
EOF
  fi
}

bos_load_env_sh() {
  local root=$1
  if [[ -f "$root/infra/scripts/env.sh" ]]; then
    # shellcheck disable=SC1091
    source "$root/infra/scripts/env.sh"
  fi
}

# bos_ask_yes_no "Prompt?" "y|n"
# Honors BOS_AUTO_YES=1 (or non-interactive stdin) by picking the default.
bos_ask_yes_no() {
  local prompt=$1
  local default=${2:-y}
  local hint="[Y/n]"
  [[ "$default" == "n" ]] && hint="[y/N]"

  if [[ "${BOS_AUTO_YES:-0}" == "1" || ! -t 0 ]]; then
    echo "$prompt $hint -> $default (default)"
    [[ "$default" == "y" ]]
    return $?
  fi

  local reply
  while true; do
    read -r -p "$prompt $hint: " reply || reply=""
    reply="${reply:-$default}"
    case "${reply,,}" in
      y | yes) return 0 ;;
      n | no) return 1 ;;
      *) echo "Please answer y or n." >&2 ;;
    esac
  done
}

# bos_ask_value "Prompt" "default" -> prints selected value to stdout
bos_ask_value() {
  local prompt=$1
  local default=$2
  if [[ "${BOS_AUTO_YES:-0}" == "1" || ! -t 0 ]]; then
    echo "$prompt [$default] -> $default" >&2
    printf '%s' "$default"
    return 0
  fi
  local reply
  read -r -p "$prompt [$default]: " reply || reply=""
  printf '%s' "${reply:-$default}"
}

bos_dc() {
  local root=$1
  shift
  docker compose \
    --env-file "$root/.env" \
    -f "$root/infra/compose/compose.yaml" \
    -f "$root/infra/compose/compose.dev.yaml" \
    "$@"
}

bos_caddy_upstream_host_defaults() {
  export WORKSPACE_UPSTREAM="${WORKSPACE_UPSTREAM_HOST:-host.docker.internal:3000}"
  export API_UPSTREAM="${API_UPSTREAM_HOST:-host.docker.internal:3001}"
  export PORTAL_UPSTREAM="${PORTAL_UPSTREAM_HOST:-host.docker.internal:3002}"
}

bos_trust_dev_ca() {
  local root=$1
  local cert="$root/.dev/caddy-root.crt"
  if [[ ! -f "$cert" ]]; then
    echo "trust-ca: $cert does not exist yet; skipping." >&2
    return 1
  fi

  if bos_is_wsl && command -v powershell.exe >/dev/null && command -v wslpath >/dev/null; then
    local win_script win_cert
    win_script="$(wslpath -w "$root/infra/scripts/trust-dev-ca.ps1")"
    win_cert="$(wslpath -w "$cert")"
    echo "Importing Caddy root CA into Windows user certificate store (click Yes if prompted)..."
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$win_script" -CertPath "$win_cert"
    return $?
  fi

  if [[ -d /usr/local/share/ca-certificates ]] && command -v update-ca-certificates >/dev/null; then
    echo "To trust $cert system-wide on Linux, run:"
    echo "  sudo cp \"$cert\" /usr/local/share/ca-certificates/bos-caddy-root.crt && sudo update-ca-certificates"
    if [[ "${BOS_AUTO_YES:-0}" != "1" && -t 0 ]] && bos_ask_yes_no "Install Caddy root CA into Linux trust store now (uses sudo)?" "n"; then
      sudo cp "$cert" /usr/local/share/ca-certificates/bos-caddy-root.crt
      sudo update-ca-certificates
    fi
  else
    echo "Trust $cert in your browser or OS trust store so https://*.localhost loads without warnings."
  fi
}

# Check for containers outside $project holding dev ports on loopback/wildcard (80, 443, 5432, 6379, 1025, plus 3310/3311 with ClamAV).
bos_check_port_conflicts() {
  local project=$1
  local with_clamav=${2:-0}
  command -v docker >/dev/null || return 0

  local ports="80|443|5432|6379|1025"
  if [[ "$with_clamav" -eq 1 ]]; then
    ports="${ports}|3310|3311"
  fi

  local lines conflict_ids=() conflict_projects=() conflict_desc=()
  # Use a non-whitespace delimiter so an empty Compose project label is not collapsed by `read`.
  lines="$(docker ps --format '{{.ID}}|{{.Names}}|{{.Label "com.docker.compose.project"}}|{{.Ports}}' 2>/dev/null || true)"
  [[ -n "$lines" ]] || return 0

  while IFS='|' read -r cid cname cproj cports; do
    [[ -n "$cid" ]] || continue
    [[ "$cproj" == "$project" ]] && continue
    if [[ "$cports" =~ (0\.0\.0\.0|127\.0\.0\.1|\[::\]|\[::1\]):(${ports})-\> ]]; then
      conflict_ids+=("$cid")
      if [[ -n "$cproj" ]]; then
        conflict_projects+=("$cproj")
      fi
      conflict_desc+=("  - $cname (id=$cid, project=${cproj:-none}, ports=$cports)")
    fi
  done <<< "$lines"

  if [[ "${#conflict_ids[@]}" -eq 0 ]]; then
    return 0
  fi

  echo "Found running containers from another stack using Business OS dev ports:" >&2
  printf '%s\n' "${conflict_desc[@]}" >&2
  if [[ "${#conflict_projects[@]}" -gt 0 ]]; then
    local uniq_projs
    uniq_projs="$(printf '%s\n' "${conflict_projects[@]}" | sort -u | tr '\n' ' ')"
    echo "You can stop them with: docker compose -p <project> down   (projects: $uniq_projs)" >&2
  else
    echo "You can stop them with: docker stop ${conflict_ids[*]}" >&2
  fi

  if bos_ask_yes_no "Stop these conflicting containers now?" "n"; then
    docker stop "${conflict_ids[@]}" >/dev/null
    echo "Stopped conflicting containers."
  else
    echo "Warning: continuing with conflicting ports; docker compose up may fail until they are stopped." >&2
  fi
}

# Check if a host TCP port is already bound on 127.0.0.1.
bos_port_in_use() {
  local port=$1
  timeout 1 bash -c "</dev/tcp/127.0.0.1/$port" 2>/dev/null
}

# Verify Node.js (>=24) and pnpm (11.x) match package.json engines.
bos_check_runtime_versions() {
  local node_ver pnpm_ver node_major pnpm_major
  node_ver="$(node -v 2>/dev/null || true)"
  if [[ "$node_ver" =~ ^v?([0-9]+) ]]; then
    node_major="${BASH_REMATCH[1]}"
    if ((node_major < 24)); then
      echo "Node.js >= 24 is required (found $node_ver). Install Node 24 or run: bash infra/scripts/dev-machine-setup.sh" >&2
      return 1
    fi
  else
    echo "Could not determine Node.js version (got '${node_ver:-empty}'). Install Node 24 or run: bash infra/scripts/dev-machine-setup.sh" >&2
    return 1
  fi

  pnpm_ver="$(pnpm -v 2>/dev/null || true)"
  if [[ "$pnpm_ver" =~ ^v?([0-9]+) ]]; then
    pnpm_major="${BASH_REMATCH[1]}"
    if ((pnpm_major != 11)); then
      echo "pnpm 11.x is required (found $pnpm_ver). Run: bash infra/scripts/dev-machine-setup.sh" >&2
      return 1
    fi
  else
    echo "Could not determine pnpm version (got '${pnpm_ver:-empty}'). Run: bash infra/scripts/dev-machine-setup.sh" >&2
    return 1
  fi
}

# Read the last KEY=VALUE assignment from $root/.env without exporting unrelated keys.
bos_read_env_var() {
  local root=$1 key=$2 default=${3:-}
  local line="" val
  if [[ -f "$root/.env" ]]; then
    line="$(grep -E "^${key}=" "$root/.env" | tail -n 1 || true)"
  fi
  if [[ -n "$line" ]]; then
    val="${line#*=}"
    val="${val%$'\r'}"
    if [[ "$val" =~ ^\"(.*)\"$ || "$val" =~ ^\'(.*)\'$ ]]; then
      val="${BASH_REMATCH[1]}"
    fi
    printf '%s' "$val"
  else
    printf '%s' "$default"
  fi
}

# Load env files for a single host-run dev service, keeping CA, persona, and file paths absolute.
bos_load_service_env() {
  local root=$1
  local svc=$2
  local clamav_running=${3:-auto}

  set -a
  # shellcheck disable=SC1091
  source "$root/.env"
  # shellcheck disable=SC1091
  source "$root/.dev/zitadel.env"
  case "$svc" in
    api | worker)
      # shellcheck disable=SC1091
      source "$root/.dev/zitadel-api.env"
      if [[ "$svc" == "api" ]]; then
        # The MCP OAuth bridge exchanges and refreshes tokens as the confidential Workspace OIDC client.
        # shellcheck disable=SC1091
        source "$root/.dev/zitadel-workspace.env"
      fi
      if [[ "$svc" == "worker" ]]; then
        # .env's METRICS_PORT belongs to the API; compose keeps the host worker on 9465.
        export METRICS_PORT=9465
      fi
      ;;
    workspace)
      # shellcheck disable=SC1091
      source "$root/.dev/zitadel-workspace.env"
      ;;
    portal)
      # shellcheck disable=SC1091
      source "$root/.dev/zitadel-portal.env"
      export SESSION_ENC_KEY="${PORTAL_SESSION_ENC_KEY:-}"
      export SESSION_ENC_KEY_ID="${PORTAL_SESSION_ENC_KEY_ID:-p1}"
      export OIDC_REDIRECT_URI="https://${PORTAL_HOST:-portal.localhost}/auth/callback"
      ;;
    *)
      echo "bos_load_service_env: unknown service '$svc'" >&2
      set +a
      return 2
      ;;
  esac
  set +a

  # pnpm --filter runs scripts with cwd=apps/<name>, so relative paths from .env fail unless resolved from repo root.
  export NODE_EXTRA_CA_CERTS="$root/.dev/caddy-root.crt"
  export BOS_DEV_PERSONAS_FILE="$root/.dev/personas.json"
  export FILES_ROOT="$root/.dev/files"

  if [[ "$svc" == "workspace" || "$svc" == "portal" ]]; then
    # .env.example leaves BOS_DEV_IDENTITY_API_URL= blank; unset empty so `?? OIDC_ISSUER` falls back properly.
    if [[ -z "${BOS_DEV_IDENTITY_API_URL:-}" ]]; then
      unset BOS_DEV_IDENTITY_API_URL
    fi
    if [[ -z "${BOS_DEV_LOGIN_CLIENT_TOKEN_FILE:-}" && -f "$root/.dev/login-client.pat" ]]; then
      export BOS_DEV_LOGIN_CLIENT_TOKEN_FILE="$root/.dev/login-client.pat"
    fi
  fi

  if [[ "$clamav_running" == "off" && -z "${DOCUMENTS_SCAN_MODE:-}" ]]; then
    export DOCUMENTS_SCAN_MODE=off
  fi
}

bos_print_urls() {
  cat <<'EOF'
Local URLs:
  Staff Workspace:            https://app.localhost
  Dev personas switcher:      https://app.localhost/dev/personas
  Customer Portal:            https://portal.localhost
  Vendor Portal:              https://portal.localhost/vendor
  HTTP API (health):          https://api.localhost/health/ready
  ZITADEL Login & Console:    https://auth.localhost  (/ui/console)
  Mailpit (dev emails):       https://mail.localhost
EOF
}
