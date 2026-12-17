# Shared frame for tools/release/rehearse-upgrade.sh and tools/release/rehearse-rollback.sh.
# Sourced after argument parsing; callers set REHEARSE_NAME before sourcing.

COMPOSE_PROJECT=bos-x-g15-rehearsal
export COMPOSE_PROJECT_NAME="$COMPOSE_PROJECT"
PROFILES=(--profile core --profile app --profile files)
SWAP=(api workspace portal zitadel-login)
RUNNING=(api workspace portal zitadel-login)
TAG_USERS=(migrate api worker workspace portal zitadel-login)

resolve_repo_and_out() {
  local require_existing="${1:-false}"
  repo_root="$(git rev-parse --show-toplevel 2>/dev/null)" || {
    printf '{"result":"fail","step":"preflight"}\n'
    exit 1
  }
  repo_root="$(realpath "$repo_root")"
  cd "$repo_root"
  out_real="$(realpath -m -- "$OUT")" || usage_fail
  case "$out_real" in
    "$repo_root"|"$repo_root"/*) usage_fail ;;
  esac
  if [[ "$require_existing" == true ]]; then
    [[ -d "$out_real" ]] || usage_fail
  else
    umask 077
    if ! mkdir -p -- "$out_real"; then
      printf '{"result":"fail","step":"preflight"}\n'
      exit 1
    fi
  fi
  OUT="$(realpath -- "$out_real")"
}

log() { printf '[%s] %s\n' "${REHEARSE_NAME:-rehearse}" "$*" >&2; }

compose() {
  WORKSPACE_UPSTREAM=workspace:3000 API_UPSTREAM=api:3001 PORTAL_UPSTREAM=portal:3000 \
    docker compose --env-file .env -p "$COMPOSE_PROJECT" -f infra/compose/compose.yaml -f infra/compose/compose.dev.yaml "$@"
}

progress() {
  "$@" 2>&1 | while IFS= read -r output_line; do log "$output_line"; done
}

psql_live() {
  compose "${PROFILES[@]}" exec -T -u postgres postgres psql -qAt -v ON_ERROR_STOP=1 -d bos
}

image_id() {
  docker image inspect -f '{{.Id}}' "bos/$1:rehearsal-${2:-baseline}"
}

use_images() {
  local which="${1:-baseline}" name
  for name in "${SWAP[@]}"; do
    docker tag "bos/$name:rehearsal-$which" "bos/$name:dev"
  done
}

json_bool() {
  case "$1" in
    true|false) printf '%s' "$1" ;;
    *) printf 'null' ;;
  esac
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || { log "$1 is not installed"; return 1; }
}

require_rehearsal_prereqs() {
  local command_name
  for command_name in docker git jq realpath sha256sum; do require_command "$command_name"; done
  [[ -f .env ]] || { log '.env is missing'; exit 1; }
}

# Docker image tags are global to the daemon. Refuse to retag a :dev image while another project's container uses it.
guard_global_dev_tags() {
  local service containers container project image
  for service in "${TAG_USERS[@]}"; do
    containers="$(docker ps -aq --filter "label=com.docker.compose.service=$service")"
    while IFS= read -r container; do
      [[ -n "$container" ]] || continue
      project="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$container")"
      [[ "$project" == "$COMPOSE_PROJECT" ]] && continue
      image="$(docker inspect -f '{{.Config.Image}}' "$container")"
      case "$image" in
        bos/api:dev | bos/workspace:dev | bos/portal:dev | bos/zitadel-login:dev)
          log "the global dev image for $service is used by another Compose project; refusing image tag changes"
          exit 1
          ;;
      esac
    done <<<"$containers"
  done
}

poll_api_status() {
  local path="$1" expected="$2" elapsed js
  js="fetch('http://127.0.0.1:3001$path').then(r => process.exit(r.status === $expected ? 0 : 1)).catch(() => process.exit(1))"
  for ((elapsed = 0; elapsed <= 120; elapsed += 2)); do
    if compose "${PROFILES[@]}" exec -T api node -e "$js" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}
