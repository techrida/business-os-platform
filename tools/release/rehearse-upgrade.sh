#!/usr/bin/env bash
# Rehearses the Upgrade section of RELEASE.md on an isolated rehearsal stack with test data only.
# It runs the upgrade drill, records a checkpoint, swaps to candidate images, applies manual steps,
# migrates and checks the database while writers are stopped, then reopens writers and runs smoke checks.
#
#   bash tools/release/rehearse-upgrade.sh --baseline <label> --out <dir> [--skip-drill]
#
# Progress is written to stderr. The last stdout line is one JSON result, also written to
# <dir>/rehearse-upgrade.json. The rehearsal is forbidden on production hosts and with the production compose file.
# Outbound mail must go to the stack's Mailpit. The script refuses a stack with live webhooks
# or integration connections, so it cannot send those calls during the rehearsal.

set -euo pipefail

usage_fail() {
  echo "usage: bash tools/release/rehearse-upgrade.sh --baseline <label> --out <dir> [--skip-drill]" >&2
  printf '{"result":"fail","step":"usage"}\n'
  exit 2
}

BASELINE=""
OUT=""
SKIP_DRILL=false
while (($#)); do
  case "$1" in
    --baseline)
      (($# >= 2)) || usage_fail
      BASELINE="$2"
      shift 2
      ;;
    --out)
      (($# >= 2)) || usage_fail
      OUT="$2"
      shift 2
      ;;
    --skip-drill)
      SKIP_DRILL=true
      shift
      ;;
    *) usage_fail ;;
  esac
done
[[ -n "$BASELINE" && -n "$OUT" ]] || usage_fail
[[ "$BASELINE" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || usage_fail

repo_root="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  log_line='{"result":"fail","step":"preflight"}'
  printf '%s\n' "$log_line"
  exit 1
}
repo_root="$(realpath "$repo_root")"
cd "$repo_root"
out_real="$(realpath -m -- "$OUT")" || usage_fail
case "$out_real" in
  "$repo_root"|"$repo_root"/*) usage_fail ;;
esac
umask 077
if ! mkdir -p -- "$out_real"; then
  printf '{"result":"fail","step":"preflight"}\n'
  exit 1
fi
OUT="$(realpath -- "$out_real")"

STEP=preflight
DRILL=""
CHECKPOINT=""
MIGRATE=""
C_TENANCY=""
C_AUDIT=""
C_RLS=""
REOPENED=""
SMOKE=""
SINK=""
DRILL_IMAGE_SWAP=false
CANDIDATE="$(git rev-parse HEAD)"
COMPOSE_PROJECT=bos-x-g15-rehearsal
export COMPOSE_PROJECT_NAME="$COMPOSE_PROJECT"
PROFILES=(--profile core --profile app --profile files)
SWAP=(api workspace portal zitadel-login)
RUNNING=(api workspace portal zitadel-login)
TAG_USERS=(migrate api worker workspace portal zitadel-login)

log() { printf '[rehearse-upgrade] %s\n' "$*" >&2; }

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
  docker image inspect -f '{{.Id}}' "bos/$1:rehearsal-$2"
}

use_images() {
  local which="$1" name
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

print_result() {
  local result="$1" line
  line="$(jq -cn \
    --arg result "$result" --arg step "$STEP" --arg baseline "$BASELINE" --arg candidate "$CANDIDATE" \
    --arg drill "$DRILL" --arg checkpoint "$CHECKPOINT" --arg reopened "$REOPENED" \
    --argjson migrate "$(json_bool "$MIGRATE")" \
    --argjson tenancy "$(json_bool "$C_TENANCY")" \
    --argjson audit "$(json_bool "$C_AUDIT")" \
    --argjson rls "$(json_bool "$C_RLS")" \
    --argjson smoke "$(json_bool "$SMOKE")" --argjson sink "$(json_bool "$SINK")" \
    '{result:$result,step:$step,baseline:$baseline,candidate:$candidate,drill:(if $drill == "" then null else $drill end),checkpoint:(if $checkpoint == "" then null else $checkpoint end),migrate:$migrate,checks:{tenancy:$tenancy,audit:$audit,rls:$rls},writersReopenedAt:(if $reopened == "" then null else $reopened end),smoke:$smoke,sink:$sink}')"
  printf '%s\n' "$line" >"$OUT/rehearse-upgrade.json"
  printf '%s\n' "$line"
}

on_exit() {
  local code=$?
  trap - EXIT
  if ((code != 0)); then
    if [[ "$DRILL_IMAGE_SWAP" == true ]]; then
      use_images baseline || log 'could not restore all baseline dev image tags after the drill'
      DRILL_IMAGE_SWAP=false
    fi
    log "FAILED at step: $STEP"
    case "$STEP" in
      candidate-images|system-role|migrate|checks) log "writers are still stopped: run tools/release/rehearse-rollback.sh --out $OUT" ;;
    esac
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

# Docker image tags are global to the daemon. Refuse to retag a :dev image while another project's container uses it.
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

running_services="$(compose "${PROFILES[@]}" ps --status running --services)"
for service in postgres api worker workspace portal zitadel-api caddy; do
  grep -Fxq "$service" <<<"$running_services" || { log "required rehearsal service is not running: $service"; exit 1; }
done

for name in "${SWAP[@]}"; do
  image_id "$name" baseline >/dev/null || { log "baseline image is missing for $name"; exit 1; }
  image_id "$name" candidate >/dev/null || { log "candidate image is missing for $name"; exit 1; }
done
for service in "${RUNNING[@]}"; do
  container="$(compose "${PROFILES[@]}" ps -q "$service")"
  [[ -n "$container" ]] || { log "running container is missing for $service"; exit 1; }
  running_image="$(docker inspect -f '{{.Image}}' "$container")"
  baseline_image="$(image_id "$service" baseline)"
  [[ "$running_image" == "$baseline_image" ]] || { log "$service is not running the rehearsal baseline image"; exit 1; }
done
[[ -z "$(git status --porcelain)" ]] || { log 'the repository working tree is not clean'; exit 1; }
[[ ! -e "$OUT/checkpoint.json" ]] || { log 'checkpoint.json already exists in the output folder'; exit 1; }
[[ ! -e "$OUT/drill" ]] || { log 'drill output already exists in the output folder'; exit 1; }
for db in bos zitadel; do
  [[ ! -e "$OUT/pre-$BASELINE-$db.dump" ]] || { log "pre-$BASELINE-$db.dump already exists in the output folder"; exit 1; }
done

STEP=sink
for service in api worker; do
  container="$(compose "${PROFILES[@]}" ps -q "$service")"
  environment="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$container")"
  grep -Fxq 'SMTP_URL=smtp://mailpit:1025' <<<"$environment" || {
    log "$service is not configured to send mail to the stack's Mailpit"
    exit 1
  }
done

for table in webhook_subscriptions integration_connections; do
  exists="$(printf "select to_regclass('app.%s') is not null;\n" "$table" | psql_live)"
  if [[ "$exists" == t ]]; then
    count="$(printf "select count(*) from app.%s where status = 'active';\n" "$table" | psql_live)"
  else
    count=0
  fi
  [[ "$count" == 0 ]] || { log "active rows exist in app.$table"; exit 1; }
done
SINK=true

STEP=drill
if [[ "$SKIP_DRILL" == true ]]; then
  DRILL=skipped
else
  DRILL_IMAGE_SWAP=true
  use_images candidate
  drill_stdout=""
  drill_status=0
  drill_stdout="$(bash infra/backup/upgrade-drill.sh --wave 5 --out "$OUT/drill" --from "$BASELINE" \
    2> >(while IFS= read -r output_line; do log "$output_line"; done))" || drill_status=$?
  use_images baseline
  DRILL_IMAGE_SWAP=false
  ((drill_status == 0)) || { log 'upgrade-drill.sh failed'; exit 1; }
  drill_result="$(printf '%s\n' "$drill_stdout" | tail -n 1)"
  printf '%s\n' "$drill_result" | jq -e '.result == "pass"' >/dev/null || {
    log 'upgrade-drill.sh did not report a passing result'
    exit 1
  }
  DRILL=pass
fi

STEP=checkpoint
umask 077
progress compose "${PROFILES[@]}" stop api worker workspace portal zitadel-login zitadel-api backup-scheduler caddy
CHECKPOINT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
ledger="$(printf 'select count(*), coalesce(max(id), 0) from drizzle.__drizzle_migrations;\n' | psql_live)"
IFS='|' read -r ledger_count ledger_max <<<"$ledger"
[[ "$ledger_count" =~ ^[0-9]+$ && "$ledger_max" =~ ^[0-9]+$ ]] || { log 'could not read the migration ledger'; exit 1; }

for db in bos zitadel; do
  temporary_dump="$(mktemp "$OUT/.pre-$BASELINE-$db.XXXXXX")"
  compose "${PROFILES[@]}" exec -T -u postgres postgres pg_dump -Fc --create -d "$db" >"$temporary_dump"
  progress compose "${PROFILES[@]}" exec -T -u postgres postgres pg_restore -f /dev/null <"$temporary_dump"
  mv -- "$temporary_dump" "$OUT/pre-$BASELINE-$db.dump"
done
bos_hash="$(sha256sum "$OUT/pre-$BASELINE-bos.dump" | cut -d' ' -f1)"
zitadel_hash="$(sha256sum "$OUT/pre-$BASELINE-zitadel.dump" | cut -d' ' -f1)"
checkpoint_temporary="$OUT/.checkpoint.json.$$"
jq -cn \
  --arg at "$CHECKPOINT" --arg baseline "$BASELINE" \
  --argjson ledgerCount "$ledger_count" --argjson ledgerMaxId "$ledger_max" \
  --arg bosHash "$bos_hash" --arg zitadelHash "$zitadel_hash" \
  --arg api "$(image_id api baseline)" --arg workspace "$(image_id workspace baseline)" \
  --arg portal "$(image_id portal baseline)" --arg zitadelLogin "$(image_id zitadel-login baseline)" \
  '{at:$at,baseline:$baseline,ledgerCount:$ledgerCount,ledgerMaxId:$ledgerMaxId,dumps:{bos:$bosHash,zitadel:$zitadelHash},images:{api:$api,workspace:$workspace,portal:$portal,"zitadel-login":$zitadelLogin}}' \
  >"$checkpoint_temporary"
mv -- "$checkpoint_temporary" "$OUT/checkpoint.json"

STEP=candidate-images
use_images candidate

STEP=system-role
# X-T03 and X-T06 both require the idempotent role provisioning step before migration.
bash infra/postgres/provision-system-role.sh 2>&1 | while IFS= read -r output_line; do log "$output_line"; done
bash infra/postgres/provision-system-role.sh 2>&1 | while IFS= read -r output_line; do log "$output_line"; done

STEP=migrate
progress compose --profile core --profile app run --rm --no-deps migrate
MIGRATE=true

STEP=checks
for check in check-tenancy check-audit check-rls; do
  if progress compose --profile core --profile app run --rm --no-deps -T migrate node "node_modules/@bos/db/dist/$check.js"; then
    case "$check" in
      check-tenancy) C_TENANCY=true ;;
      check-audit) C_AUDIT=true ;;
      check-rls) C_RLS=true ;;
    esac
  else
    case "$check" in
      check-tenancy) C_TENANCY=false ;;
      check-audit) C_AUDIT=false ;;
      check-rls) C_RLS=false ;;
    esac
  fi
done
[[ "$C_TENANCY" == true && "$C_AUDIT" == true && "$C_RLS" == true ]] || exit 1

STEP=reopen
progress compose "${PROFILES[@]}" up -d --wait --wait-timeout 300
REOPENED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
log "last safe point passed at $REOPENED: a rollback now loses every later write"

STEP=smoke
poll_api_status() {
  local path="$1" expected="$2" elapsed js
  js="fetch('http://127.0.0.1:3001$path').then(r => process.exit(r.status === $expected ? 0 : 1)).catch(() => process.exit(1))"
  for ((elapsed = 0; elapsed <= 120; elapsed += 2)); do
    if compose "${PROFILES[@]}" exec -T api node -e "$js" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}
poll_api_status /health/ready 200 || { log 'API readiness smoke check failed'; exit 1; }
poll_api_status /v1/me 401 || { log 'unauthenticated /v1/me smoke check failed'; exit 1; }
SMOKE=true

STEP=done
exit 0
