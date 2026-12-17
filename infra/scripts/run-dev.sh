#!/usr/bin/env bash
# Run Business OS in local development mode (Linux and Windows WSL2).
# Ensures Docker core services are running, loads the right env files with absolute paths,
# and runs all 4 services (or a single named service for separate terminals).
#
# Usage:
#   bash infra/scripts/run-dev.sh [options] [all|api|worker|workspace|portal|stop|status|logs]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/lib.sh"

REPO_ROOT="$(bos_repo_root)"
cd "$REPO_ROOT"

usage() {
  cat <<'EOF'
Usage: bash infra/scripts/run-dev.sh [options] [target]

Targets:
  all         Start core Docker services + API, Worker, Workspace, and Portal (default)
  api         Run only the HTTP API in this terminal (port 3001)
  worker      Run only the BullMQ worker in this terminal
  workspace   Run only the Staff Workspace in this terminal (port 3000)
  portal      Run only the Customer & Vendor Portal in this terminal (port 3002)
  stop        Stop background host dev processes (add --stack to also stop Docker containers)
  status      Show running host dev processes, Docker containers, and local URLs
  logs [svc]  Tail background logs from .dev/logs/ (optional service name)

Options:
  -y, --yes           Accept defaults without prompting
      --bg            Start host dev servers in the background (.dev/logs/, .dev/pids/)
      --compiled      Run compiled devtools builds (`start:devtools` / `node dist/...`) instead of watch/HMR
      --docker        Run containerized apps (`infra/scripts/app-up.sh`) instead of host servers
      --with-clamav   Start ClamAV (`files` profile) and scan uploads
      --stack         With `stop`, also run `pnpm stack:down`
      --project <n>   Docker Compose project name (default: $COMPOSE_PROJECT_NAME or bos)
  -h, --help          Show this help
EOF
}

TARGET=""
LOG_SVC=""
BG_MODE=0
COMPILED_MODE=0
DOCKER_MODE=0
WITH_CLAMAV=0
STOP_STACK=0
PROJECT_NAME="${COMPOSE_PROJECT_NAME:-bos}"

while (($# > 0)); do
  case "$1" in
    -y | --yes) export BOS_AUTO_YES=1; shift ;;
    --bg | -d) BG_MODE=1; shift ;;
    --compiled) COMPILED_MODE=1; shift ;;
    --docker) DOCKER_MODE=1; shift ;;
    --with-clamav) WITH_CLAMAV=1; shift ;;
    --stack) STOP_STACK=1; shift ;;
    --project)
      [[ $# -ge 2 && -n "$2" ]] || { echo "run-dev: --project requires a value" >&2; exit 2; }
      PROJECT_NAME="$2"; shift 2 ;;
    -h | --help) usage; exit 0 ;;
    all | api | worker | workspace | portal | stop | status | logs)
      if [[ -z "$TARGET" ]]; then
        TARGET="$1"
      elif [[ "$TARGET" == "logs" && -z "$LOG_SVC" ]]; then
        LOG_SVC="$1"
      else
        echo "run-dev: unexpected argument '$1'" >&2; usage >&2; exit 2
      fi
      shift ;;
    *) echo "run-dev: unknown option or target '$1'" >&2; usage >&2; exit 2 ;;
  esac
done
TARGET="${TARGET:-all}"

bos_load_env_sh "$REPO_ROOT"
export COMPOSE_PROJECT_NAME="$PROJECT_NAME"

PID_DIR="$REPO_ROOT/.dev/pids"
LOG_DIR="$REPO_ROOT/.dev/logs"

pid_is_repo_service() {
  local pid=$1
  local cmdline
  if [[ ! -r "/proc/$pid/cmdline" ]]; then
    return 0
  fi
  cmdline="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
  [[ "$cmdline" == *"$REPO_ROOT"* || "$cmdline" == *"@bos/"* || "$cmdline" == *"next-server"* ]]
}

