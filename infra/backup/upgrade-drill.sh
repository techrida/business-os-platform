#!/usr/bin/env bash
# Upgrade drill (X-G01): restores the newest backup into a throwaway database server, applies this build's migrations
# to that copy, times it, checks the result and starts the API on it in a project of its own. It never changes the
# live database, and checks that itself (step live-untouched).
#
#   bash infra/backup/upgrade-drill.sh --wave <n> --out <dir> [--from <tag>] [--mode full|both-orders|role-probe|sink|grants] [--made-up agree|differ|policy|grant]
#   bash backup/upgrade-drill.sh ...      (unpacked release bundle, with BOS_ENV_FILE exported)
#
# Modes (default full):
#   full         restore, role probe (when a tenant-policy migration is pending), both orders (when a hotfix migration
#                exists), the real upgrade of the copy, check-tenancy, check-audit, check-rls, API start-up, sink
#   role-probe   the migrate entry refuses when bos_system is absent, lacks BYPASSRLS or lacks a lookup grant, and
#                leaves the database unchanged; with the role correct it migrates
#   both-orders  hotfix-then-P7 and P7-then-hotfix give the same database (repository checkout only)
#   sink         mail queued in the copy is never delivered
#   grants       a manifest table an old backup lacks gets its bos_system grant after the migration
# --made-up proves a mode with a throwaway migration (tools/upgrade-drill-folders.mjs; repository checkout only):
#   agree|differ with both-orders, policy with role-probe, grant with grants.
# --from is a label written into the result, not a check.
#
# Output: progress goes to stderr, each line starting [upgrade-drill]. The last line on stdout is one JSON line, also
# written to <dir>/upgrade-drill-wave<n>.json (mode full) or <dir>/upgrade-drill-wave<n>-<mode>.json:
#   {"result":"pass","mode":"full","wave":2,"from":"v0.5.8","head":"<sha>","migrateSeconds":41,"checks":{...},"grantsAddedAfterMigration":[],"step":"done"}
#   {"result":"fail",...,"step":"<the step that failed>"}
#   {"result":"fail","step":"usage"}
# A check is true (passed), false (failed or not reached) or null (not part of this run).
# Exit codes: 0 every step passed; 1 a step failed; exit 2 on a usage error.
#
# Isolation (RESOLUTIONS-R3 R-38): the throwaway server is a detached run of the restore-drill service, named
# bos-upgrade-drill-pg. Every database URL the script makes names that host, and run_node refuses any other. The
# migrate service only ever runs through `compose run --no-deps` with both URLs set for one clone. The API, its queue
# and the mail sink run in the drill's own compose project (upgrade-drill.compose.yaml), which is checked before it
# starts: no endpoint, network or writable mount of the original stack.
#
# Both orders compare schema, grants, policies, row counts and row content of schemas app, audit and ops. Not
# compared, on purpose: column position; rows of schema audit and of drizzle.__drizzle_migrations (ids, times and
# chain hashes differ between any two runs); values of uuid and timestamp columns (generated per run).
#
# The drill shares the volume pgdata-drill with restore-drill.sh: never run the two at the same time. The preflight
# sees a running upgrade drill (its containers) but cannot see a running restore-drill.sh.
# Needs about 1 GB of memory and the free disk space of one database copy for its run time.
set -euo pipefail

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
# A repository checkout has this script at infra/backup/. An unpacked release bundle mirrors infra/ at its own root.
if [[ "$(basename "$(dirname "$script_dir")")" == infra ]]; then
  bundle=""
  cd "$script_dir/../.."
else
  bundle=$(dirname "$script_dir")
  cd "$bundle"
fi

USAGE='bash infra/backup/upgrade-drill.sh --wave <n> --out <dir> [--from <tag>] [--mode full|both-orders|role-probe|sink|grants] [--made-up agree|differ|policy|grant]'

log() { echo "[upgrade-drill] $*" >&2; }

usage_fail() {
  STEP=usage
  echo "usage: $USAGE" >&2
  [[ $# -eq 0 ]] || echo "[upgrade-drill] $1" >&2
  printf '{"result":"fail","step":"%s"}\n' "$STEP"
  exit 2
}

# ---- arguments (before the EXIT trap: a usage error cleans nothing) -------------------------------------------------
WAVE="" OUT="" FROM="v0.5.8" MODE="full" MADE_UP=""
while [[ $# -gt 0 ]]; do
  [[ $# -ge 2 ]] || usage_fail "$1 needs a value"
  case "$1" in
    --wave) WAVE=$2 ;;
    --out) OUT=$2 ;;
    --from) FROM=$2 ;;
    --mode) MODE=$2 ;;
    --made-up) MADE_UP=$2 ;;
    *) usage_fail "unknown option: $1" ;;
  esac
  shift 2
done
[[ -n "$WAVE" && -n "$OUT" ]] || usage_fail "--wave and --out are required"
[[ "$WAVE" =~ ^[0-9]+$ ]] || usage_fail "--wave takes digits only"
[[ "$FROM" =~ ^[A-Za-z0-9._-]+$ ]] || usage_fail "--from takes letters, digits, dots, dashes and underscores"
case "$MODE" in full | both-orders | role-probe | sink | grants) ;; *) usage_fail "unknown mode: $MODE" ;; esac
case "$MODE:$MADE_UP" in
  *: | both-orders:agree | both-orders:differ | role-probe:policy | grants:grant) ;;
  *) usage_fail "--made-up $MADE_UP does not fit --mode $MODE" ;;
esac
if [[ -n "$bundle" && (-n "$MADE_UP" || "$MODE" == both-orders) ]]; then
  usage_fail "--made-up and --mode both-orders need a repository checkout"
fi
WAVE=$((10#$WAVE))

# From here on stdout is stderr; the result line goes to fd 3, the real stdout.
exec 3>&1 1>&2

# ---- state -------------------------------------------------------------------------------------------------------
STEP=preflight
PG_CREATED=""
PROJECT_CHECKED=""
CLEAN_NEEDED=""
LIVE_BEFORE=""
TMP=""
RESULT_FILE=""
MIGRATE_SECONDS=null
GRANTS_ADDED=null
C_TENANCY=null C_AUDIT=null C_RLS=null C_SMOKE=null C_BOTH=null C_PROBE=null C_SINK=null C_ISOLATION=null C_GRANTS=null
case "$MODE" in
  full) C_TENANCY=false C_AUDIT=false C_RLS=false C_SMOKE=false C_BOTH=false C_PROBE=false C_SINK=false C_ISOLATION=false C_GRANTS=false ;;
  role-probe) C_PROBE=false ;;
  both-orders) C_BOTH=false ;;
  sink) C_SMOKE=false C_SINK=false C_ISOLATION=false C_GRANTS=false ;;
  grants) C_GRANTS=false ;;
esac
if [[ "$MODE" == full ]]; then
  RESULT_NAME="upgrade-drill-wave${WAVE}.json"
else
  RESULT_NAME="upgrade-drill-wave${WAVE}-${MODE}.json"
fi
HEAD_SHA=unknown
if [[ -z "$bundle" ]] && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  HEAD_SHA=$(git rev-parse HEAD)
fi

