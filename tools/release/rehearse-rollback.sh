#!/usr/bin/env bash
# Rehearses the Rollback section of RELEASE.md on the isolated rehearsal stack made by
# rehearse-upgrade.sh. It verifies the dumps, stops writers, restores both databases and the
# baseline images, then measures recovery through the readiness checks.
#
#   bash tools/release/rehearse-rollback.sh --out <dir>
#
# Progress is written to stderr. The last stdout line is one JSON result, also written to
# <dir>/rehearse-rollback.json. The rehearsal is forbidden on production hosts and with the production compose file.

set -euo pipefail

usage_fail() {
  echo "usage: bash tools/release/rehearse-rollback.sh --out <dir>" >&2
  printf '{"result":"fail","step":"usage"}\n'
  exit 2
}

OUT=""
while (($#)); do
  case "$1" in
    --out)
      (($# >= 2)) || usage_fail
      OUT="$2"
      shift 2
      ;;
    *) usage_fail ;;
  esac
done
[[ -n "$OUT" ]] || usage_fail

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
[[ -d "$out_real" ]] || usage_fail
OUT="$(realpath -- "$out_real")"

STEP=preflight
CHECKPOINT=""
BASELINE=""
BASELINE_VERSION_RESTORED=""
RECOVERY=""
LEDGER_MATCHES=""
IMAGES_MATCH=""
HEALTH=""
WRITES_LOST_AFTER=""
T0=""
T1=""
COMPOSE_PROJECT=bos-x-g15-rehearsal
export COMPOSE_PROJECT_NAME="$COMPOSE_PROJECT"
PROFILES=(--profile core --profile app --profile files)
SWAP=(api workspace portal zitadel-login)
TAG_USERS=(migrate api worker workspace portal zitadel-login)
RUNNING=(api workspace portal zitadel-login)

log() { printf '[rehearse-rollback] %s\n' "$*" >&2; }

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
  docker image inspect -f '{{.Id}}' "bos/$1:rehearsal-baseline"
}

use_images() {
  local name
  for name in "${SWAP[@]}"; do
    docker tag "bos/$name:rehearsal-baseline" "bos/$name:dev"
  done
}

json_bool() {
  case "$1" in
    true|false) printf '%s' "$1" ;;
    *) printf 'null' ;;
  esac
}

json_number() {
  [[ "$1" =~ ^[0-9]+$ ]] && printf '%s' "$1" || printf 'null'
}

print_result() {
  local result="$1" line
  line="$(jq -cn \
    --arg result "$result" --arg step "$STEP" --arg checkpoint "$CHECKPOINT" \
    --arg baseline "$BASELINE_VERSION_RESTORED" --arg writesLostAfter "$WRITES_LOST_AFTER" \
    --argjson recoverySeconds "$(json_number "$RECOVERY")" \
    --argjson ledgerMatches "$(json_bool "$LEDGER_MATCHES")" \
    --argjson imagesMatch "$(json_bool "$IMAGES_MATCH")" \
    --argjson health "$(json_bool "$HEALTH")" \
    '{result:$result,step:$step,checkpoint:(if $checkpoint == "" then null else $checkpoint end),baselineVersionRestored:(if $baseline == "" then null else $baseline end),recoverySeconds:$recoverySeconds,ledgerMatches:$ledgerMatches,imagesMatch:$imagesMatch,health:$health,writesLostAfter:(if $writesLostAfter == "" then null else $writesLostAfter end)}')"
  printf '%s\n' "$line" >"$OUT/rehearse-rollback.json"
  printf '%s\n' "$line"
}

on_exit() {
  local code=$?
  trap - EXIT
  if ((code != 0)); then
    log "FAILED at step: $STEP"
    print_result fail
    exit 1
  fi
  print_result pass
}
trap on_exit EXIT
trap 'exit 130' INT TERM

require_command() {
  command -v "$1" >/dev/null 2>&1 || { log "$1 is not installed"; return 1; }
}

for command_name in docker git jq realpath sha256sum; do require_command "$command_name"; done
[[ -f .env ]] || { log '.env is missing'; exit 1; }
[[ -f "$OUT/checkpoint.json" && -f "$OUT/rehearse-upgrade.json" ]] || {
  log 'checkpoint.json and a passing rehearse-upgrade.json are required'
  exit 1
}
jq -e '.result == "pass"' "$OUT/rehearse-upgrade.json" >/dev/null || {
  log 'the upgrade rehearsal did not pass'
  exit 1
}
CHECKPOINT="$(jq -r '.at // empty' "$OUT/checkpoint.json")"
BASELINE="$(jq -r '.baseline // empty' "$OUT/checkpoint.json")"
WRITES_LOST_AFTER="$(jq -r '.writersReopenedAt // empty' "$OUT/rehearse-upgrade.json")"
[[ -n "$CHECKPOINT" && "$BASELINE" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
  log 'checkpoint metadata is invalid'
  exit 1
}
for db in bos zitadel; do
  [[ -f "$OUT/pre-$BASELINE-$db.dump" ]] || { log "pre-$BASELINE-$db.dump is missing"; exit 1; }
done

for name in "${SWAP[@]}"; do
  baseline_id="$(image_id "$name")" || { log "baseline image is missing for $name"; exit 1; }
  checkpoint_id="$(jq -r --arg name "$name" '.images[$name] // empty' "$OUT/checkpoint.json")"
  [[ -n "$checkpoint_id" && "$baseline_id" == "$checkpoint_id" ]] || {
    log "baseline image for $name differs from the checkpoint"
    exit 1
  }
done

# Docker image tags are global to the daemon. Refuse to retag :dev while another project may use them.
for service in "${TAG_USERS[@]}"; do
  containers="$(docker ps -aq --filter "label=com.docker.compose.service=$service")"
  while IFS= read -r container; do
    [[ -n "$container" ]] || continue
    project="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$container")"
    [[ "$project" == "$COMPOSE_PROJECT" ]] || {
      log "the global dev image for $service is used by another Compose project; refusing image tag changes"
      exit 1
    }
  done <<<"$containers"
