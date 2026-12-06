#!/usr/bin/env bash
# Scheduled backups. Runs as the main process of the `backup-scheduler` compose service (profile `core`); it is
# not meant to be started by hand.
#
#   one backup at startup  an `incr`: pgBackRest turns it into a full when the repository is empty. This also
#                          creates the stanza at once, so WAL archiving starts working and a broken setup
#                          (e.g. an unencrypted old repository) shows up in the container log right away.
#   every day  02:00 UTC   `incr` (changes since the last backup of any kind)
#   every Sunday 02:00 UTC `full` (Sunday starts a new restore chain; retention counts fulls, see pgbackrest.conf)
#
# The work itself is infra/backup/backup.sh, the same script a person runs, in its in-container mode.
# A failed backup is logged loudly ("FAILED") and the loop carries on: the next slot retries. Watch the logs with
#   docker compose --env-file .env -f infra/compose/compose.yaml -f infra/compose/compose.dev.yaml logs backup-scheduler
# BACKUP_HOUR_UTC (00-23, default 02) moves the slot.
# After each successful step the time is written to Valkey (bos:ops:backup-last-success:<database|files>), which the alerts job reads (backup.stale).
set -uo pipefail

export BOS_BACKUP_IN_CONTAINER=1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOUR="${BACKUP_HOUR_UTC:-02}"
[[ "$HOUR" =~ ^([01][0-9]|2[0-3])$ ]] || { echo "backup-scheduler: BACKUP_HOUR_UTC must be 00-23, got '$HOUR'" >&2; exit 2; }

log() { echo "[backup-scheduler] $(date -u +%FT%TZ) $*" >&2; }

VALKEY_HOST="${BOS_VALKEY_HOST:-valkey}"
VALKEY_PASSWORD_FILE="${VALKEY_PASSWORD_FILE:-/run/secrets/valkey_password}"

# Writes the time of a successful backup to Valkey. The password reaches redis-cli through the environment of that one
# command, never argv. Its reply is never logged: it can echo the request. A failure here never fails the backup.
record_backup_time() {
  local now out
  now="$(date -u +%s)"
  out="$(REDISCLI_AUTH="$(cat "$VALKEY_PASSWORD_FILE" 2>/dev/null)" timeout 10 redis-cli -h "$VALKEY_HOST" SET "bos:ops:backup-last-success:$1" "$now" 2>&1)"
  if [[ "$out" == OK ]]; then
    log "recorded the $1 backup time"
  else
    log "WARNING: could not record the $1 backup time in Valkey (the backup itself is fine)"
  fi
  return 0
}

run_backup() {
  local type="$1"
  log "starting a $type backup"
  if gosu postgres bash "$HERE/backup.sh" "$type"; then
    log "$type backup OK"
    record_backup_time database
  else
    log "FAILED: the $type backup did not finish (exit $?). Next attempt at the next slot."
  fi
  if bash "$HERE/files-backup.sh" backup; then
    log "files backup OK"
    record_backup_time files
  else
    log "FAILED: files backup (exit $?). Next attempt at the next slot."
  fi
}

# The socket exists as soon as Postgres is up (compose also waits for the postgres healthcheck).
until pg_isready -q -U postgres -h /var/run/postgresql; do
  log "waiting for postgres"
  sleep 5
done

run_backup incr

while true; do
  now="$(date -u +%s)"
  next="$(date -u -d "today ${HOUR}:00:00" +%s)"
  (( next > now )) || next=$(( next + 86400 ))
  log "next backup at $(date -u -d "@$next" +%FT%TZ)"
  sleep $(( next - now ))
  if [[ "$(date -u +%u)" == "7" ]]; then run_backup full; else run_backup incr; fi
done
