#!/usr/bin/env bash
# Installs a weekly host timer that runs the restore drill with a point-in-time restore and keeps each result.
#
#   bash infra/backup/install-drill-timer.sh [--unit-dir DIR] [--results-dir DIR] [--env-file FILE] [--no-enable]
#   sudo -E bash backup/install-drill-timer.sh --env-file /etc/bos/bos.env      (unpacked release bundle)
#
# It writes bos-restore-drill.service and bos-restore-drill.timer (Mondays 04:00 UTC, clear of the Sunday 02:00 full
# backup), then enables the timer. The service runs `restore-drill.sh --pitr --results-dir DIR`, which keeps the newest
# 12 result files in DIR and publishes each result to Valkey, where the restore_drill.failed alert reads it.
#
# Run it again after EVERY upgrade: a release bundle has no stable path, and the service names the bundle it was
# installed from. A forgotten re-install shows up as the 8-day stale alert.
#
# Defaults:
#   --unit-dir     /etc/systemd/system (needs root; any other folder skips the root check)
#   --results-dir  /var/lib/bos/restore-drill
#   --env-file     $BOS_ENV_FILE, else /etc/bos/bos.env (bundle mode only; a repository checkout reads .env)
#   --no-enable    write the files only: no systemctl call
set -euo pipefail

usage() {
  echo "usage: install-drill-timer.sh [--unit-dir DIR] [--results-dir DIR] [--env-file FILE] [--no-enable]" >&2
  exit 2
}

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
# A repository checkout has this script at infra/backup/. An unpacked release bundle mirrors infra/ at its own root.
if [[ "$(basename "$(dirname "$script_dir")")" == infra ]]; then
  bundle=""
else
  bundle=$(dirname "$script_dir")
fi

UNIT_DIR=/etc/systemd/system
UNIT_DIR_GIVEN=""
RESULTS_DIR=/var/lib/bos/restore-drill
ENV_FILE="${BOS_ENV_FILE:-/etc/bos/bos.env}"
ENABLE=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --unit-dir) [[ $# -ge 2 ]] || usage; UNIT_DIR="$2"; UNIT_DIR_GIVEN=1; shift 2 ;;
    --results-dir) [[ $# -ge 2 ]] || usage; RESULTS_DIR="$2"; shift 2 ;;
    --env-file) [[ $# -ge 2 ]] || usage; ENV_FILE="$2"; shift 2 ;;
    --no-enable) ENABLE=""; shift ;;
    *) usage ;;
  esac
done

if [[ -z "$UNIT_DIR_GIVEN" && $EUID -ne 0 ]]; then
  echo "install-drill-timer: run as root (it writes to /etc/systemd/system)" >&2
  exit 1
fi
if [[ -n "$bundle" && ! -f "$ENV_FILE" ]]; then
  echo "install-drill-timer: $ENV_FILE not found; pass --env-file" >&2
  exit 1
fi

# systemd needs absolute paths.
abs() { (cd "$(dirname "$1")" && printf '%s/%s' "$(pwd -P)" "$(basename "$1")"); }
install -d -m 0750 "$RESULTS_DIR"
install -d "$UNIT_DIR"
RESULTS_DIR="$(abs "$RESULTS_DIR")"
UNIT_DIR="$(abs "$UNIT_DIR")"
env_line=""
[[ -n "$bundle" ]] && env_line="Environment=BOS_ENV_FILE=$(abs "$ENV_FILE")"

{
  echo "[Unit]"
  echo "Description=Business OS restore drill (weekly; result in $RESULTS_DIR)"
  echo "Wants=docker.service"
  echo "After=docker.service"
  echo
  echo "[Service]"
  echo "Type=oneshot"
  [[ -n "$env_line" ]] && echo "$env_line"
  echo "ExecStart=/bin/bash \"$script_dir/restore-drill.sh\" --pitr --results-dir \"$RESULTS_DIR\""
  echo "TimeoutStartSec=2h"
  echo "Nice=10"
} > "$UNIT_DIR/bos-restore-drill.service"

cat > "$UNIT_DIR/bos-restore-drill.timer" <<'TIMER_EOF'
[Unit]
Description=Run the Business OS restore drill every Monday

[Timer]
OnCalendar=Mon *-*-* 04:00:00 UTC
Persistent=true

[Install]
WantedBy=timers.target
TIMER_EOF

if [[ -n "$ENABLE" ]]; then
  systemctl daemon-reload
  systemctl enable --now bos-restore-drill.timer
fi

echo "installed: $UNIT_DIR/bos-restore-drill.service and .timer (Mondays 04:00 UTC)"
echo "results: $RESULTS_DIR (newest 12 kept)"
echo "check: systemctl list-timers bos-restore-drill.timer"
echo "run once now: systemctl start bos-restore-drill.service"