print_result() {
  local line
  line=$(printf '{"result":"%s","mode":"%s","wave":%s,"from":"%s","head":"%s","migrateSeconds":%s,"checks":{"tenancy":%s,"audit":%s,"rls":%s,"smoke":%s,"bothOrders":%s,"roleProbe":%s,"sink":%s,"isolation":%s,"grants":%s},"grantsAddedAfterMigration":%s,"step":"%s"}' \
    "$1" "$MODE" "$WAVE" "$FROM" "$HEAD_SHA" "$MIGRATE_SECONDS" \
    "$C_TENANCY" "$C_AUDIT" "$C_RLS" "$C_SMOKE" "$C_BOTH" "$C_PROBE" "$C_SINK" "$C_ISOLATION" "$C_GRANTS" \
    "$GRANTS_ADDED" "$STEP")
  if [[ -n "$RESULT_FILE" ]]; then
    # A fresh temporary file beside the target, renamed over it (never into it): a full disk, a symlink or a
    # directory at the target never leaves a truncated, stale or misplaced result.
    local tmp
    { tmp=$(mktemp "$RESULT_FILE.XXXXXX") && printf '%s\n' "$line" >"$tmp" && mv -fT "$tmp" "$RESULT_FILE"; } || {
      log "could not write $RESULT_FILE"
      [[ -z "${tmp:-}" ]] || rm -f "$tmp"
      # A pass that could not be recorded is not printed: the caller fails the run (step result-file).
      [[ "$1" == pass ]] || printf '%s\n' "$line" >&3
      return 1
    }
  fi
  printf '%s\n' "$line" >&3
}

# ---- compose helpers ---------------------------------------------------------------------------------------------
if [[ -n "$bundle" ]]; then
  env_file=${BOS_ENV_FILE:-}
else
  # Always .env: backup.sh, called below, reads the same file, so backup, restore and checks see one project.
  env_file=.env
fi

# The main project (the original stack). Used only to read it, to take the backup, and to run restore-drill and
# migrate with --no-deps.
compose() {
  if [[ -n "$bundle" ]]; then
    bash "$bundle/scripts/bos-dc.sh" --profile core --profile tools --profile app "$@"
  else
    docker compose --env-file "$env_file" \
      -f infra/compose/compose.yaml -f infra/compose/compose.dev.yaml \
      --profile core --profile tools --profile app "$@"
  fi
}

# The drill's own project. The ${DRILL_*} values and the two secrets reach docker compose through its environment
# only; placeholders let a cleanup interpolate the file before a run set them.
DRILL_APP_URL_VALUE="" DRILL_SYSTEM_URL_VALUE="" DRILL_VALKEY_PW="" DOCS_LINK_SECRET_VALUE="" FIELD_ENC_KEYS_VALUE=""
drill_compose() {
  DRILL_APP_URL="${DRILL_APP_URL_VALUE:-unset}" DRILL_SYSTEM_URL="${DRILL_SYSTEM_URL_VALUE:-unset}" \
    DRILL_VALKEY_PW="${DRILL_VALKEY_PW:-unset}" DOCS_LINK_SECRET="${DOCS_LINK_SECRET_VALUE:-unset}" \
    FIELD_ENC_KEYS="${FIELD_ENC_KEYS_VALUE:-unset}" \
    docker compose -p bos-upgrade-drill -f "$script_dir/upgrade-drill.compose.yaml" "$@"
}

# Empties the drill volume (as restore-drill.sh does). Only pgdata-drill is touched.
# Empties the volume only when a successful listing shows no container mounting it.
wipe_drill_volume() {
  local volume holders
  volume=$(compose config --format json | node_json -e 'const c = JSON.parse(require("fs").readFileSync(0, "utf8")); const v = c.volumes && c.volumes["pgdata-drill"]; if (!v || typeof v.name !== "string" || v.name === "") process.exit(1); console.log(v.name);') || return 1
  holders=$(docker ps -aq --filter "volume=$volume") || return 1
  if [[ -n "$holders" ]]; then
    log "a container still mounts the pgdata-drill volume; it is left as it is"
    return 1
  fi
  compose run --rm -T restore-drill -c 'find /var/lib/postgresql/data -mindepth 1 -delete' >&2
}

# SQL on stdin, against one database of the throwaway server only.
psql_drill() {
  local db=$1
  shift
  docker exec -i -u postgres bos-upgrade-drill-pg psql -h /tmp -U postgres -v ON_ERROR_STOP=1 -qAt -d "$db" "$@"
}

