#!/usr/bin/env bash
# Restore drill: proves that a backup can really be restored, and times it (the RTO evidence).
#
#   bash infra/backup/restore-drill.sh          (or: pnpm drill; repository checkout)
#   bash backup/restore-drill.sh                (unpacked release bundle, with BOS_ENV_FILE exported)
#   bash infra/backup/restore-drill.sh [--pitr] [--two-tenant] [--results-dir DIR]
#   bash infra/backup/restore-drill.sh --repo 2 (restore from the second repository, and check its files copy)
#
#   --pitr             also restore to a moment between two test rows and prove the restore stopped there
#   --two-tenant       prove, on the restored copy, that each tenant sees only its own rows and that each restored
#                      file belongs to the tenant whose record points at it
#   --results-dir DIR  keep one result file per run in DIR (an absolute folder), the newest 12
#
# Output: progress goes to stderr; stdout carries exactly one JSON line, the last line:
#   {"result":"pass","rto_seconds":N}     exit code 0
#   {"result":"fail","step":"<where>"}    exit code non-zero
# Without flags the result line is exactly that. --pitr adds "pitr":true. --two-tenant adds
# "twoTenant":{...},"singleTenantRestore":"not supported (X-T11 not built)".
# --repo 2 adds "repo":2 and "files":"checked|skipped".
# Every result is also published to Valkey as bos:ops:restore-drill:last (with "at":<unix seconds> added), where the
# restore_drill.failed alert reads it, and written to DIR with --results-dir.
#
# Needs the `core` stack running and seeded, so app.organizations has rows: `pnpm seed` in dev, bootstrap-prod in
# production (it upserts the entity). A repository checkout needs a .env file at its root. In a release bundle every
# compose call goes through scripts/bos-dc.sh, which needs BOS_ENV_FILE (the production env file, outside the bundle).
#
# What the `restore-drill` service in infra/compose/compose.yaml must provide (it does today):
#   - image bos/postgres:16 (has pgbackrest and postgres), entrypoint /bin/bash, user postgres
#   - volume pgbackrest-repo at /var/lib/pgbackrest (read-only is enough: a restore only reads it)
#   - the second repository at /var/lib/pgbackrest-repo2 (read-only), for --repo 2
#   - a volume pgdata-drill at /var/lib/postgresql/data (the restore target; never the live pgdata).
#     The script empties it before and after, so a leftover from an earlier run cannot fake a pass.
#   - pgbackrest.conf mounted at /etc/pgbackrest/pgbackrest.conf
#   - for --two-tenant: volume files-restic-repo at /repo (read-only), plus RESTIC_PASSWORD and RESTIC_REPOSITORY
# The live database is only touched to write the canary row and to take the backup (an incr, never a full, so a
# drill does not shorten the history of restore points).
set -euo pipefail