stop_bg_processes() {
  local stopped=0
  if [[ -d "$PID_DIR" ]]; then
    for pf in "$PID_DIR"/*.pid; do
      [[ -f "$pf" ]] || continue
      local svc pid
      svc="$(basename "$pf" .pid)"
      pid="$(cat "$pf" 2>/dev/null || true)"
      if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
        if ! pid_is_repo_service "$pid"; then
          echo "Skipping stale pid file for $svc (pid $pid is not a dev service of this repo)." >&2
          rm -f "$pf"
          continue
        fi
        echo "Stopping $svc (pid $pid)..."
        kill -- -"$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
        for _ in $(seq 1 20); do
          if ! kill -0 "$pid" 2>/dev/null && ! kill -0 -"$pid" 2>/dev/null; then
            break
          fi
          sleep 0.25
        done
        if kill -0 "$pid" 2>/dev/null || kill -0 -"$pid" 2>/dev/null; then
          kill -9 -- -"$pid" 2>/dev/null || kill -9 "$pid" 2>/dev/null || true
        fi
        stopped=1
      fi
      rm -f "$pf"
    done
  fi
  if [[ "$stopped" -eq 0 ]]; then
    echo "No background host dev processes were running."
  fi
}

show_status() {
  echo "Host dev processes ($PID_DIR):"
  local any=0
  if [[ -d "$PID_DIR" ]]; then
    for pf in "$PID_DIR"/*.pid; do
      [[ -f "$pf" ]] || continue
      any=1
      local svc pid state="stopped"
      svc="$(basename "$pf" .pid)"
      pid="$(cat "$pf" 2>/dev/null || true)"
      if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
        if pid_is_repo_service "$pid"; then
          state="running (pid $pid)"
        else
          state="stale pid (not this repo)"
        fi
      fi
      printf '  %-10s %s\n' "$svc" "$state"
    done
  fi
  [[ "$any" -eq 1 ]] || echo "  (none)"
  echo
  echo "Docker containers (project=$PROJECT_NAME):"
  docker ps --filter "label=com.docker.compose.project=$PROJECT_NAME" \
    --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}' || true
  echo
  bos_print_urls
}

case "$TARGET" in
  stop)
    stop_bg_processes
    if [[ "$STOP_STACK" -eq 1 ]]; then
      echo "Stopping Docker stack (keeping volumes)..."
      bos_dc "$REPO_ROOT" --profile core --profile files --profile app --profile tools down --remove-orphans
    fi
    exit 0
    ;;
  status)
    show_status
    exit 0
    ;;
  logs)
    if [[ ! -d "$LOG_DIR" ]]; then
      echo "No log directory at $LOG_DIR. Start with --bg first." >&2
      exit 1
    fi
    if [[ -n "$LOG_SVC" ]]; then
      exec tail -n 100 -f "$LOG_DIR/$LOG_SVC.log"
    fi
    exec tail -n 40 -f "$LOG_DIR"/*.log
    ;;
esac

# Verify Docker & prerequisites before running services.
if ! command -v docker >/dev/null || ! docker info >/dev/null 2>&1; then
  echo "Docker is not running. Start Docker (or Docker Desktop on Windows) first." >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose v2 is not available. Install the docker-compose-v2 plugin (or Docker Desktop on Windows) and retry." >&2
  exit 1
fi

required_files=(".env" ".dev/zitadel.env" ".dev/zitadel-api.env" ".dev/zitadel-workspace.env" ".dev/zitadel-portal.env")
missing_files=()
for file in "${required_files[@]}"; do
  [[ -f "$REPO_ROOT/$file" ]] || missing_files+=("$file")
done

if [[ "${#missing_files[@]}" -gt 0 ]]; then
  echo "Missing setup files: ${missing_files[*]} (setup/seed has not completed yet)."
  if bos_ask_yes_no "Run bash infra/scripts/build-devtools.sh now?" "y"; then
    clamav_flag=()
    if [[ "${WITH_CLAMAV:-0}" -eq 1 ]]; then
      clamav_flag=(--with-clamav)
    fi
    exec bash "$REPO_ROOT/infra/scripts/build-devtools.sh" ${clamav_flag[@]+"${clamav_flag[@]}"} --project "$PROJECT_NAME"
  else
    echo "Run: bash infra/scripts/build-devtools.sh" >&2
    exit 1
  fi
fi

ensure_core_stack() {
  bos_check_port_conflicts "$PROJECT_NAME"
  local profiles=(--profile core)
  local wait_timeout=300
  if [[ "$WITH_CLAMAV" -eq 1 ]]; then
    profiles+=(--profile files)
    wait_timeout=600
  fi

  local caddy_id
  caddy_id="$(bos_dc "$REPO_ROOT" --profile core ps -q caddy 2>/dev/null || true)"
  if [[ -z "$caddy_id" ]]; then
    echo "==> Starting core Docker services..."
    bos_caddy_upstream_host_defaults
    bos_dc "$REPO_ROOT" "${profiles[@]}" up -d --wait --wait-timeout "$wait_timeout"
  elif [[ "$WITH_CLAMAV" -eq 1 ]]; then
    bos_dc "$REPO_ROOT" --profile files up -d --wait --wait-timeout "$wait_timeout"
  fi

  if [[ ! -s "$REPO_ROOT/.dev/caddy-root.crt" ]]; then
    bash "$REPO_ROOT/infra/scripts/export-dev-ca.sh"
  fi
}

ensure_host_caddy_mode() {
  local app_services=(api worker workspace portal)
  local running_apps
  running_apps="$(bos_dc "$REPO_ROOT" --profile app ps -q "${app_services[@]}" 2>/dev/null || true)"
  if [[ -n "$running_apps" ]]; then
    echo "Stopping containerized app services so host dev servers own Caddy routes and ports..."
    bos_dc "$REPO_ROOT" --profile app stop "${app_services[@]}" >/dev/null
  fi
  bos_caddy_upstream_host_defaults
  bos_dc "$REPO_ROOT" --profile core up -d --force-recreate --no-deps caddy >/dev/null
}

clamav_scan_setting() {
  local cid
  cid="$(docker ps -q \
    --filter "label=com.docker.compose.project=$PROJECT_NAME" \
    --filter "label=com.docker.compose.service=clamav" | head -n 1)"
  if [[ -n "$cid" ]]; then
    echo "clamav"
  else
    echo "off"
  fi
}

ensure_worker_built() {
  if [[ ! -f "$REPO_ROOT/apps/api/dist/worker.js" ]]; then
    echo "==> Building @bos/api (worker entry point dist/worker.js not built yet)..."
    pnpm --filter "@bos/api..." build
  fi
}

ensure_compiled_built() {
  if [[ ! -f "$REPO_ROOT/apps/api/dist/main.js" || ! -f "$REPO_ROOT/apps/api/dist/worker.js" || ! -f "$REPO_ROOT/apps/workspace/.next-devtools/BUILD_ID" || ! -f "$REPO_ROOT/apps/portal/.next/BUILD_ID" ]]; then
    echo "==> Building compiled devtools artifacts (BOS_BUILD_PROFILE=dev)..."
    BOS_BUILD_PROFILE=dev pnpm -r --if-present run build
  fi
}

service_cmd() {
  local svc=$1
  SERVICE_CMD=()
  if [[ "$COMPILED_MODE" -eq 1 ]]; then
    case "$svc" in
      api) SERVICE_CMD=(node "$REPO_ROOT/apps/api/dist/main.js") ;;
      worker) SERVICE_CMD=(node "$REPO_ROOT/apps/api/dist/worker.js") ;;
      workspace) SERVICE_CMD=(pnpm --filter @bos/workspace start:devtools -H 0.0.0.0) ;;
      portal) SERVICE_CMD=(pnpm --filter @bos/portal start -p 3002 -H 0.0.0.0) ;;
    esac
  else
    case "$svc" in
      api) SERVICE_CMD=(pnpm --filter @bos/api start:dev) ;;
      worker) SERVICE_CMD=(pnpm --filter @bos/api start:worker) ;;
      workspace) SERVICE_CMD=(pnpm --filter @bos/workspace dev -H 0.0.0.0) ;;
      portal) SERVICE_CMD=(pnpm --filter @bos/portal dev -H 0.0.0.0) ;;
    esac
  fi
}

run_single_service() {
  local svc=$1
  ensure_core_stack
  if [[ "$COMPILED_MODE" -eq 1 ]]; then
    ensure_compiled_built
  elif [[ "$svc" == "worker" ]]; then
    ensure_worker_built
  fi
  ensure_host_caddy_mode
  local scan_mode
  scan_mode="$(clamav_scan_setting)"
  bos_load_service_env "$REPO_ROOT" "$svc" "$scan_mode"
  service_cmd "$svc"
  echo "==> Starting $svc ($([[ "$COMPILED_MODE" -eq 1 ]] && echo compiled || echo dev))..."
  exec "${SERVICE_CMD[@]}"
}

if [[ "$TARGET" != "all" ]]; then
  run_single_service "$TARGET"
fi

# Interactive choice when running `run-dev.sh` with no mode flag.
if [[ "$DOCKER_MODE" -eq 0 && "$BG_MODE" -eq 0 && "${BOS_AUTO_YES:-0}" != "1" && -t 0 ]]; then
  echo "How would you like to run the apps?"
  echo "  1) Host dev servers in this terminal (live reload, Ctrl+C stops all) [default]"
  echo "  2) Host dev servers in the background (logs in .dev/logs/)"
  echo "  3) Docker app containers (Option B, includes Gotenberg PDF rendering)"
  read -r -p "Choose [1/2/3] (default 1): " choice || choice=""
  case "${choice:-1}" in
    1) ;;
    2) BG_MODE=1 ;;
    3) DOCKER_MODE=1 ;;
    *) echo "Invalid choice '${choice}'. Using 1." >&2 ;;
  esac
fi

ensure_core_stack

if [[ "$DOCKER_MODE" -eq 1 ]]; then
  echo "==> Starting containerized apps via infra/scripts/app-up.sh..."
  for img in bos/api:dev bos/workspace:dev bos/portal:dev; do
    if ! docker image inspect "$img" >/dev/null 2>&1; then
      echo "Image $img not found; building devtools Docker images..."
      docker build -f "$REPO_ROOT/apps/api/Dockerfile" -t bos/api:dev "$REPO_ROOT"
      docker build --build-arg BOS_BUILD_PROFILE=dev -f "$REPO_ROOT/apps/workspace/Dockerfile" -t bos/workspace:dev "$REPO_ROOT"
      docker build --build-arg BOS_BUILD_PROFILE=dev -f "$REPO_ROOT/apps/portal/Dockerfile" -t bos/portal:dev "$REPO_ROOT"
      break
    fi
  done
  bash "$REPO_ROOT/infra/scripts/app-up.sh"
  echo
  bos_print_urls
  exit 0
fi

# Host mode: stop any running app containers and ensure Caddy forwards to host.docker.internal.
ensure_host_caddy_mode
stop_bg_processes >/dev/null 2>&1 || true

for port in 3000 3001 3002 9464 9465; do
  if bos_port_in_use "$port"; then
    echo "Warning: port $port is already in use on 127.0.0.1. Stop the existing process or run 'bash infra/scripts/run-dev.sh stop'." >&2
  fi
done

if [[ "$COMPILED_MODE" -eq 1 ]]; then
  ensure_compiled_built
else
  ensure_worker_built
fi

scan_mode="$(clamav_scan_setting)"
if [[ "$scan_mode" == "off" ]]; then
  echo "note: ClamAV is not running, so host API/worker run with DOCUMENTS_SCAN_MODE=off (pass --with-clamav to enable scanning)."
fi

mkdir -p "$PID_DIR" "$LOG_DIR"

start_svc_bg() {
  local svc=$1
  local log="$LOG_DIR/$svc.log"
  local pidf="$PID_DIR/$svc.pid"
  service_cmd "$svc"
  local cmd=("${SERVICE_CMD[@]}")
  (
    bos_load_service_env "$REPO_ROOT" "$svc" "$scan_mode"
    # Launch in its own session so `stop` can terminate child processes cleanly.
    if command -v setsid >/dev/null; then
      exec setsid "${cmd[@]}" >"$log" 2>&1 < /dev/null
    else
      exec "${cmd[@]}" >"$log" 2>&1 < /dev/null
    fi
  ) &
  local pid=$!
  echo "$pid" > "$pidf"
}

service_port() {
  case "$1" in
    api) echo 3001 ;;
    worker) echo 9465 ;;
    workspace) echo 3000 ;;
    portal) echo 3002 ;;
  esac
}

wait_for_bg_services() {
  local deadline=$((SECONDS + 120))
  local pending=() svc pid port
  local -a services=(api worker workspace portal)
  while :; do
    pending=()
    for svc in "${services[@]}"; do
      pid="$(cat "$PID_DIR/$svc.pid" 2>/dev/null || true)"
      if [[ -z "$pid" ]] || ! kill -0 "$pid" 2>/dev/null; then
        echo "ERROR: $svc exited or failed to start. Last log lines:" >&2
        tail -n 30 "$LOG_DIR/$svc.log" >&2 || true
        stop_bg_processes >/dev/null 2>&1 || true
        return 1
      fi
      port="$(service_port "$svc")"
      if ! bos_port_in_use "$port"; then
        pending+=("$svc:$port")
      fi
    done
    if [[ "${#pending[@]}" -eq 0 ]]; then
      return 0
    fi
    if ((SECONDS >= deadline)); then
      echo "ERROR: timed out waiting for services to listen (${pending[*]}). Last log lines:" >&2
      for svc in "${services[@]}"; do
        echo "--- $svc ---" >&2
        tail -n 30 "$LOG_DIR/$svc.log" >&2 || true
      done
      stop_bg_processes >/dev/null 2>&1 || true
      return 1
    fi
    sleep 1
  done
}

if [[ "$BG_MODE" -eq 1 ]]; then
  for svc in api worker workspace portal; do
    start_svc_bg "$svc"
  done
  if ! wait_for_bg_services; then
    exit 1
  fi
  echo "All 4 host dev services started in background."
  bos_print_urls
  echo
  echo "Commands:"
  echo "  Tail logs:   bash infra/scripts/run-dev.sh logs"
  echo "  Status:      bash infra/scripts/run-dev.sh status"
  echo "  Stop apps:   bash infra/scripts/run-dev.sh stop"
  echo "  Stop all:    bash infra/scripts/run-dev.sh stop --stack"
  exit 0
fi

# Foreground mode: launch all 4 with prefixed output and trap Ctrl+C to clean up every child.
pids=()
interrupted=0
cleanup_fg() {
  interrupted=1
  trap - INT TERM EXIT
  echo
  echo "Shutting down host dev servers..."
  for pid in "${pids[@]:-}"; do
    kill -- -"$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
}
trap cleanup_fg INT TERM EXIT

start_svc_fg() {
  local svc=$1
  service_cmd "$svc"
  local cmd=("${SERVICE_CMD[@]}")
  (
    bos_load_service_env "$REPO_ROOT" "$svc" "$scan_mode"
    exec > >(sed -u "s/^/[$svc] /") 2>&1
    if command -v setsid >/dev/null; then
      exec setsid "${cmd[@]}"
    else
      exec "${cmd[@]}"
    fi
  ) &
  pids+=($!)
}

echo "Starting API, Worker, Workspace, and Portal (Ctrl+C stops all 4)..."
bos_print_urls
echo
for svc in api worker workspace portal; do
  start_svc_fg "$svc"
done

rc=0
wait -n "${pids[@]}" 2>/dev/null || rc=$?
if [[ "$interrupted" -eq 0 ]]; then
  echo "A host dev service exited (status $rc); stopping the rest." >&2
fi
exit "$rc"