new_uuid() {
  local id
  id="$(cat /proc/sys/kernel/random/uuid 2>/dev/null || uuidgen)"
  id="${id,,}"
  [[ "$id" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || { log "could not make a uuid"; exit 1; }
  printf '%s' "$id"
}

# Connection strings of the throwaway server. No helper ever produces another host.
# Percent-encodes a password, so no character of it can move the host part of a URL.
url_encode() {
  local LC_ALL=C
  local text=$1 out="" char i
  for ((i = 0; i < ${#text}; i++)); do
    char=${text:i:1}
    case "$char" in
      [A-Za-z0-9._~-]) out+=$char ;;
      *) out+=$(printf '%%%02X' "'$char") ;;
    esac
  done
  printf '%s' "$out"
}
owner_url() { printf 'postgresql://bos_owner:%s@bos-upgrade-drill-pg:5432/%s' "$(url_encode "$BOS_DB_OWNER_PASSWORD")" "$1"; }
app_url() { printf 'postgresql://bos_app:%s@bos-upgrade-drill-pg:5432/%s' "$(url_encode "$BOS_DB_APP_PASSWORD")" "$1"; }
system_url() { printf 'postgresql://bos_system:%s@bos-upgrade-drill-pg:5432/%s' "$(url_encode "$DRILL_SYSTEM_PW")" "$1"; }

# Refuses a database URL whose host, port or database is not the throwaway server's. The credentials are encoded,
# so the authority is everything up to the first / after the scheme and the host follows its only @.
assert_drill_host() {
  local rest=${1#postgresql://}
  local authority=${rest%%/*}
  local database=${rest#*/}
  local host_port=${authority#*@}
  [[ "$authority" == *@* && "$authority" != *@*@* && "$host_port" == bos-upgrade-drill-pg:5432 && "$database" =~ ^[a-z_]+$ ]] || {
    log "refusing to run: a database URL does not point at the throwaway server bos-upgrade-drill-pg"
    exit 1
  }
}

# run_node <db> <migrations folder or ""> [command...]: one migrate container on the backend network, without its
# dependencies, with both URLs set for <db> on the throwaway server and passed through the environment. A folder is
# mounted over the image's migrations. No command: the service's own (the migrate entry point).
run_node() {
  local db=$1 folder=$2
  shift 2
  local mounts=() migrate_url system_url_value
  [[ -z "$folder" ]] || mounts=(-v "$folder:/app/node_modules/@bos/db/migrations:ro")
  migrate_url=$(owner_url "$db")
  system_url_value=$(system_url "$db")
  assert_drill_host "$migrate_url"
  assert_drill_host "$system_url_value"
  DATABASE_MIGRATE_URL=$migrate_url DATABASE_SYSTEM_URL=$system_url_value \
    compose run --rm --no-deps -T -e DATABASE_MIGRATE_URL -e DATABASE_SYSTEM_URL "${mounts[@]}" migrate "$@"
}

# Node for a small JSON check: the host's in a checkout, the image's in a bundle (no Node on a production host).
node_json() {
  if [[ -z "$bundle" ]] && command -v node >/dev/null; then
    node "$@"
  else
    docker run --rm -i --network none bos/api:dev node "$@"
  fi
}

# Replaces every postgresql:// URL in a text, for printing.
mask_urls() { sed -E 's#postgresql://[^[:space:]"]*#postgresql://***#g'; }

# One value of the env file, read by key (never sourced: the file also holds URLs of the live stack).
env_value() {
  local value
  value=$(grep "^$1=" "$env_file" | head -n1 | cut -d= -f2- || true)
  value=${value#[\"\']}
  value=${value%[\"\']}
  printf '%s' "$value"
}

# cleanup: removes only what this run created, in order: the throwaway server (verified gone), the drill project (only
# after its config passed the isolation check, so a rejected config never becomes a cleanup target), then the
# drill volume (only once no server can hold it). Returns 1 when anything stayed behind.
cleanup() {
  local ok=0
  if [[ -n "$PG_CREATED" ]]; then
    # Only the container carrying this run's label; absence is proven by a listing that itself succeeded.
    local owned remaining
    owned=$(docker ps -aq --filter "label=bos.upgrade-drill.run=$RUN_ID" 2>/dev/null) || owned=""
    [[ -z "$owned" ]] || docker rm -f $owned >/dev/null 2>&1 || true
    if ! remaining=$(docker ps -aq --filter "label=bos.upgrade-drill.run=$RUN_ID") || [[ -n "$remaining" ]]; then
      log "could not prove the throwaway server bos-upgrade-drill-pg is gone; the drill volume is left as it is"
      return 1
    fi
    PG_CREATED=""
  fi
  if [[ -n "$PROJECT_CHECKED" ]]; then
    drill_compose down -v --remove-orphans >/dev/null 2>&1 || { log "could not remove the drill project bos-upgrade-drill"; ok=1; }
    PROJECT_CHECKED=""
  fi
  if [[ -n "$CLEAN_NEEDED" ]]; then
    wipe_drill_volume || { log "could not empty the pgdata-drill volume (the next run empties it again)"; ok=1; }
    CLEAN_NEEDED=""
  fi
  return $ok
}

on_exit() {
  local code=$?
  trap - EXIT
  cleanup || true
  [[ -z "$TMP" ]] || rm -rf "$TMP"
  if [[ $code -ne 0 ]]; then
    log "FAILED at step: $STEP"
    if [[ -n "$LIVE_BEFORE" ]]; then
      local live_now
      live_now=$(compose exec -T -u postgres postgres psql -qAt -d bos -c "select count(*) from drizzle.__drizzle_migrations" 2>/dev/null || echo unknown)
      log "live ledger rows: $LIVE_BEFORE before, $live_now now"
    fi
    print_result fail || true
    exit 1
  fi
  exit 0
}
trap on_exit EXIT
trap 'exit 130' INT TERM

# ---- 8a. preflight -----------------------------------------------------------------------------------------------
STEP=preflight
command -v docker >/dev/null || { log "docker is not installed"; exit 1; }
if [[ -n "$bundle" ]]; then
  [[ -n "$env_file" ]] || { log "BOS_ENV_FILE is not set. export BOS_ENV_FILE=<production env file> first."; exit 1; }
fi
[[ -f "$env_file" ]] || { log "$env_file not found in $(pwd)"; exit 1; }
compose ps --status running --services | grep -qx postgres || {
  log "the postgres service is not running. Start the core stack first."
  exit 1
}
# One drill per host: the container names and the pgdata-drill volume are shared by every run.
# The lock path is fixed (not TMPDIR), so every run on the host takes the same lock. Opened for append, never truncated.
if [[ -L /tmp/bos-upgrade-drill.lock || ( -e /tmp/bos-upgrade-drill.lock && ! -f /tmp/bos-upgrade-drill.lock ) ]]; then
  log "/tmp/bos-upgrade-drill.lock is a symlink or not a regular file; remove it first"
  exit 1
fi
exec 9>>/tmp/bos-upgrade-drill.lock
flock -n 9 || { log "another upgrade drill holds the lock /tmp/bos-upgrade-drill.lock"; exit 1; }
names=$(docker ps -a --format '{{.Names}}')
if grep -q '^bos-upgrade-drill-' <<<"$names"; then
  log "a bos-upgrade-drill-* container exists: another upgrade drill is running, or an old one was not cleaned up"
  exit 1
fi
leftover=$(docker ps -aq --filter label=com.docker.compose.project=bos-upgrade-drill)
volumes=$(docker volume ls -q --filter name=bos-upgrade-drill_)
if [[ -n "$leftover" || -n "$volumes" ]]; then
  log "the drill project bos-upgrade-drill has leftover containers or volumes; remove them first"
  exit 1
fi
docker image inspect bos/api:dev >/dev/null 2>&1 || { log "the image bos/api:dev is not present; build it first"; exit 1; }
mkdir -p "$OUT"
RESULT_FILE="$OUT/$RESULT_NAME"
TMP=$(mktemp -d)
# The migrate container (user node) reads the folders written here; the drill config file is written private.
chmod 711 "$TMP"

BOS_DB_OWNER_PASSWORD=$(env_value BOS_DB_OWNER_PASSWORD)
BOS_DB_APP_PASSWORD=$(env_value BOS_DB_APP_PASSWORD)
DOCS_LINK_SECRET_VALUE=$(env_value DOCS_LINK_SECRET)
FIELD_ENC_KEYS_VALUE=$(env_value FIELD_ENC_KEYS)
for key in BOS_DB_OWNER_PASSWORD BOS_DB_APP_PASSWORD DOCS_LINK_SECRET_VALUE FIELD_ENC_KEYS_VALUE; do
  [[ -n "${!key}" ]] || { log "${key%_VALUE} is not set in the env file"; exit 1; }
done
DRILL_SYSTEM_PW=$(new_uuid)
RUN_ID=$(new_uuid)
DRILL_VALKEY_PW=$(new_uuid)
DRILL_VALKEY_PW=${DRILL_VALKEY_PW//-/}

LIVE_BEFORE=$(compose exec -T -u postgres postgres psql -qAt -d bos -c "select count(*) from drizzle.__drizzle_migrations")
log "live ledger rows before: $LIVE_BEFORE"

# ---- 8b. restore and start the throwaway server --------------------------------------------------------------------
restore_copy() {
  STEP=backup
  log "taking an incremental backup"
  bash "$script_dir/backup.sh" incr >&2
  STEP=wal-archive
  log "switching WAL and waiting for the archive"
  compose exec -T -u postgres postgres pgbackrest --stanza=bos check >&2

  STEP=restore
  log "emptying the drill volume"
  wipe_drill_volume
  # Only now does this run own the volume's contents; a refused wipe above leaves nothing for the EXIT trap to delete.
  CLEAN_NEEDED=1
  # One detached container restores and then runs the copy until the EXIT trap removes it. archive_mode=off: the copy
  # must never push WAL into the live repository. It listens on its networks (the backend network of the original
  # stack, for run_node, and later the drill network) under the name bos-upgrade-drill-pg.
  local inner
  inner="$(cat <<'INNER_EOF'
set -euo pipefail
PGDATA=/var/lib/postgresql/data
echo "[upgrade-drill:restore] pgbackrest restore (delta, stop at the end of the backup, then promote)" >&2
pgbackrest --stanza=bos --delta --type=immediate --target-action=promote restore
echo "[upgrade-drill:restore] starting postgres on the restored files" >&2
pg_ctl -D "$PGDATA" -w -t 300 -l /tmp/drill-postgres.log \
  -o "-c listen_addresses='*' -c unix_socket_directories=/tmp -c archive_mode=off" start
exec sleep infinity
INNER_EOF
)"
  log "restoring into the throwaway server bos-upgrade-drill-pg"
  PG_CREATED=1
  compose run -d --name bos-upgrade-drill-pg --label "bos.upgrade-drill.run=$RUN_ID" restore-drill -c "$inner" >/dev/null
  local ready=""
  for _ in $(seq 1 150); do
    if [[ "$(docker inspect -f '{{.State.Running}}' bos-upgrade-drill-pg 2>/dev/null)" != true ]]; then break; fi
    if [[ "$(psql_drill postgres <<<"select pg_is_in_recovery()" 2>/dev/null)" == f ]]; then
      ready=1
      break
    fi
    sleep 2
  done
  if [[ -z "$ready" ]]; then
    log "the restored server did not come up within 300 s"
    docker logs --tail 40 bos-upgrade-drill-pg >&2 || true
    exit 1
  fi

  STEP=baseline
  COPY_ROWS_BEFORE=$(psql_drill bos <<<"select count(*) from drizzle.__drizzle_migrations")
  local orgs
  orgs=$(psql_drill bos <<<"select count(*) from app.organizations")
  [[ "$COPY_ROWS_BEFORE" -gt 0 ]] || { log "the copy has no migration ledger rows"; exit 1; }
  [[ "$orgs" -gt 0 ]] || { log "app.organizations is empty in the copy. Seed first."; exit 1; }
  log "copy: $COPY_ROWS_BEFORE ledger rows, $orgs entities"
  psql_drill postgres <<<'CREATE DATABASE bos_baseline TEMPLATE bos OWNER bos_owner'

  # The grant manifest of this build, read from the image (no third copy of the list).
  local tables
  tables=$(run_node bos "" node -e "import('/app/node_modules/@bos/db/dist/system-role.js').then((m) => console.log(m.SYSTEM_ROLE_SELECT_TABLES.join('\n')))")
  mapfile -t GRANT_TABLES < <(printf '%s\n' "$tables" | sed '/^$/d')
  [[ "$MADE_UP" != grant ]] || GRANT_TABLES+=(app.drill_made_up_lookup)
  [[ ${#GRANT_TABLES[@]} -gt 0 ]] || { log "the image printed no grant manifest"; exit 1; }
  FIRST_GRANT_TABLE=${GRANT_TABLES[0]}
  log "grant manifest: ${GRANT_TABLES[*]}"
  # Tables bos_system reads only some columns of (R-09), one line "<schema.table> <col>,<col>".
  local columns
  columns=$(run_node bos "" node -e "import('/app/node_modules/@bos/db/dist/system-role.js').then((m) => console.log(Object.entries(m.SYSTEM_ROLE_SELECT_COLUMNS).map(([t, c]) => t + ' ' + c.join(',')).join('\n')))")
  mapfile -t GRANT_COLUMNS < <(printf '%s\n' "$columns" | sed '/^$/d')
  log "column grant manifest: ${GRANT_COLUMNS[*]}"
}

# clone <name>: a database made from bos_baseline, which nothing else connects to.
clone() {
  psql_drill postgres <<<"CREATE DATABASE $1 TEMPLATE bos_baseline OWNER bos_owner"
  psql_drill postgres <<<"GRANT CONNECT ON DATABASE $1 TO bos_app"
}

system_role_exists() { [[ -n "$(psql_drill postgres <<<"select 1 from pg_roles where rolname = 'bos_system'")" ]]; }

# ---- 8j. scratch grants (the to_regclass guard of production, on one scratch database) -------------------------------
ensure_system_role() {
  local verb=CREATE
  system_role_exists && verb=ALTER
  DRILL_PW=$DRILL_SYSTEM_PW docker exec -i -e DRILL_PW -u postgres bos-upgrade-drill-pg \
    psql -h /tmp -U postgres -v ON_ERROR_STOP=1 -qAt -d postgres <<SQL
\getenv pw DRILL_PW
$verb ROLE bos_system LOGIN BYPASSRLS PASSWORD :'pw';
SQL
}

grant_system_role() {
  local db=$1 table sql line cols
  for table in "${GRANT_TABLES[@]}"; do
    [[ "$table" =~ ^[a-z_]+\.[a-z0-9_]+$ ]] || { STEP=role-grants; log "bad grant manifest name: $table"; exit 1; }
  done
  for line in "${GRANT_COLUMNS[@]}"; do
    [[ "$line" =~ ^[a-z_]+\.[a-z0-9_]+\ [a-z0-9_]+(,[a-z0-9_]+)*$ ]] || { STEP=role-grants; log "bad column grant manifest line: $line"; exit 1; }
  done
  sql="BEGIN;"$'\n'"GRANT CONNECT ON DATABASE $db TO bos_system;"$'\n'"GRANT USAGE ON SCHEMA app TO bos_system;"$'\n'
  for table in "${GRANT_TABLES[@]}"; do
    sql+=$(printf "DO \$\$ BEGIN IF to_regclass('%s') IS NOT NULL THEN EXECUTE format('GRANT SELECT ON %%s TO bos_system', '%s'); END IF; END \$\$;" "$table" "$table")$'\n'
  done
  for line in "${GRANT_COLUMNS[@]}"; do
    table=${line%% *}
    cols=${line#* }
    cols=${cols//,/, }
    # Both values passed the manifest pattern above, so they hold no quote. A backup provisioned before X-T06 holds a
    # table-wide SELECT here; revoking it first leaves only the listed columns, whichever mode runs.
    sql+="DO \$\$ BEGIN IF to_regclass('$table') IS NOT NULL THEN EXECUTE format('REVOKE SELECT ON %s FROM bos_system', '$table'); EXECUTE format('GRANT SELECT (%s) ON %s TO bos_system', '$cols', '$table'); END IF; END \$\$;"$'\n'
  done
  sql+="COMMIT;"
  psql_drill "$db" <<<"$sql"
}

absent_before() {
  local db=$1 table
  ABSENT_BEFORE=()
  local absent
  for table in "${GRANT_TABLES[@]}"; do
    absent=$(psql_drill "$db" -v t="$table" <<<"select to_regclass(:'t') is null")
    if [[ "$absent" == t ]]; then
      ABSENT_BEFORE+=("$table")
      log "absent before migration: $table"
    fi
  done
}

check_grant_manifest() {
  local db=$1 table state json=""
  for table in "${GRANT_TABLES[@]}"; do
    state=$(psql_drill "$db" -v t="$table" <<<"select (to_regclass(:'t') is not null) || ':' || (case when to_regclass(:'t') is null then false else has_table_privilege('bos_system', :'t', 'SELECT') end)")
    [[ "$state" == true:true ]] || { log "after migration: $table is absent or bos_system lacks SELECT on it ($state)"; exit 1; }
  done
  local line column
  for line in "${GRANT_COLUMNS[@]}"; do
    table=${line%% *}
    state=$(psql_drill "$db" -v t="$table" <<<"select to_regclass(:'t') is not null and has_table_privilege('bos_system', :'t', 'SELECT')")
    [[ "$state" != t ]] || { STEP=role-grants-final; log "after migration: bos_system holds a table-wide SELECT on $table, not only its columns"; exit 1; }
    for column in $(tr ',' ' ' <<<"${line#* }"); do
      state=$(psql_drill "$db" -v t="$table" -v c="$column" <<<"select (to_regclass(:'t') is not null) || ':' || (case when to_regclass(:'t') is null then false else has_column_privilege('bos_system', :'t', :'c', 'SELECT') end)")
      [[ "$state" == true:true ]] || { STEP=role-grants-final; log "after migration: $table.$column is absent or bos_system lacks SELECT on it ($state)"; exit 1; }
    done
  done
  for table in "${ABSENT_BEFORE[@]}"; do
    log "grant added after migration: $table"
    json+="${json:+,}\"$table\""
  done
  GRANTS_ADDED="[$json]"
  C_GRANTS=true
}

# ---- 8c. role probe ----------------------------------------------------------------------------------------------
# probe_case <state> <db> <refuse|accept>: runs the real migrate entry on <db>. A refusal must exit 1, print the
# probe's own message with the expected failed check, and leave the ledger and the policies as they were.
probe_case() {
  local state=$1 db=$2 expect=$3 code=0 output before after policies_before policies_after check
  STEP="role-probe-$state"
  before=$(psql_drill "$db" <<<"select count(*) || ':' || coalesce(max(id), 0) from drizzle.__drizzle_migrations")
  policies_before=$(psql_drill "$db" <<<"select count(*) from pg_policies")
  output=$(run_node "$db" "$PROBE_FOLDER" 2>&1) || code=$?
  printf '%s\n' "$output" | mask_urls >&2
  after=$(psql_drill "$db" <<<"select count(*) || ':' || coalesce(max(id), 0) from drizzle.__drizzle_migrations")
  policies_after=$(psql_drill "$db" <<<"select count(*) from pg_policies")
  if [[ "$expect" == refuse ]]; then
    case "$state" in absent) check=connect ;; nobypass) check=bypass_rls ;; nogrant) check=select_grants ;; esac
    [[ $code -eq 1 ]] || { log "$state: the upgrade exited $code, not 1"; exit 1; }
    probe_reports "$check" <<<"$output" || { log "$state: no 'system role probe failed' line with check $check"; exit 1; }
    [[ "$state" != absent || "$output" == *bos_system* ]] || { log "absent: the output does not name bos_system"; exit 1; }
    [[ "$before" == "$after" && "$policies_before" == "$policies_after" ]] || {
      log "$state: the database changed (ledger $before -> $after, policies $policies_before -> $policies_after)"
      exit 1
    }
    log "refused, database unchanged ($state)"
  else
    [[ $code -eq 0 ]] || { log "$state: the upgrade exited $code, not 0"; exit 1; }
    [[ "$output" == *"migrations applied"* ]] || { log "$state: no 'migrations applied' line"; exit 1; }
    [[ "${after%%:*}" -gt "${before%%:*}" ]] || { log "$state: no ledger row was added"; exit 1; }
    log "accepted, migrations applied ($state)"
  fi
}

# probe_reports <check>: stdin holds a JSON line with msg "system role probe failed" whose failures name <check>.
probe_reports() {
  node_json -e '
    const want = process.argv[1];
    const lines = require("fs").readFileSync(0, "utf8").split("\n");
    const ok = lines.some((line) => {
      try {
        const o = JSON.parse(line.slice(line.indexOf("{")));
        return o.msg === "system role probe failed" && (o.failures ?? []).some((f) => f.check === want);
      } catch { return false; }
    });
    process.exit(ok ? 0 : 1);' "$1"
}

role_probe() {
  PROBE_FOLDER=""
  STEP=role-probe-input
  if [[ "$MADE_UP" == policy ]]; then
    psql_drill bos_baseline <<<'SET ROLE bos_owner; CREATE TABLE "app"."drill_made_up_policy_target" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(), "tenant_id" uuid NOT NULL);'
    node tools/upgrade-drill-folders.mjs --out "$TMP" --made-up policy >&2
    PROBE_FOLDER="$TMP/policy"
  fi
  local pending
  pending=$(run_node bos_baseline "$PROBE_FOLDER" node -e "import('/app/node_modules/@bos/db/dist/system-role.js').then((m) => m.pendingTenantPolicyMigrations(process.env.DATABASE_MIGRATE_URL)).then((p) => console.log(p.length))")
  pending=$(printf '%s\n' "$pending" | tail -n1)
  if [[ "$pending" == 0 ]]; then
    if [[ "$MODE" == role-probe ]]; then
      log "no tenant-policy migration is pending and no --made-up policy: nothing to probe"
      exit 1
    fi
    C_PROBE=null
    log "no tenant-policy migration is pending: role probe not applicable"
    return 0
  fi
  [[ "$pending" =~ ^[0-9]+$ ]] || { log "could not count the pending tenant-policy migrations"; exit 1; }
  log "pending tenant-policy migrations: $pending"

  # absent
  STEP=role-probe-absent
  if system_role_exists; then
    psql_drill bos <<<'DROP OWNED BY bos_system'
    psql_drill bos_baseline <<<'DROP OWNED BY bos_system'
    psql_drill postgres <<<'DROP ROLE bos_system'
  fi
  clone bos_probe_absent
  probe_case absent bos_probe_absent refuse
  psql_drill postgres <<<'DROP DATABASE bos_probe_absent'

  # the role made right, the stand-in for provision-system-role.sh on the throwaway server
  ensure_system_role
  grant_system_role bos_baseline
  grant_system_role bos

  # present but misconfigured: no BYPASSRLS
  psql_drill postgres <<<'ALTER ROLE bos_system NOBYPASSRLS'
  clone bos_probe_nobypass
  psql_drill postgres <<<'GRANT CONNECT ON DATABASE bos_probe_nobypass TO bos_system'
  probe_case nobypass bos_probe_nobypass refuse
  psql_drill postgres <<<'DROP DATABASE bos_probe_nobypass'

  # present but misconfigured: a lookup grant missing
  psql_drill postgres <<<'ALTER ROLE bos_system BYPASSRLS'
  clone bos_probe_nogrant
  psql_drill postgres <<<'GRANT CONNECT ON DATABASE bos_probe_nogrant TO bos_system'
  psql_drill bos_probe_nogrant <<<"REVOKE SELECT ON $FIRST_GRANT_TABLE FROM bos_system"
  probe_case nogrant bos_probe_nogrant refuse
  psql_drill postgres <<<'DROP DATABASE bos_probe_nogrant'

  # correct
  clone bos_probe_correct
  psql_drill postgres <<<'GRANT CONNECT ON DATABASE bos_probe_correct TO bos_system'
  probe_case correct bos_probe_correct accept
  psql_drill postgres <<<'DROP DATABASE bos_probe_correct'
  C_PROBE=true
  [[ "$MODE" != full ]] || psql_drill postgres <<<'GRANT CONNECT ON DATABASE bos TO bos_system'
}


# ---- 8d. both orders ---------------------------------------------------------------------------------------------
fingerprint() {
  psql_drill "$1" <<'SQL'
\echo ## columns
SELECT table_schema, table_name, column_name, data_type, udt_name, is_nullable, column_default, character_maximum_length, numeric_precision, numeric_scale, is_generated, generation_expression
  FROM information_schema.columns WHERE table_schema IN ('app', 'audit', 'ops')
 ORDER BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12;
\echo ## constraints
SELECT n.nspname, c.relname, k.conname, k.contype, pg_get_constraintdef(k.oid)
  FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname IN ('app', 'audit', 'ops')
 ORDER BY 1, 2, 3, 4, 5;
\echo ## indexes
SELECT schemaname, tablename, indexname, indexdef FROM pg_indexes WHERE schemaname IN ('app', 'audit', 'ops')
 ORDER BY 1, 2, 3, 4;
\echo ## functions
SELECT n.nspname, p.proname, pg_get_function_identity_arguments(p.oid), md5(pg_get_functiondef(p.oid)), p.prosecdef
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname IN ('app', 'audit', 'ops') AND p.prokind IN ('f', 'p')
 ORDER BY 1, 2, 3, 4, 5;
\echo ## triggers
SELECT n.nspname, c.relname, t.tgname, pg_get_triggerdef(t.oid)
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE NOT t.tgisinternal AND n.nspname IN ('app', 'audit', 'ops')
 ORDER BY 1, 2, 3, 4;
\echo ## views
SELECT schemaname, viewname, md5(definition) FROM pg_views WHERE schemaname IN ('app', 'audit', 'ops')
 ORDER BY 1, 2, 3;
\echo ## table-grants
SELECT n.nspname, c.relname, CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,
       a.privilege_type, a.is_grantable
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault((CASE WHEN c.relkind = 'S' THEN 's' ELSE 'r' END)::"char", c.relowner))) a
 WHERE n.nspname IN ('app', 'audit', 'ops') AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
 ORDER BY 1, 2, 3, 4, 5;
\echo ## routine-grants
SELECT n.nspname, p.proname, pg_get_function_identity_arguments(p.oid),
       CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, a.privilege_type, a.is_grantable
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f'::"char", p.proowner))) a
 WHERE n.nspname IN ('app', 'audit', 'ops')
 ORDER BY 1, 2, 3, 4, 5, 6;
\echo ## row-security
SELECT n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('app', 'audit', 'ops')
 ORDER BY 1, 2, 3, 4;
\echo ## policies
SELECT schemaname, tablename, policyname, permissive, roles::text, cmd, qual, with_check FROM pg_policies
 WHERE schemaname IN ('app', 'audit', 'ops')
 ORDER BY 1, 2, 3, 4, 5, 6, 7, 8;
\echo ## row-counts
SELECT format('SELECT %L, %L, count(*) FROM %I.%I', table_schema, table_name, table_schema, table_name)
  FROM information_schema.tables
 WHERE table_schema IN ('app', 'ops') AND table_type = 'BASE TABLE'
 ORDER BY table_schema, table_name \gexec
\echo ## row-content
SELECT CASE WHEN cols.list IS NULL
         THEN format('SELECT %L, %L, %L', t.table_schema, t.table_name, 'no-comparable-column')
         ELSE format(
           'SELECT %L, %L, coalesce(md5(string_agg(r.h, %L ORDER BY r.h)), %L) FROM (SELECT md5(concat_ws(%L, %s)) AS h FROM %I.%I) r',
           t.table_schema, t.table_name, '', 'empty', '|', cols.list, t.table_schema, t.table_name)
       END
  FROM information_schema.tables t
  LEFT JOIN LATERAL (
    SELECT string_agg(format('coalesce(%I::text, %L)', c.column_name, '\N'), ', ' ORDER BY c.column_name) AS list
      FROM information_schema.columns c
     WHERE c.table_schema = t.table_schema AND c.table_name = t.table_name
       AND c.data_type NOT IN ('uuid', 'timestamp with time zone', 'timestamp without time zone')
  ) cols ON true
 WHERE t.table_schema = 'app' AND t.table_type = 'BASE TABLE'
 ORDER BY t.table_schema, t.table_name \gexec
SQL
}

both_orders() {
  STEP=both-orders-input
  if [[ -n "$MADE_UP" ]]; then
    node tools/upgrade-drill-folders.mjs --out "$TMP" --made-up "$MADE_UP" >&2
  elif [[ -n "$bundle" ]] || ! compgen -G 'packages/db/migrations/02[4-9][0-9]_*.sql' >/dev/null; then
    if [[ "$MODE" == both-orders ]]; then
      log "no migration numbered 0240 to 0299 and no --made-up: nothing to compare"
      exit 1
    fi
    C_BOTH=null
    log "no hotfix migration: both-orders check not applicable"
    return 0
  else
    node tools/upgrade-drill-folders.mjs --out "$TMP" >&2
  fi
  clone bos_order_a
  clone bos_order_b
  ensure_system_role
  grant_system_role bos_order_a
  grant_system_role bos_order_b

  STEP=both-orders-apply
  log "order A (the order production sees): hotfix-first, then full"
  run_node bos_order_a "$TMP/hotfix-first" 2>&1 | mask_urls >&2
  run_node bos_order_a "$TMP/full" 2>&1 | mask_urls >&2
  log "order B (the order a long-lived P7 database sees): p7-first, then full"
  run_node bos_order_b "$TMP/p7-first" 2>&1 | mask_urls >&2
  run_node bos_order_b "$TMP/full" 2>&1 | mask_urls >&2

  STEP=both-orders-compare
  fingerprint bos_order_a >"$TMP/order-a.txt"
  fingerprint bos_order_b >"$TMP/order-b.txt"
  psql_drill postgres <<<'DROP DATABASE bos_order_a'
  psql_drill postgres <<<'DROP DATABASE bos_order_b'
  if diff -u "$TMP/order-a.txt" "$TMP/order-b.txt" >"$TMP/both-orders.diff"; then
    C_BOTH=true
    log "both orders give the same database"
  else
    cp "$TMP/both-orders.diff" "$OUT/upgrade-drill-wave${WAVE}-both-orders.diff"
    log "the two orders differ (first 200 lines; full diff in $OUT/upgrade-drill-wave${WAVE}-both-orders.diff):"
    head -n 200 "$TMP/both-orders.diff" >&2
    exit 1
  fi
}

# ---- 8e. the real upgrade of the copy, the three checks --------------------------------------------------------------
queue_canary() {
  STEP=sink-canary
  CANARY=$(new_uuid)
  psql_drill bos -v canary="$CANARY" -v key="upgrade-drill:$CANARY" -v to="drill-canary-$CANARY@sink.invalid" >/dev/null <<'SQL'
BEGIN;
SELECT tenant_id AS tenant, id AS entity FROM app.organizations WHERE is_default ORDER BY tenant_id LIMIT 1 \gset
SELECT set_config('bos.actor_kind', 'system', true), set_config('bos.actor_id', 'system:upgrade-drill', true),
       set_config('bos.correlation_id', 'upgrade-drill:' || :'canary', true), set_config('bos.ip', '', true),
       set_config('bos.user_agent', '', true), set_config('bos.tenant_id', :'tenant', true),
       set_config('bos.organization_id', :'entity', true);
INSERT INTO app.outbox (tenant_id, organization_id, kind, template, to_email, subject, body_text, dedupe_key)
VALUES (:'tenant', :'entity', 'email', 'upgrade_drill_canary', :'to', 'Upgrade drill canary',
        'This message must never be delivered.', :'key');
COMMIT;
SQL
  log "queued the canary upgrade-drill:$CANARY in the copy's outbox"
}

upgrade_copy() {
  queue_canary

  STEP=role-grants
  ensure_system_role
  grant_system_role bos
  absent_before bos

  STEP=migrate
  local start=$SECONDS rows
  run_node bos "" 2>&1 | mask_urls >&2
  MIGRATE_SECONDS=$((SECONDS - start))
  rows=$(psql_drill bos <<<"select count(*) from drizzle.__drizzle_migrations")
  log "migrated the copy in ${MIGRATE_SECONDS}s, $((rows - COPY_ROWS_BEFORE)) ledger rows added"
  [[ $((rows - COPY_ROWS_BEFORE)) -gt 0 ]] || log "the copy was already at this version"

  STEP=role-grants-final
  grant_system_role bos
  check_grant_manifest bos

  [[ "$MODE" == full ]] || return 0
  # All three run even when one fails; the first failed one is the failed step.
  local failed=""
  STEP=check-tenancy
  if run_checker tenancy; then C_TENANCY=true; else failed=${failed:-$STEP}; fi
  STEP=check-audit
  if run_checker audit; then C_AUDIT=true; else failed=${failed:-$STEP}; fi
  STEP=check-rls
  if run_checker rls; then C_RLS=true; else failed=${failed:-$STEP}; fi
  [[ -z "$failed" ]] || { STEP=$failed; exit 1; }
}

run_checker() {
  if run_node bos "" node "node_modules/@bos/db/dist/check-$1.js" 2>&1 | mask_urls >&2; then
    log "check-$1 passed"
  else
    log "check-$1 FAILED"
    return 1
  fi
}

# ---- 8k. drill API isolation -----------------------------------------------------------------------------------------
PENDING_LOGO_SQL="SELECT latest.tenant_id || ' ' || latest.organization_id FROM (
  SELECT DISTINCT ON (tenant_id, organization_id) tenant_id, organization_id, value FROM app.settings
   WHERE key = 'entity.profile' ORDER BY tenant_id, organization_id, version DESC) latest
 WHERE jsonb_typeof(latest.value) = 'object'
   AND jsonb_typeof(latest.value -> 'legacyLogoDataUrl') = 'string'
   AND coalesce(jsonb_typeof(latest.value -> 'logoDocumentId'), 'null') = 'null'
 ORDER BY latest.tenant_id, latest.organization_id"
LOGO_PNG='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

plant_logo() {
  STEP=scratch-writes
  local first
  first=$(psql_drill bos <<<"$PENDING_LOGO_SQL" | sed -n 1p)
  if [[ -n "$first" ]]; then
    log "the copy has a restored pending logo"
  else
    first=$(psql_drill bos <<<"select tenant_id || ' ' || id from app.organizations where is_default order by tenant_id limit 1")
    read -r LOGO_TENANT LOGO_ENTITY <<<"$first"
    local planted
    planted=$(psql_drill bos -v tenant="$LOGO_TENANT" -v entity="$LOGO_ENTITY" -v logo="$LOGO_PNG" <<'SQL'
BEGIN;
SELECT set_config('bos.actor_kind', 'system', true), set_config('bos.actor_id', 'system:upgrade-drill', true),
       set_config('bos.correlation_id', 'upgrade-drill:logo', true), set_config('bos.ip', '', true),
       set_config('bos.user_agent', '', true), set_config('bos.tenant_id', :'tenant', true),
       set_config('bos.organization_id', :'entity', true) \g /dev/null
INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
SELECT :'tenant'::uuid, :'entity'::uuid, 'entity.profile', 1,
       '{"displayName":null,"logoDocumentId":null,"logoOnDarkDocumentId":null,"logoOnLightDocumentId":null,"signatureDocumentId":null,"phones":[],"email":null,"website":null,"panVatNo":null,"signatoryName":null,"signatoryTitle":null}'::jsonb
 WHERE NOT EXISTS (
   SELECT 1 FROM app.settings
    WHERE tenant_id = :'tenant'::uuid AND organization_id = :'entity'::uuid AND key = 'entity.profile');
WITH added AS (
  INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
  SELECT tenant_id, organization_id, key, version + 1, value || jsonb_build_object('legacyLogoDataUrl', :'logo', 'logoDocumentId', null)
    FROM app.settings
   WHERE tenant_id = :'tenant' AND organization_id = :'entity' AND key = 'entity.profile'
   ORDER BY version DESC LIMIT 1
  RETURNING 1)
SELECT count(*) FROM added;
COMMIT;
SQL
)
    [[ "$planted" == 1 ]] || { log "could not plant a pending logo on the default entity"; exit 1; }
    log "planted a pending logo on the default entity"
  fi
  read -r LOGO_TENANT LOGO_ENTITY <<<"$first"
  psql_drill bos <<<"$PENDING_LOGO_SQL" | grep -qx "$LOGO_TENANT $LOGO_ENTITY" || {
    log "the pending logo query does not return the entity"
    exit 1
  }
}

ISOLATION_JS='
const c = JSON.parse(require("fs").readFileSync(process.argv[1] ?? 0, "utf8"));
const bad = [];
const drillHost = (h) => h.startsWith("bos-upgrade-drill-") || h.endsWith(".invalid");
for (const [key, value] of Object.entries(c.services?.api?.environment ?? {})) {
  if (!(key.endsWith("_URL") || key.endsWith("_HOST") || key === "OIDC_ISSUER")) continue;
  let host;
  try { host = key.endsWith("_HOST") ? String(value) : new URL(String(value)).hostname; } catch { host = ""; }
  if (!drillHost(host)) bad.push(`api ${key} names a host outside the drill`);
}
for (const [name, service] of Object.entries(c.services ?? {})) {
  for (const net of Object.keys(service.networks ?? {})) if (net !== "default") bad.push(`${name} joins network ${net}`);
  for (const key of ["network_mode", "dns", "extra_hosts", "links", "external_links", "volumes_from", "pid", "ipc"]) {
    if (service[key] !== undefined) bad.push(`${name} sets ${key}`);
  }
  if (service.ports?.length) bad.push(`${name} publishes ports`);
  for (const m of service.volumes ?? []) {
    if (m.type === "bind") { bad.push(`${name} has a bind mount`); continue; }
    if (m.type === "tmpfs") continue;
    const resolved = m.type === "volume" ? c.volumes?.[m.source]?.name ?? "" : "";
    if (!resolved.startsWith("bos-upgrade-drill_") && !m.read_only) bad.push(`${name} mounts ${m.source} writable`);
  }
}
if (c.networks?.default?.name !== "bos-upgrade-drill_default") bad.push("the default network is not bos-upgrade-drill_default");
for (const [k, n] of Object.entries(c.networks ?? {})) if (n.external) bad.push(`network ${k} is external`);
for (const [k, v] of Object.entries(c.volumes ?? {})) if (v.external) bad.push(`volume ${k} is external`);
for (const line of bad) console.error(`[upgrade-drill] isolation: ${line}`);
process.exit(bad.length ? 1 : 0);'

start_drill_api() {
  STEP=isolation
  DRILL_APP_URL_VALUE=$(app_url bos)
  DRILL_SYSTEM_URL_VALUE=$(system_url bos)
  (umask 077 && drill_compose config --format json >"$TMP/drill-config.json")
  if [[ -z "$bundle" ]] && command -v node >/dev/null; then
    node -e "$ISOLATION_JS" "$TMP/drill-config.json" || { log "the drill project reaches the original stack"; exit 1; }
  else
    docker run --rm -i --network none bos/api:dev node -e "$ISOLATION_JS" <"$TMP/drill-config.json" || {
      log "the drill project reaches the original stack"
      exit 1
    }
  fi
  log "drill project config checked: no endpoint, network or writable mount of the original stack"
  PROJECT_CHECKED=1
  drill_compose up -d --wait valkey sink >&2
  docker network connect bos-upgrade-drill_default bos-upgrade-drill-pg
  drill_compose up --no-start api >&2
  # The created, not yet started, container: its networks and mounts as Docker will really give them.
  local networks mounts
  networks=$(docker inspect -f '{{.HostConfig.NetworkMode}} {{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}' bos-upgrade-drill-api)
  mounts=$(docker inspect -f '{{range .Mounts}}{{.Type}}:{{.Name}}:{{.RW}} {{end}}' bos-upgrade-drill-api)
  [[ "$networks" == "bos-upgrade-drill_default bos-upgrade-drill_default " ]] || { log "the drill API joins networks: $networks"; exit 1; }
  [[ "$mounts" == "volume:bos-upgrade-drill_files:true " ]] || { log "the drill API has mounts: $mounts"; exit 1; }
  drill_compose start api >&2
  log "drill API started in project bos-upgrade-drill (network and mounts checked before start)"
}

# ---- 8f. smoke ---------------------------------------------------------------------------------------------------
# Readiness answers 503 by design (the test-only issuer never resolves, so jwks is down), and the API's error filter
# replaces the 503 body, so the per-dependency result is read from the API's own health log line instead: the newest
# "Health Check has failed! {...}" line printed after the poll must have db and valkey up and nothing but jwks down.
STATUS_JS="fetch('http://127.0.0.1:3001' + process.argv[1]).then((r) => console.log(r.status)).catch(() => console.log('none'))"
HEALTH_LOG_JS='
const marker = "Health Check has failed! ";
const lines = require("fs").readFileSync(0, "utf8").split("\n").filter((l) => l.includes(marker));
const last = lines.at(-1);
if (last === undefined) process.exit(1);
let msg = last;
try { msg = JSON.parse(last).msg ?? last; } catch {}
let result;
try { result = JSON.parse(msg.slice(msg.indexOf(marker) + marker.length)); } catch { process.exit(1); }
const ok = result?.db?.status === "up" && result?.valkey?.status === "up" && result?.jwks?.status === "down" &&
  Object.entries(result).every(([name, check]) => name === "jwks" || check?.status === "up");
process.exit(ok ? 0 : 1);'

smoke() {
  STEP=smoke
  local ready="" status since
  for _ in $(seq 1 60); do
    since=$(date -u +%Y-%m-%dT%H:%M:%S.%NZ)
    status=$(docker exec bos-upgrade-drill-api node -e "$STATUS_JS" /health/ready 2>/dev/null || echo none)
    if [[ "$status" == 200 ]]; then
      ready=1
      break
    fi
    if [[ "$status" == 503 ]] && docker logs --since "$since" bos-upgrade-drill-api 2>&1 | node_json -e "$HEALTH_LOG_JS"; then
      ready=1
      break
    fi
    sleep 2
  done
  status=$(docker exec bos-upgrade-drill-api node -e "$STATUS_JS" /v1/me 2>/dev/null || echo none)
  if [[ -z "$ready" || "$status" != 401 ]]; then
    log "smoke failed: ready=${ready:-no}, /v1/me without a token answered $status"
    docker logs --tail 40 bos-upgrade-drill-api 2>&1 | mask_urls >&2 || true
    exit 1
  fi
  C_SMOKE=true
  log "smoke passed: db and valkey up (jwks down by design), /v1/me without a token is 401"
}

scratch_writes() {
  STEP=scratch-writes
  local profile_sql="select coalesce(value ->> 'logoDocumentId', '') from app.settings where tenant_id = :'tenant' and organization_id = :'entity' and key = 'entity.profile' order by version desc limit 1"
  LOGO_DOC=""
  for _ in $(seq 1 30); do
    LOGO_DOC=$(psql_drill bos -v tenant="$LOGO_TENANT" -v entity="$LOGO_ENTITY" <<<"$profile_sql")
    [[ -z "$LOGO_DOC" ]] || break
    sleep 2
  done
  [[ "$LOGO_DOC" =~ ^[0-9a-f-]{36}$ ]] || { log "the pending logo was not moved into a document within 60 s"; exit 1; }
  local version storage_key file_found job live
  local row
  row=$(psql_drill bos -F ' ' -v doc="$LOGO_DOC" <<<"select id, storage_key from app.document_versions where document_id = :'doc' order by version desc limit 1")
  read -r version storage_key <<<"$row"
  [[ -n "${version:-}" && -n "${storage_key:-}" ]] || { log "the logo document has no version in the copy"; exit 1; }
  file_found=$(docker exec -e KEY="$storage_key" bos-upgrade-drill-api node -e "const fs = require('fs'); console.log(['quarantine', 'clean'].some((d) => fs.statSync('/var/lib/bos/files/' + d + '/' + process.env.KEY, { throwIfNoEntry: false })?.isFile()) ? 'yes' : 'no')")
  [[ "$file_found" == yes ]] || { log "the scratch files volume has no file for version $version"; exit 1; }
  job=$(docker exec bos-upgrade-drill-valkey valkey-cli exists "bull:docs.scan:$version")
  [[ "$job" == 1 ]] || { log "the drill queue has no docs.scan job for version $version"; exit 1; }
  live=$(compose exec -T -u postgres postgres psql -qAt -d bos -v doc="$LOGO_DOC" <<<"select count(*) from app.documents where id = :'doc'")
  [[ "$live" == 0 ]] || { log "the LIVE database has the drill's logo document"; exit 1; }
  C_ISOLATION=true
  log "scratch writes proven: document, file and scan job are in the drill project (version $version)"
}

# ---- 8g. sink ----------------------------------------------------------------------------------------------------
sink_check() {
  STEP=sink
  local key="upgrade-drill:$CANARY" state live messages
  docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' bos-upgrade-drill-api | grep -qx 'SMTP_URL=smtp://bos-upgrade-drill-sink:1025' || {
    log "the drill API does not send mail to the sink"
    exit 1
  }
  log "the copy's API sends mail to bos-upgrade-drill-sink"
  state=$(psql_drill bos -v key="$key" <<<"select status || ':' || attempts || ':' || (claimed_at is null) || ':' || (sent_at is null) from app.outbox where dedupe_key = :'key'")
  [[ "$state" == pending:0:true:true ]] || { log "the canary was touched: $state"; exit 1; }
  log "the canary is still pending, never claimed"
  live=$(compose exec -T -u postgres postgres psql -qAt -d bos -v key="$key" <<<"select count(*) from app.outbox where dedupe_key = :'key'")
  [[ "$live" == 0 ]] || { log "the LIVE outbox has the canary"; exit 1; }
  log "the live outbox never had the canary"
  messages=$(docker exec bos-upgrade-drill-sink wget -qO- http://127.0.0.1:8025/api/v1/messages)
  local total
  total=$(node_json -e 'const b = JSON.parse(require("fs").readFileSync(0, "utf8")); if (!Number.isSafeInteger(b.total) || b.total < 0 || !Array.isArray(b.messages)) process.exit(1); console.log(b.total);' <<<"$messages") || {
    log "the sink did not answer with its message list"
    exit 1
  }
  [[ "$messages" != *"drill-canary-$CANARY"* ]] || { log "the sink received the canary"; exit 1; }
  log "the sink holds no message for the canary (sink total: $total)"
  C_SINK=true
}

# ---- 8j step 5. grants on an old backup ----------------------------------------------------------------------------
grants_mode() {
  STEP=role-grants
  clone bos_grants
  ensure_system_role
  grant_system_role bos_grants
  absent_before bos_grants
  local folder=""
  if [[ "$MADE_UP" == grant ]]; then
    [[ " ${ABSENT_BEFORE[*]} " == *" app.drill_made_up_lookup "* ]] || { log "app.drill_made_up_lookup is not absent before the migration"; exit 1; }
    node tools/upgrade-drill-folders.mjs --out "$TMP" --made-up grant >&2
    folder="$TMP/grant"
  fi
  STEP=migrate
  run_node bos_grants "$folder" 2>&1 | mask_urls >&2
  STEP=role-grants-final
  grant_system_role bos_grants
  check_grant_manifest bos_grants
  if [[ "$MADE_UP" == grant && "$GRANTS_ADDED" != *'"app.drill_made_up_lookup"'* ]]; then
    C_GRANTS=false
    log "app.drill_made_up_lookup is not in the grants added after migration"
    exit 1
  fi
}

# ---- run ---------------------------------------------------------------------------------------------------------
restore_copy
case "$MODE" in
  full)
    role_probe
    both_orders
    upgrade_copy
    plant_logo
    start_drill_api
    smoke
    scratch_writes
    sink_check
    ;;
  role-probe) role_probe ;;
  both-orders) both_orders ;;
  sink)
    upgrade_copy
    plant_logo
    start_drill_api
    smoke
    scratch_writes
    sink_check
    ;;
  grants) grants_mode ;;
esac

# ---- 8h. end -----------------------------------------------------------------------------------------------------
STEP=live-untouched
LIVE_AFTER=$(compose exec -T -u postgres postgres psql -qAt -d bos -c "select count(*) from drizzle.__drizzle_migrations")
[[ "$LIVE_AFTER" == "$LIVE_BEFORE" ]] || { log "the LIVE ledger changed: $LIVE_BEFORE rows before, $LIVE_AFTER after"; exit 1; }
log "live ledger unchanged ($LIVE_AFTER rows)"
STEP=cleanup
cleanup || exit 1
STEP=done
print_result pass || { STEP=result-file; exit 1; }