PITR=""
TWO_TENANT=""
RESULTS_DIR=""
DRILL_REPO=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --pitr) PITR=1; shift ;;
    --two-tenant) TWO_TENANT=1; shift ;;
    --repo) DRILL_REPO="${2:-}"; shift 2 || shift ;;
    --results-dir)
      if [[ $# -lt 2 || "${2:-}" != /* ]]; then
        echo "restore-drill: --results-dir needs an absolute folder" >&2
        exit 2
      fi
      RESULTS_DIR="$2"
      shift 2
      ;;
    *)
      echo "usage: restore-drill.sh [--pitr] [--two-tenant] [--results-dir DIR] [--repo 1|2]" >&2
      exit 2
      ;;
  esac
done
[[ "$DRILL_REPO" == 1 || "$DRILL_REPO" == 2 ]] || { echo "restore-drill: --repo must be 1 or 2" >&2; exit 2; }

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
# A repository checkout has this script at infra/backup/. An unpacked release bundle mirrors infra/ at its own root
# (backup/, compose/, scripts/), the same test infra/scripts/make-prod-env.sh uses.
if [[ "$(basename "$(dirname "$script_dir")")" == infra ]]; then
  bundle=""
  cd "$script_dir/../.."
  stack_up='pnpm stack:up'
else
  bundle=$(dirname "$script_dir")
  cd "$bundle"
  stack_up="$bundle/scripts/bos-dc.sh --profile core up -d --wait"
fi

STEP="preflight"
CLEAN_NEEDED=""
# JSON members the flags add to a passing result, each starting with a comma. Empty without flags.
PASS_EXTRA=""
INNER_OUT=""
FILES_OUT=""

log() { echo "[drill] $*" >&2; }

# Repository: run from the repo root. The compose project directory is infra/compose (the default), so .env is passed
# explicitly. Bundle: scripts/bos-dc.sh passes BOS_ENV_FILE and the bundle's compose files.
compose() {
  if [[ -n "$bundle" ]]; then
    bash "$bundle/scripts/bos-dc.sh" --profile core --profile tools "$@"
  else
    docker compose --env-file .env \
      -f infra/compose/compose.yaml -f infra/compose/compose.dev.yaml \
      --profile core --profile tools "$@"
  fi
}

# Empties the drill volume. Runs as the postgres user inside the drill image, so ownership is never an issue.
# Only the pgdata-drill volume is touched: no `down -v`, so the live stack's volumes are never at risk.
wipe_drill_volume() {
  compose run --rm -T restore-drill -c 'find /var/lib/postgresql/data -mindepth 1 -delete' >&2
}

# Prints the result line (stdout, still the last line), keeps it in RESULTS_DIR, and publishes it to Valkey with the
# time added. Keeping and publishing are best effort: neither ever changes the exit code.
report() {
  echo "$1"
  local stamped="${1%\}},\"at\":$(date -u +%s)}"
  if [[ -n "$RESULTS_DIR" ]]; then
    mkdir -p "$RESULTS_DIR" || log "WARNING: could not keep the result in $RESULTS_DIR"
    printf '%s\n' "$stamped" >"$RESULTS_DIR/restore-drill-$(date -u +%Y%m%dT%H%M%SZ).json" ||
      log "WARNING: could not keep the result in $RESULTS_DIR"
    # Only the newest 12. The glob expands sorted and the names sort by time; an array keeps each path whole, so a
    # folder with a space in its name never turns into other paths to delete.
    # GLOBSORT empty: ascending by name, even if a startup file (BASH_ENV) set another order (bash 5.3).
    local GLOBSORT=
    local results=("$RESULTS_DIR"/restore-drill-*.json)
    if ((${#results[@]} > 12)); then
      rm -f -- "${results[@]:0:${#results[@]}-12}" || log "WARNING: could not keep the result in $RESULTS_DIR"
    fi
  fi
  # The valkey container reads its own password file; the password never reaches this shell or argv.
  if ! printf '%s' "$stamped" |
    compose exec -T valkey sh -c 'REDISCLI_AUTH="$(cat /run/secrets/valkey_password)" valkey-cli -x SET bos:ops:restore-drill:last' 2>/dev/null |
    grep -qx OK; then
    log "WARNING: could not publish the drill result to Valkey"
  fi
}

on_exit() {
  local code=$?
  trap - EXIT
  if [[ -n "$CLEAN_NEEDED" ]]; then
    log "cleaning up the drill volume"
    wipe_drill_volume || log "WARNING: could not empty the pgdata-drill volume (the next run empties it again)"
  fi
  [[ -n "$INNER_OUT" ]] && rm -f "$INNER_OUT"
  [[ -n "$FILES_OUT" ]] && rm -f "$FILES_OUT"
  if [[ $code -ne 0 ]]; then
    log "FAILED at step: $STEP"
    report "$(printf '{"result":"fail","step":"%s"}' "$STEP")"
    exit "$code"
  fi
  exit 0
}
trap on_exit EXIT
trap 'exit 130' INT TERM

command -v docker >/dev/null || { log "docker is not installed"; exit 1; }
if [[ -n "$bundle" ]]; then
  [[ -n "${BOS_ENV_FILE:-}" ]] || { log "BOS_ENV_FILE is not set. export BOS_ENV_FILE=<production env file> first (see RELEASE.md)."; exit 1; }
else
  [[ -f .env ]] || { log ".env not found in $(pwd). Copy .env.example to .env first."; exit 1; }
fi
# INNER's stdout (its result lines) and the files check's output. on_exit removes both.
INNER_OUT="$(mktemp)"
FILES_OUT="$(mktemp)"

# ---- 0. the runbook must list what a restore cannot recreate ------------------------------------------------------
# A restore of the database alone cannot log anyone in without ZITADEL_MASTERKEY (it decrypts ZITADEL's data),
# .env holds the rest of the secrets, and BOS_RUNTIME_DIR holds the provisioner PAT and bootstrap-prod.state (api
# and finalize need them). If the written procedure forgets any of them, the drill fails.
# The runbook lives outside the repo (Kuu's KB), so its path comes from RESTORE_RUNBOOK. Unset: the check is skipped.
STEP="runbook-check"
RUNBOOK="${RESTORE_RUNBOOK:-}"
if [[ -z "$RUNBOOK" ]]; then
  log "RESTORE_RUNBOOK not set: skipping the runbook check"
else
  [[ -f "$RUNBOOK" ]] || { log "$RUNBOOK is missing"; exit 1; }
  BACKUP_ITEMS="$(awk '/^## /{inside = ($0 ~ /^## What to back up/)} inside' "$RUNBOOK")"
  for item in ZITADEL_MASTERKEY '.env' BOS_RUNTIME_DIR; do
    grep -Fq -- "$item" <<<"$BACKUP_ITEMS" || {
      log "$RUNBOOK has no '$item' in its \"What to back up\" section"
      exit 1
    }
  done
fi

STEP="postgres-running"
compose ps --status running --services | grep -qx postgres || {
  log "the postgres service is not running. Start it with: $stack_up"
  exit 1
}

# ---- 1. canary row ---------------------------------------------------------------------------------------------
# A row with a random id, written now, before the backup. After the restore it must be there.
STEP="canary"
CANARY_ID="$(cat /proc/sys/kernel/random/uuid 2>/dev/null || uuidgen)"
CANARY_ID="${CANARY_ID,,}"
[[ "$CANARY_ID" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || { log "could not make a uuid"; exit 1; }
log "writing canary row $CANARY_ID"
compose exec -T -u postgres postgres psql -v ON_ERROR_STOP=1 -q -d bos \
  -c "INSERT INTO ops.restore_canary (id, written_at) VALUES ('$CANARY_ID', now())" >&2

# ---- 2. incremental backup (never a full) ----------------------------------------------------------------------
# The restore below stops at the end of the newest backup (--type=immediate), so the canary row only comes back if a
# backup was taken AFTER it was written: an old backup cannot be reused. But it must not be a full: retention keeps
# 2 fulls (pgbackrest.conf), so every drill that took a full pushed a real restore point closer to expiry, and two
# drills in a row deleted the older one (CR-08). An incr never triggers expiry (incrementals expire with their full),
# and the restore then also proves that the full + incr chain restores. If the repository is empty pgBackRest
# promotes the incr to the first full by itself; that expires nothing. backup.sh runs stanza-create first, so this
# also works on a stack that was never backed up.
# ---- 1b. --two-tenant: files snapshot first ---------------------------------------------------------------------
# Taken before the database backup, so every file a restored record points at is already in the snapshot.
if [[ -n "$TWO_TENANT" ]]; then
  STEP="files-snapshot"
  log "taking a files snapshot before the database backup, so every restored file has its record"
  bash "$script_dir/files-backup.sh" backup >&2
fi

STEP="backup"
log "taking an incremental backup"
bash "$script_dir/backup.sh" incr >&2

# ---- 3. make sure the newest WAL is in the repository --------------------------------------------------------------
# `pgbackrest check` switches to a new WAL file and waits until it has been archived.
STEP="wal-archive"
log "switching WAL and waiting for the archive"
compose exec -T -u postgres postgres pgbackrest --stanza=bos check >&2

# ---- 3b. --pitr: two more rows around a target time ---------------------------------------------------------------
# Row B is written before the target time and row C after it; both after the backup, so only the WAL holds them. The
# restore below stops at the target, so B must come back and C must not: a restore that ignores the target fails.
CANARY_B=""
CANARY_C=""
PITR_TARGET=""
if [[ -n "$PITR" ]]; then
  STEP="pitr-rows"
  new_canary() {
    local id
    id="$(cat /proc/sys/kernel/random/uuid 2>/dev/null || uuidgen)"
    id="${id,,}"
    [[ "$id" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || { log "could not make a uuid"; exit 1; }
    printf '%s' "$id"
  }
  write_canary() {
    compose exec -T -u postgres postgres psql -v ON_ERROR_STOP=1 -q -d bos \
      -c "INSERT INTO ops.restore_canary (id, written_at) VALUES ('$1', now())" >&2
  }
  CANARY_B="$(new_canary)"
  CANARY_C="$(new_canary)"
  log "writing canary row B $CANARY_B (before the target time)"
  write_canary "$CANARY_B"
  sleep 1
  # The target comes from the live server's clock, so host and database clocks never have to agree.
  PITR_TARGET="$(compose exec -T -u postgres postgres psql -qAt -d bos -c "select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00'")"
  [[ "$PITR_TARGET" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}\ [0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}\+00$ ]] || { log "could not read the time"; exit 1; }
  log "point-in-time target: $PITR_TARGET"
  sleep 1
  log "writing canary row C $CANARY_C (after the target time)"
  write_canary "$CANARY_C"
  # Archives the WAL that holds row C, so the restore has to stop before it rather than run out of WAL.
  STEP="pitr-wal"
  compose exec -T -u postgres postgres pgbackrest --stanza=bos check >&2
  PASS_EXTRA="$PASS_EXTRA,\"pitr\":true"
fi

# ---- 4. restore into an empty volume, start the copy, check it ---------------------------------------------------------
STEP="prepare-drill-volume"
CLEAN_NEEDED=1
log "emptying the drill volume"
wipe_drill_volume

# Everything below runs in ONE throwaway container: restore, start a second Postgres from the restored files,
# ask it questions over a unix socket, stop it. When the container exits, that Postgres is gone with it.
# The restored server is started with archive_mode=off and no network: it must never push WAL into the live
# repository (it would start a new timeline there), and nothing can connect to it from outside.
# max_connections is left alone on purpose: a server recovering from a backup refuses to start with a lower
# value than the one the live server had when the backup was taken.
# The heredoc delimiter is quoted, so nothing in it is expanded here; the inner bash expands it.
INNER="$(cat <<'INNER_EOF'
set -euo pipefail
PGDATA=/var/lib/postgresql/data
LOG=/tmp/drill-postgres.log

# On any failure, show the end of the restored server's log: it is the first thing to read.
on_inner_exit() {
  [ "$1" -eq 0 ] || { echo "--- restored postgres log (tail) ---" >&2; tail -n 40 "$LOG" >&2 || true; }
}
trap 'on_inner_exit $?' EXIT

# Queries come in on stdin, with values passed as psql variables (:'name'), never pasted into the SQL text.
psql_q() { psql -h /tmp -U postgres -v ON_ERROR_STOP=1 -qAt "$@"; }

# stdout carries only result lines (the outer script reads them), so every other output goes to stderr.
if [ -n "${PITR_TARGET:-}" ]; then
  echo "[drill:restore] pgbackrest restore from repo$DRILL_REPO (delta, type time $PITR_TARGET, then promote)" >&2
  pgbackrest --stanza=bos --repo="$DRILL_REPO" --delta --type=time "--target=$PITR_TARGET" --target-action=promote restore >&2
else
  echo "[drill:restore] pgbackrest restore from repo$DRILL_REPO (delta, type immediate: stop at the end of the backup, then promote)" >&2
  pgbackrest --stanza=bos --repo="$DRILL_REPO" --delta --type=immediate --target-action=promote restore >&2
fi

echo "[drill:restore] starting postgres on the restored files" >&2
pg_ctl -D "$PGDATA" -w -t 300 -l "$LOG" \
  -o "-c listen_addresses= -c unix_socket_directories=/tmp -c archive_mode=off" start >&2

echo "[drill:restore] waiting for recovery to finish" >&2
in_recovery() { psql_q -d postgres <<<"select pg_is_in_recovery()"; }
for _ in $(seq 1 120); do
  [ "$(in_recovery)" = "f" ] && break
  sleep 1
done
[ "$(in_recovery)" = "f" ] || { echo "recovery did not finish" >&2; exit 1; }

canary=$(psql_q -d bos -v id="$CANARY_ID" <<<"select count(*) from ops.restore_canary where id = :'id'")
[ "$canary" = "1" ] || { echo "CHECK FAILED: canary row $CANARY_ID is not in the restored database" >&2; exit 1; }
echo "[drill:check] canary row present" >&2

if [ -n "${PITR_TARGET:-}" ]; then
  b=$(psql_q -d bos -v id="$CANARY_B" <<<"select count(*) from ops.restore_canary where id = :'id'")
  [ "$b" = "1" ] || { echo "CHECK FAILED: canary row B (before the target time) is missing" >&2; echo "failed pitr-check"; exit 1; }
  c=$(psql_q -d bos -v id="$CANARY_C" <<<"select count(*) from ops.restore_canary where id = :'id'")
  [ "$c" = "0" ] || { echo "CHECK FAILED: canary row C (after the target time) is present: the restore did not stop at the target" >&2; echo "failed pitr-check"; exit 1; }
  echo "[drill:check] point-in-time restore stopped between rows B and C" >&2
fi

events=$(psql_q -d zitadel -v s=eventstore <<<"select count(*) from information_schema.tables where table_schema = :'s'")
[ "$events" -gt 0 ] || { echo "CHECK FAILED: the zitadel database has no eventstore tables" >&2; exit 1; }
echo "[drill:check] zitadel eventstore tables: $events" >&2

orgs=$(psql_q -d bos <<<"select count(*) from app.organizations")
[ "$orgs" -gt 0 ] || { echo "CHECK FAILED: app.organizations is empty. Seed first (pnpm seed in dev, bootstrap-prod in production)." >&2; exit 1; }
echo "[drill:check] app.organizations rows: $orgs" >&2

# --two-tenant: for each tenant, under the runtime role bos_app with bos.tenant_id set (what the API does in every
# request), every table under the tenant rule shows no row of another tenant. Then list every stored file's record.
if [ "${TWO_TENANT:-}" = "1" ]; then
  tenants=$(psql_q -d bos <<<"select id from app.tenants order by id")
  n_tenants=$(printf '%s\n' "$tenants" | grep -c . || true)
  if [ "$n_tenants" -lt 2 ]; then
    echo "CHECK FAILED: the restored database holds fewer than two tenants" >&2; echo "failed two-tenant-data"; exit 1
  fi
  # The tenant column comes from the policy text: USING (<col> = app.current_tenant_id()).
  policies=$(psql_q -d bos -F ' ' <<'SQL'
SELECT format('%I.%I', schemaname, tablename),
       (regexp_match(qual, '^\(([a-z_]+) = app\.current_tenant_id\(\)\)$'))[1]
  FROM pg_policies
 WHERE policyname = 'tenant_isolation'
   AND has_table_privilege('bos_app', format('%I.%I', schemaname, tablename), 'SELECT')
 ORDER BY 1;
SQL
)
  tables=0; narrowed=0; skipped=0
  while read -r tbl col; do
    [ -n "$tbl" ] || continue
    if [ -z "$col" ]; then
      skipped=$((skipped + 1))
      echo "[drill:check] WARNING: tenant column of $tbl not recognised; skipped" >&2
      continue
    fi
    tables=$((tables + 1))
    for t in $tenants; do
      super=$(psql_q -d bos -v t="$t" <<<"select count(*) from $tbl where $col = :'t'::uuid")
      # -q hides BEGIN, SET and COMMIT; \g /dev/null drops the set_config row. $tbl was quoted by format('%I.%I') and
      # $col matched [a-z_]+, so pasting them is safe.
      counts=$(psql_q -d bos -v t="$t" <<SQL
BEGIN;
SET LOCAL ROLE bos_app;
SELECT set_config('bos.tenant_id', :'t', true) \g /dev/null
SELECT count(*) FILTER (WHERE $col <> :'t'::uuid) || ' ' || count(*) FROM $tbl;
COMMIT;
SQL
)
      read -r other own <<<"$counts"
      if [ "$other" != "0" ] || [ "$own" -gt "$super" ]; then
        echo "CHECK FAILED: tenant $t can see $other row(s) of another tenant in $tbl" >&2; echo "failed two-tenant-isolation"; exit 1
      fi
      # Fewer own rows than the superuser sees: another policy narrows further. Counted, not a failure.
      if [ "$own" -lt "$super" ]; then narrowed=$((narrowed + 1)); fi
    done
  done <<<"$policies"
  if [ "$tables" -eq 0 ]; then
    echo "CHECK FAILED: no table carries the tenant rule on the restored copy" >&2; echo "failed two-tenant-data"; exit 1
  fi
  echo "tenants $n_tenants"
  echo "tables $tables"
  echo "narrowed $narrowed"
  echo "skipped $skipped"
  psql_q -d bos -F ' ' <<'SQL'
SELECT 'docrow', tenant_id, storage_key, coalesce(encode(sha256, 'hex'), '-')
  FROM app.document_versions ORDER BY storage_key;
SQL
  echo "[drill:check] each of the $n_tenants tenants sees only its own rows in $tables tables" >&2
fi

pg_ctl -D "$PGDATA" -m fast -w stop >&2
INNER_EOF
)"

STEP="restore"
log "restoring and checking in a throwaway container"
START_SECONDS=$SECONDS
# INNER's stdout carries only result lines: summary lines, docrow lines, and "failed <step>" when a check fails.
if ! compose run --rm -T -e "CANARY_ID=$CANARY_ID" -e "CANARY_B=$CANARY_B" -e "CANARY_C=$CANARY_C" \
  -e "DRILL_REPO=$DRILL_REPO" \
  -e "PITR_TARGET=$PITR_TARGET" -e "TWO_TENANT=$TWO_TENANT" restore-drill -c "$INNER" >"$INNER_OUT"; then
  failed=$(awk '$1 == "failed" { print $2; exit }' "$INNER_OUT")
  [[ -n "$failed" ]] && STEP="$failed"
  grep -v '^docrow ' "$INNER_OUT" >&2 || true
  exit 1
fi
grep -v '^docrow ' "$INNER_OUT" >&2 || true
# RTO: the time from "start restoring into an empty disk" until the restored database answered correctly.
RTO_SECONDS=$((SECONDS - START_SECONDS))
log "restore verified in ${RTO_SECONDS}s"

FILES_RESULT=""
if [[ "$DRILL_REPO" == 2 ]]; then
  STEP="files-repo2"
  if docker volume inspect "${FILES_VOLUME:-bos_files}" >/dev/null 2>&1; then
    log "taking a files snapshot in both repositories, then restoring repo2's and comparing it with the live files"
    bash "$script_dir/files-backup.sh" backup >&2
    FILES_REPO=2 bash "$script_dir/files-backup.sh" restore-check >&2
    FILES_RESULT="checked"
  else
    log "no files volume (${FILES_VOLUME:-bos_files}): the files part is skipped"
    FILES_RESULT="skipped"
  fi
  PASS_EXTRA="$PASS_EXTRA,\"repo\":2,\"files\":\"$FILES_RESULT\""
fi

# ---- 4b. --two-tenant: each restored file sits in its own tenant's folder -------------------------------------------
# The files repository is root's, so this runs as root (the database part keeps user postgres). restic --no-lock: the
# repository is mounted read-only. The output is "file <sha256> <storage key>" per file, or "nosnapshot".
FILES_INNER="$(cat <<'FILES_EOF'
set -euo pipefail
snap=$(restic --no-lock snapshots --host bos-files --tag bos-files --latest 1 --json)
if [ "$snap" = "[]" ] || [ "$snap" = "null" ]; then echo nosnapshot; exit 0; fi
S=$(mktemp -d)
trap 'rm -rf "$S"' EXIT
restic --no-lock restore latest --host bos-files --tag bos-files --target "$S" >&2
cd "$S/data/clean"
find . -type f -exec sha256sum {} + | while read -r hash file; do echo "file $hash ${file#./}"; done
FILES_EOF
)"
if [[ -n "$TWO_TENANT" ]]; then
  STEP="two-tenant-files"
  log "restoring the newest files snapshot and matching each file to its record"
  # restic puts back each upload's owner (the API's user) and mode: root needs CHOWN and FOWNER for that, and
  # DAC_OVERRIDE to read and remove the restored files. The same three backup-scheduler has for its restores; added
  # for this one call only, so the service itself keeps no capability.
  compose run --rm -T -u root --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER \
    restore-drill -c "$FILES_INNER" >"$FILES_OUT"
  # Prints "bad <path> <folder>" for the first file outside its record's tenant folder or with other content, else
  # "ok <files> <orphans> <missing>".
  files_check=$(awk '
    FNR == NR { if ($1 == "docrow") { tenant[$3] = $2; hash[$3] = $4; rows++ } next }
    $0 == "nosnapshot" { nosnap = 1; next }
    $1 == "file" {
      files++
      p = substr($0, length($1) + length($2) + 3)
      if (!(p in tenant)) { orphans++; next }
      seen[p] = 1
      split(p, seg, "/")
      if (seg[1] != tenant[p] || (hash[p] != "-" && hash[p] != $2)) { print "bad " p " " seg[1]; bad = 1; exit }
    }
    END {
      if (bad) exit
      if (nosnap) { print "nosnapshot 0 0 " rows + 0; exit }
      missing = 0
      for (k in tenant) if (!(k in seen)) missing++
      print "ok " files + 0 " " orphans + 0 " " missing
    }' "$INNER_OUT" "$FILES_OUT")
  read -r verdict files orphans missing <<<"$files_check"
  if [[ "$verdict" == bad ]]; then
    log "CHECK FAILED: restored file $files does not belong to tenant $orphans in the restored database, or its content differs"
    exit 1
  fi
  if [[ "$verdict" == nosnapshot ]]; then
    log "WARNING: no files snapshot exists: the files part checked nothing"
  fi
  log "restored files: $files, each in its own tenant's folder; $orphans without a record; $missing records without a restored file"
  inner_value() { awk -v k="$1" '$1 == k { print $2; exit }' "$INNER_OUT"; }
  PASS_EXTRA="$PASS_EXTRA,\"twoTenant\":{\"tenants\":$(inner_value tenants),\"tables\":$(inner_value tables),\"files\":$files,\"orphans\":$orphans,\"missing\":$missing,\"narrowed\":$(inner_value narrowed)},\"singleTenantRestore\":\"not supported (X-T11 not built)\""
  log "single-tenant restore is not supported (X-T11 is not built): this drill restores the whole server"
  log "nothing was started on the restored copy (no api, no worker), so it could not send mail or webhooks"
fi

# ---- 5. clean up, then report -------------------------------------------------------------------------------------
STEP="cleanup"
if wipe_drill_volume; then
  CLEAN_NEEDED=""
else
  log "WARNING: could not empty the pgdata-drill volume (the next run empties it again)"
  CLEAN_NEEDED=""
fi
STEP="done"
report "$(printf '{"result":"pass","rto_seconds":%s%s}' "$RTO_SECONDS" "$PASS_EXTRA")"
