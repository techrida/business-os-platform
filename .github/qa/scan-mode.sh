#!/usr/bin/env bash
set -euo pipefail
case ${1:-} in
  clamav|off) mode=$1 ;;
  *) exit 2 ;;
esac
[[ $# == 1 ]] || exit 2

stop() {
  local file=.dev/$1.pid pid cwd
  [[ -f $file ]] || return 0
  read -r pid < "$file"
  [[ $pid =~ ^[1-9][0-9]*$ && $pid != 1 ]] || return 1
  if kill -0 "$pid" 2>/dev/null; then
    cwd=$(readlink "/proc/$pid/cwd" 2>/dev/null) || return 0
    [[ $cwd == "$PWD" ]] || return 1
    kill -TERM "$pid" 2>/dev/null || true
    for ((i=0; i<50; i++)); do
      kill -0 "$pid" 2>/dev/null || return 0
      sleep 0.1
    done
    if kill -0 "$pid" 2>/dev/null; then
      kill -KILL "$pid" 2>/dev/null || true
      for ((i=0; i<20; i++)); do
        kill -0 "$pid" 2>/dev/null || return 0
        sleep 0.1
      done
      if kill -0 "$pid" 2>/dev/null; then
        echo "$1 ($pid) did not exit after SIGKILL" >&2
        return 1
      fi
    fi
  fi
}

stop api
stop worker

(
  set -a; source .env; source .dev/zitadel.env; set +a
  export NEXT_TELEMETRY_DISABLED=1 NODE_EXTRA_CA_CERTS="$PWD/.dev/caddy-root.crt"
  export BOS_DEV_PERSONAS_FILE="$PWD/.dev/personas.json" BOS_DEV_LOGIN_CLIENT_TOKEN_FILE="$PWD/.dev/login-client.pat"
  export SMTP_URL="${SMTP_URL:-smtp://127.0.0.1:1025}" FILES_ROOT="$PWD/.dev/files"
  export CLAMD_HOST="${CLAMD_HOST:-127.0.0.1}" CLAMD_PORT="${CLAMD_PORT:-3310}"
  export GOTENBERG_URL="${GOTENBERG_URL:-http://127.0.0.1:3300}" API_INTERNAL_URL="${API_INTERNAL_URL:-http://127.0.0.1:3001}"
  export BOS_DEV_LOGIN_RATE_LIMIT=200
  export ZITADEL_API_URL="${ZITADEL_API_URL:-https://auth.localhost}" BOS_DEV_IDENTITY_API_URL="${BOS_DEV_IDENTITY_API_URL:-https://auth.localhost}"
  export DATABASE_URL="${DATABASE_URL/@postgres:/@127.0.0.1:}" VALKEY_URL="${VALKEY_URL/@valkey:/@127.0.0.1:}" DATABASE_SYSTEM_URL="${DATABASE_SYSTEM_URL/@postgres:/@127.0.0.1:}"
  mkdir -p .dev/files .dev/logs
  (set -a; source .dev/zitadel-api.env; set +a; exec env NODE_ENV=development DOCUMENTS_SCAN_MODE="$mode" node apps/api/dist/main.js >> .dev/logs/api.log 2>&1) & echo $! > .dev/api.pid
  (set -a; source .dev/zitadel-api.env; set +a; exec env NODE_ENV=development DOCUMENTS_SCAN_MODE="$mode" METRICS_PORT=3339 node apps/api/dist/worker.js >> .dev/logs/worker.log 2>&1) & echo $! > .dev/worker.pid
)

read -r api_pid < .dev/api.pid
read -r worker_pid < .dev/worker.pid
deadline=$((SECONDS + 180))
while ((SECONDS < deadline)); do
  if ! kill -0 "$api_pid" 2>/dev/null; then
    echo "API process ($api_pid) exited while starting in $mode mode" >&2
    tail -50 .dev/logs/api.log >&2 || true
    exit 1
  fi
  if ! kill -0 "$worker_pid" 2>/dev/null; then
    echo "Worker process ($worker_pid) exited while starting in $mode mode" >&2
    tail -50 .dev/logs/worker.log >&2 || true
    exit 1
  fi
  api_code=$(curl --max-time "$((deadline - SECONDS + 1))" -s -o /dev/null -w '%{http_code}' --cacert .dev/caddy-root.crt "${API_HEALTH_URL:-https://api.localhost/health/ready}" || true)
  worker_code=$(curl --max-time "$((deadline - SECONDS + 1))" -s -o /dev/null -w '%{http_code}' "${WORKER_HEALTH_URL:-http://127.0.0.1:3339/health}" || true)
  if [[ $api_code == 200 && $worker_code == 200 ]]; then
    exit 0
  fi
  sleep 3
done
echo "API/worker readiness timed out in $mode mode (api=${api_code:-none}, worker=${worker_code:-none})" >&2
tail -50 .dev/logs/api.log >&2 || true
tail -50 .dev/logs/worker.log >&2 || true
exit 1
