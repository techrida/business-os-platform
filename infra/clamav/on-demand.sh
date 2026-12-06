#!/bin/sh
# The clamav container's main process (X-C11). freshclam keeps the signatures current all the time; clamd, which
# holds about 1.2 GiB once the signatures are loaded, runs only after a warm-up: a connection to the wake port, the
# container starting, or a scan (the worker connects to the wake port before each scan). It is stopped after
# BOS_SCANNER_IDLE_SECONDS without one (0: never stop). clamd drops to the clamav user (clamd.conf User clamav).
#
# Every setting below can be overridden from the environment (infra/scripts/clamav-on-demand.test.mjs does).
set -u

BOS_SCANNER_IDLE_SECONDS="${BOS_SCANNER_IDLE_SECONDS:-600}"
BOS_WAKE_PORT="${BOS_WAKE_PORT:-3311}"
# off: no listener; the tests write the wake file themselves.
BOS_WAKE_LISTEN="${BOS_WAKE_LISTEN:-on}"
# Epoch seconds of the last warm-up.
BOS_WAKE_FILE="${BOS_WAKE_FILE:-/tmp/bos-scanner-warm}"
# starting, running, idle or waiting-signatures (read by the healthcheck).
BOS_STATE_FILE="${BOS_STATE_FILE:-/tmp/bos-scanner.state}"
# This supervisor's pid, for the healthcheck.
BOS_PID_FILE="${BOS_PID_FILE:-/tmp/bos-scanner.pid}"
BOS_CLAMAV_DB="${BOS_CLAMAV_DB:-/var/lib/clamav}"
# Both run in the foreground (Foreground yes in clamd.conf and freshclam.conf).
BOS_CLAMD_CMD="${BOS_CLAMD_CMD:-clamd}"
BOS_FRESHCLAM_CMD="${BOS_FRESHCLAM_CMD:-freshclam --daemon}"
BOS_TICK_SECONDS="${BOS_TICK_SECONDS:-1}"

say() {
  echo "on-demand: $*"
}

state() {
  echo "$1" > "$BOS_STATE_FILE"
}

echo "$$" > "$BOS_PID_FILE"
# The container starting counts as a warm-up: QA starts the stack with --wait and expects clamd loaded.
date +%s > "$BOS_WAKE_FILE"
state starting

if [ "$(id -u)" = 0 ]; then
  mkdir -p /var/log/clamav /run/clamav
  chown -R clamav:clamav /var/log/clamav /run/clamav "$BOS_CLAMAV_DB"
fi

# Unquoted on purpose: the default splits into the command and its flag.
$BOS_FRESHCLAM_CMD &
FRESH_PID=$!

if [ "$BOS_WAKE_LISTEN" = on ]; then
  # Each connection to the wake port ends one nc and records the time. If nc fails at once, the loop keeps writing
  # the time and clamd stays on: the safe failure.
  (
    while :; do
      nc -l -p "$BOS_WAKE_PORT" < /dev/null > /dev/null 2>&1
      date +%s > "$BOS_WAKE_FILE"
    done
  ) &
  LISTEN_PID=$!
fi

stop_clamd() {
  if [ -n "${CLAMD_PID:-}" ] && kill -0 "$CLAMD_PID" 2> /dev/null; then
    kill -TERM "$CLAMD_PID"
    wait "$CLAMD_PID"
  fi
  unset CLAMD_PID
}

signatures_present() {
  [ -f "$BOS_CLAMAV_DB/main.cvd" ] || [ -f "$BOS_CLAMAV_DB/main.cld" ]
}

trap 'stop_clamd; kill "$FRESH_PID" ${LISTEN_PID:-} 2>/dev/null; exit 0' TERM INT

while :; do
  now=$(date +%s)
  last=$(cat "$BOS_WAKE_FILE" 2> /dev/null || echo 0)
  age=$((now - ${last:-0}))

  if [ -n "${CLAMD_PID:-}" ] && ! kill -0 "$CLAMD_PID" 2> /dev/null; then
    wait "$CLAMD_PID"
    unset CLAMD_PID
    say "clamd exited"
  fi

  if [ -z "${CLAMD_PID:-}" ] && { [ "$BOS_SCANNER_IDLE_SECONDS" -eq 0 ] || [ "$age" -lt "$BOS_SCANNER_IDLE_SECONDS" ]; }; then
    if signatures_present; then
      $BOS_CLAMD_CMD &
      CLAMD_PID=$!
      state running
      say "clamd started"
    else
      state waiting-signatures
    fi
  elif [ -n "${CLAMD_PID:-}" ] && [ "$BOS_SCANNER_IDLE_SECONDS" -gt 0 ] && [ "$age" -ge "$BOS_SCANNER_IDLE_SECONDS" ]; then
    stop_clamd
    state idle
    say "clamd stopped after ${BOS_SCANNER_IDLE_SECONDS}s idle"
  elif [ -z "${CLAMD_PID:-}" ]; then
    state idle
  fi

  sleep "$BOS_TICK_SECONDS"
done
