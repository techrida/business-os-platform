#!/usr/bin/env bash
# Waits until the QA stack's API and worker both answer their health checks. Fails fast, with the end of the log,
# when either process exits while starting: a worker that died at boot leaves user sync, scans and outbox mail
# undone, and the specs then fail far from the cause.
# Usage: wait-ready.sh <label> (reads .dev/api.pid and .dev/worker.pid; logs in .dev/logs).
# API_HEALTH_URL, WORKER_HEALTH_URL, READY_TIMEOUT_S and READY_POLL_S override the defaults (wait-ready.test.mjs uses them).
set -uo pipefail

# Hosted runners must not print stack traces or log tails; local bring-up keeps them for debugging.
hosted_log_tail() {
  local log=$1
  if [[ -n ${GITHUB_ACTIONS:-} ]]; then
    echo 'qa readiness: log tail withheld on hosted runner' >&2
  else
    tail -50 "$log" >&2 || true
  fi
}

label=${1:-start}
read -r api_pid < .dev/api.pid
read -r worker_pid < .dev/worker.pid
deadline=$((SECONDS + ${READY_TIMEOUT_S:-180}))
api_code='' worker_code=''
# Caddy's local CA, for the API's https URL (the bring-up writes it; the policy test's plain-http stand-in has none).
tls=()
[[ -f .dev/caddy-root.crt ]] && tls=(--cacert .dev/caddy-root.crt)
while ((SECONDS < deadline)); do
  if ! kill -0 "$api_pid" 2>/dev/null; then
    echo "API process ($api_pid) exited while starting ($label)" >&2
    hosted_log_tail .dev/logs/api.log
    exit 1
  fi
  if ! kill -0 "$worker_pid" 2>/dev/null; then
    echo "Worker process ($worker_pid) exited while starting ($label)" >&2
    hosted_log_tail .dev/logs/worker.log
    exit 1
  fi
  api_code=$(curl --max-time "$((deadline - SECONDS + 1))" -s -o /dev/null -w '%{http_code}' "${tls[@]}" "${API_HEALTH_URL:-https://api.localhost/health/ready}" || true)
  worker_code=$(curl --max-time "$((deadline - SECONDS + 1))" -s -o /dev/null -w '%{http_code}' "${WORKER_HEALTH_URL:-http://127.0.0.1:3339/health}" || true)
  if [[ $api_code == 200 && $worker_code == 200 ]]; then
    exit 0
  fi
  sleep "${READY_POLL_S:-3}"
done
echo "API/worker readiness timed out ($label: api=${api_code:-none}, worker=${worker_code:-none})" >&2
hosted_log_tail .dev/logs/api.log
hosted_log_tail .dev/logs/worker.log
exit 1