done

# Docker image tags are global to the daemon. Refuse to retag :dev while another project may use them.
for service in "${TAG_USERS[@]}"; do
  containers="$(docker ps -aq --filter "label=com.docker.compose.service=$service")"
  while IFS= read -r container; do
    [[ -n "$container" ]] || continue
    project="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$container")"
    [[ "$project" == "$COMPOSE_PROJECT" ]] || {
      log "the global dev image for $service is used by another Compose project; refusing image tag changes"
      exit 1
    }
  done <<<"$containers"
done

STEP=dumps-readable
for db in bos zitadel; do
  dump="$OUT/pre-$BASELINE-$db.dump"
  progress compose "${PROFILES[@]}" exec -T -u postgres postgres pg_restore -f /dev/null <"$dump"
  expected_hash="$(jq -r --arg db "$db" '.dumps[$db] // empty' "$OUT/checkpoint.json")"
  actual_hash="$(sha256sum "$dump" | cut -d' ' -f1)"
  [[ -n "$expected_hash" && "$actual_hash" == "$expected_hash" ]] || {
    log "pre-$BASELINE-$db.dump does not match the checkpoint checksum"
    exit 1
  }
done

STEP=stop
T0="$(date +%s)"
progress compose "${PROFILES[@]}" stop api worker workspace portal zitadel-api zitadel-login backup-scheduler caddy

STEP=restore
for db in bos zitadel; do
  progress compose "${PROFILES[@]}" exec -T -u postgres postgres dropdb --force --if-exists "$db"
  progress compose "${PROFILES[@]}" exec -T -u postgres postgres pg_restore --exit-on-error --create -d postgres <"$OUT/pre-$BASELINE-$db.dump"
done

STEP=baseline-images
use_images baseline

STEP=start
progress compose "${PROFILES[@]}" up -d --wait --wait-timeout 300

STEP=health
poll_api_status() {
  local path="$1" expected="$2" elapsed js
  js="fetch('http://127.0.0.1:3001$path').then(r => process.exit(r.status === $expected ? 0 : 1)).catch(() => process.exit(1))"
  for ((elapsed = 0; elapsed <= 120; elapsed += 2)); do
    if compose "${PROFILES[@]}" exec -T api node -e "$js" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}
poll_api_status /health/ready 200 || { log 'API readiness health check failed'; exit 1; }
poll_api_status /v1/me 401 || { log 'unauthenticated /v1/me health check failed'; exit 1; }
HEALTH=true
T1="$(date +%s)"
RECOVERY=$((T1 - T0))

STEP=verify
ledger="$(printf 'select count(*), coalesce(max(id), 0) from drizzle.__drizzle_migrations;\n' | psql_live)"
IFS='|' read -r ledger_count ledger_max <<<"$ledger"
expected_count="$(jq -r '.ledgerCount' "$OUT/checkpoint.json")"
expected_max="$(jq -r '.ledgerMaxId' "$OUT/checkpoint.json")"
if [[ "$ledger_count" == "$expected_count" && "$ledger_max" == "$expected_max" ]]; then
  LEDGER_MATCHES=true
else
  LEDGER_MATCHES=false
fi

IMAGES_MATCH=true
for service in "${RUNNING[@]}"; do
  container="$(compose "${PROFILES[@]}" ps -q "$service")"
  if [[ -z "$container" ]]; then
    IMAGES_MATCH=false
    continue
  fi
  running_image="$(docker inspect -f '{{.Image}}' "$container")"
  checkpoint_image="$(jq -r --arg name "$service" '.images[$name] // empty' "$OUT/checkpoint.json")"
  [[ -n "$checkpoint_image" && "$running_image" == "$checkpoint_image" ]] || IMAGES_MATCH=false
done
if [[ "$LEDGER_MATCHES" == true && "$IMAGES_MATCH" == true ]]; then
  BASELINE_VERSION_RESTORED="$BASELINE"
else
  exit 1
fi

STEP=done
exit 0
