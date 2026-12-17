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
        case "$1" in
          api | worker | workspace | portal) LOG_SVC="$1" ;;
          *) echo "run-dev: logs target must be one of: api, worker, workspace, portal (got '$1')" >&2; usage >&2; exit 2 ;;
        esac
      else
        echo "run-dev: unexpected argument '$1'" >&2; usage >&2; exit 2
      fi
      shift ;;
    *) echo "run-dev: unknown option or target '$1'" >&2; usage >&2; exit 2 ;;
  esac
done
TARGET="${TARGET:-all}"

if [[ "$TARGET" =~ ^(api|worker|workspace|portal)$ && ( "$BG_MODE" -eq 1 || "$DOCKER_MODE" -eq 1 ) ]]; then
  echo "run-dev: --bg and --docker apply only when running all services, not '$TARGET'." >&2
  usage >&2
  exit 2
fi

bos_load_env_sh "$REPO_ROOT"
export COMPOSE_PROJECT_NAME="$PROJECT_NAME"

PID_DIR="$REPO_ROOT/.dev/pids"
LOG_DIR="$REPO_ROOT/.dev/logs"

pid_is_alive() {
  local pid=$1
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  if [[ -r "/proc/$pid/stat" ]]; then
    local stat_line state
    stat_line="$(cat "/proc/$pid/stat" 2>/dev/null || true)"
    # comm (field 2) can contain spaces or parentheses, so anchor after the last ')'.
    state="${stat_line##*) }"
    state="${state%% *}"
    [[ "$state" != "Z" ]] || return 1
  fi
  return 0
}

pid_is_repo_service() {
  local pid=$1
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
  if [[ ! -d /proc ]]; then
    return 0
  fi
  if [[ -r "/proc/$pid/environ" ]] && grep -aFzxq "BOS_DEV_REPO_ROOT=$REPO_ROOT" "/proc/$pid/environ" 2>/dev/null; then
    return 0
  fi
  # Cover the brief pre-exec subshell window and PIDs started before BOS_DEV_REPO_ROOT existed.
  if [[ -r "/proc/$pid/cmdline" ]]; then
    local cmdline cwd=""
    cmdline="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
    cwd="$(readlink -f "/proc/$pid/cwd" 2>/dev/null || true)"
    if [[ "$cwd" == "$REPO_ROOT" || "$cwd" == "$REPO_ROOT/"* ]]; then
      [[ "$cmdline" == *"$REPO_ROOT"* || "$cmdline" == *"@bos/"* || "$cmdline" == *"next-server"* || "$cmdline" == *"run-dev.sh"* ]] && return 0
    fi
  fi
  return 1
}

pgid_is_alive() {
  local pgid=$1 member
  [[ "$pgid" =~ ^[1-9][0-9]*$ ]] || return 1
  kill -0 -- -"$pgid" 2>/dev/null || return 1
  if command -v ps >/dev/null; then
    while read -r member; do
      [[ -n "$member" ]] || continue
      if pid_is_alive "$member"; then
        return 0
      fi
    done < <(ps -o pid= -g "$pgid" 2>/dev/null || true)
    return 1
  fi
  return 0
}

pgid_has_repo_service() {
  local pgid=$1 member
  [[ "$pgid" =~ ^[1-9][0-9]*$ ]] || return 1
  command -v ps >/dev/null || return 1
  while read -r member; do
    [[ -n "$member" ]] || continue
    if pid_is_alive "$member" && pid_is_repo_service "$member"; then
      return 0
    fi
  done < <(ps -o pid= -g "$pgid" 2>/dev/null || true)
  return 1
}

stop_pid_group() {
  local pid=$1
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 0
  kill -- -"$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
  for _ in $(seq 1 20); do
    if ! pid_is_alive "$pid" && ! pgid_is_alive "$pid"; then
      return 0
    fi
    sleep 0.25
  done
  if pid_is_alive "$pid" || pgid_is_alive "$pid"; then
    kill -9 -- -"$pid" 2>/dev/null || kill -9 "$pid" 2>/dev/null || true
  fi
}

stop_bg_processes() {
  local stopped=0
  if [[ -d "$PID_DIR" ]]; then
    for pf in "$PID_DIR"/*.pid; do
      [[ -f "$pf" ]] || continue
      local svc pid
      svc="$(basename "$pf" .pid)"
      pid="$(cat "$pf" 2>/dev/null || true)"
      if pid_is_alive "$pid"; then
        if ! pid_is_repo_service "$pid"; then
          echo "Skipping stale pid file for $svc (pid $pid is not a dev service of this repo)." >&2
          rm -f "$pf"
          continue
        fi
        echo "Stopping $svc (pid $pid)..."
        stop_pid_group "$pid"
        stopped=1
      elif [[ "$pid" =~ ^[1-9][0-9]*$ ]] && kill -0 -- -"$pid" 2>/dev/null && pgid_has_repo_service "$pid"; then
        echo "Stopping remaining $svc process group (pgid $pid)..."
        stop_pid_group "$pid"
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
      if pid_is_alive "$pid"; then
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
      if [[ -f "$REPO_ROOT/.env" ]]; then
        bos_dc "$REPO_ROOT" --profile core --profile files --profile app --profile tools down --remove-orphans
      else
        docker compose -p "$PROJECT_NAME" down --remove-orphans
      fi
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
      if [[ ! -f "$LOG_DIR/$LOG_SVC.log" ]]; then
        echo "No log file at $LOG_DIR/$LOG_SVC.log. Start with --bg first." >&2
        exit 1
      fi
      exec tail -n 100 -f "$LOG_DIR/$LOG_SVC.log"
    fi
    shopt -s nullglob
    log_files=("$LOG_DIR"/*.log)
    shopt -u nullglob
    if [[ "${#log_files[@]}" -eq 0 ]]; then
      echo "No log files in $LOG_DIR. Start with --bg first." >&2
      exit 1
    fi
    exec tail -n 40 -f "${log_files[@]}"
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
    setup_args=(--project "$PROJECT_NAME")
    if [[ "${WITH_CLAMAV:-0}" -eq 1 ]]; then
      setup_args+=(--with-clamav)
    fi
    exec bash "$REPO_ROOT/infra/scripts/build-devtools.sh" "${setup_args[@]}"
  else
    echo "Run: bash infra/scripts/build-devtools.sh" >&2
    exit 1
  fi
fi

ensure_host_prereqs() {
  local missing=()
  command -v node >/dev/null || missing+=(node)
  command -v pnpm >/dev/null || missing+=(pnpm)
  if [[ "${#missing[@]}" -gt 0 ]]; then
    echo "Missing host tools: ${missing[*]}. Run: bash infra/scripts/build-devtools.sh" >&2
    exit 1
  fi
  bos_check_runtime_versions
  if [[ ! -d "$REPO_ROOT/node_modules" ]]; then
    echo "Missing $REPO_ROOT/node_modules. Run: pnpm install --frozen-lockfile (or bash infra/scripts/build-devtools.sh)." >&2
    exit 1
  fi
  # Prevent concurrent pnpm 11 auto-installs when launching services in parallel.
  export pnpm_config_verify_deps_before_run="${pnpm_config_verify_deps_before_run:-false}"
}

API_PORT="$(bos_read_env_var "$REPO_ROOT" API_PORT)"
API_PORT="${API_PORT:-3001}"
API_METRICS_PORT="$(bos_read_env_var "$REPO_ROOT" METRICS_PORT)"
API_METRICS_PORT="${API_METRICS_PORT:-9464}"
WORKER_METRICS_PORT=9465

service_ports() {
  case "$1" in
    api) printf '%s\n' "$API_PORT" "$API_METRICS_PORT" ;;
    worker) printf '%s\n' "$WORKER_METRICS_PORT" ;;
    workspace) printf '%s\n' 3000 ;;
    portal) printf '%s\n' 3002 ;;
  esac
}

check_host_ports_free() {
  local svc port busy=0
  for svc in "$@"; do
    while read -r port; do
      [[ -n "$port" ]] || continue
      if bos_port_in_use "$port"; then
        echo "ERROR: port $port (needed by $svc) is already in use on 127.0.0.1." >&2
        if command -v ss >/dev/null; then
          ss -ltnp "sport = :$port" 2>/dev/null | sed -n '2,$p' | sed 's/^/  /' >&2 || true
        fi
        busy=1
      fi
    done < <(service_ports "$svc")
  done
  if [[ "$busy" -eq 1 ]]; then
    echo "Stop the existing process or run 'bash infra/scripts/run-dev.sh stop', then retry." >&2
    exit 1
  fi
}

ensure_core_stack() {
  bos_check_port_conflicts "$PROJECT_NAME" "$WITH_CLAMAV"
  local profiles=(--profile core)
  local wait_timeout=300
  if [[ "$WITH_CLAMAV" -eq 1 ]]; then
    profiles+=(--profile files)
    wait_timeout=600
  fi

  if [[ "$DOCKER_MODE" -eq 0 ]]; then
    bos_caddy_upstream_host_defaults
  fi

  local running_core missing_core=0 svc
  running_core="$(bos_dc "$REPO_ROOT" --profile core ps --status running --services 2>/dev/null || true)"
  for svc in postgres backup-scheduler valkey zitadel-api zitadel-login caddy mailpit; do
    if ! grep -Fxq "$svc" <<< "$running_core"; then
      missing_core=1
      break
    fi
  done

  if [[ "$missing_core" -eq 1 ]]; then
    echo "==> Starting core Docker services..."
    bos_dc "$REPO_ROOT" "${profiles[@]}" up -d --wait --wait-timeout "$wait_timeout"
  elif [[ "$WITH_CLAMAV" -eq 1 ]]; then
    bos_dc "$REPO_ROOT" --profile files up -d --wait --wait-timeout "$wait_timeout"
  fi

  if [[ ! -s "$REPO_ROOT/.dev/caddy-root.crt" ]]; then
    bash "$REPO_ROOT/infra/scripts/export-dev-ca.sh"
  fi
}

ensure_host_caddy_mode() {
  local app_services=(api worker workspace portal gotenberg)
  local running_apps
  running_apps="$(bos_dc "$REPO_ROOT" --profile app ps --status running -q "${app_services[@]}" 2>/dev/null || true)"
  if [[ -n "$running_apps" ]]; then
    echo "Stopping containerized app services so host dev servers own Caddy routes and ports..."
    bos_dc "$REPO_ROOT" --profile app stop "${app_services[@]}" >/dev/null
  fi
  bos_caddy_upstream_host_defaults
  # Compose recreates Caddy only when its upstream env vars changed (e.g. from container mode).
  bos_dc "$REPO_ROOT" --profile core up -d --no-deps --wait --wait-timeout 60 caddy >/dev/null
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
  local svc=${1:-all}
  case "$svc" in
    api | worker)
      if [[ ! -f "$REPO_ROOT/apps/api/dist/main.js" || ! -f "$REPO_ROOT/apps/api/dist/worker.js" ]]; then
        echo "==> Building @bos/api compiled artifacts..."
        pnpm --filter "@bos/api..." build
      fi
      ;;
    workspace)
      if [[ ! -f "$REPO_ROOT/apps/workspace/.next-devtools/BUILD_ID" ]]; then
        echo "==> Building @bos/workspace compiled devtools artifacts (BOS_BUILD_PROFILE=dev)..."
        BOS_BUILD_PROFILE=dev pnpm --filter "@bos/workspace..." build
      fi
      ;;
    portal)
      if [[ ! -f "$REPO_ROOT/apps/portal/.next-devtools/BUILD_ID" ]]; then
        echo "==> Building @bos/portal compiled devtools artifacts (BOS_BUILD_PROFILE=dev)..."
        BOS_BUILD_PROFILE=dev pnpm --filter "@bos/portal..." build
      fi
      ;;
    all)
      if [[ ! -f "$REPO_ROOT/apps/api/dist/main.js" || ! -f "$REPO_ROOT/apps/api/dist/worker.js" || ! -f "$REPO_ROOT/apps/workspace/.next-devtools/BUILD_ID" || ! -f "$REPO_ROOT/apps/portal/.next-devtools/BUILD_ID" ]]; then
        echo "==> Building compiled devtools artifacts (BOS_BUILD_PROFILE=dev)..."
        BOS_BUILD_PROFILE=dev pnpm -r --if-present run build
      fi
      ;;
  esac
}

report_scan_mode() {
  local scan_mode=$1
  if [[ "$scan_mode" != "off" ]]; then
    return 0
  fi
  local configured
  configured="$(bos_read_env_var "$REPO_ROOT" DOCUMENTS_SCAN_MODE)"
  if [[ "$configured" == "clamav" ]]; then
    echo "Warning: ClamAV is not running, but DOCUMENTS_SCAN_MODE=clamav is set in .env; uploads will wait for clamd. Pass --with-clamav or unset DOCUMENTS_SCAN_MODE." >&2
  elif [[ -z "$configured" ]]; then
    echo "note: ClamAV is not running, so host API/worker run with DOCUMENTS_SCAN_MODE=off (pass --with-clamav to enable scanning)."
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
      portal) SERVICE_CMD=(pnpm --filter @bos/portal start:devtools -p 3002 -H 0.0.0.0) ;;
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
  ensure_host_prereqs
  check_host_ports_free "$svc"
  ensure_core_stack
  if [[ "$COMPILED_MODE" -eq 1 ]]; then
    ensure_compiled_built "$svc"
  elif [[ "$svc" == "worker" ]]; then
    ensure_worker_built
  fi
  ensure_host_caddy_mode
  local scan_mode
  scan_mode="$(clamav_scan_setting)"
  if [[ "$svc" == "api" || "$svc" == "worker" ]]; then
    report_scan_mode "$scan_mode"
  fi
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

if [[ "$DOCKER_MODE" -eq 0 ]]; then
  ensure_host_prereqs
  if [[ "$API_METRICS_PORT" == "$WORKER_METRICS_PORT" ]]; then
    echo "ERROR: METRICS_PORT in .env is $API_METRICS_PORT, which collides with the worker metrics port ($WORKER_METRICS_PORT). Set METRICS_PORT=9464 (or another unused port)." >&2
    exit 1
  fi
fi

ensure_core_stack

if [[ "$DOCKER_MODE" -eq 1 ]]; then
  stop_bg_processes >/dev/null 2>&1 || true
  echo "==> Starting containerized apps via infra/scripts/app-up.sh..."
  if ! docker image inspect bos/api:dev >/dev/null 2>&1; then
    echo "Image bos/api:dev not found; building..."
    docker build -f "$REPO_ROOT/apps/api/Dockerfile" -t bos/api:dev "$REPO_ROOT"
  fi
  if ! docker image inspect bos/workspace:dev >/dev/null 2>&1; then
    echo "Image bos/workspace:dev not found; building..."
    docker build --build-arg BOS_BUILD_PROFILE=dev -f "$REPO_ROOT/apps/workspace/Dockerfile" -t bos/workspace:dev "$REPO_ROOT"
  fi
  if ! docker image inspect bos/portal:dev >/dev/null 2>&1; then
    echo "Image bos/portal:dev not found; building..."
    docker build --build-arg BOS_BUILD_PROFILE=dev -f "$REPO_ROOT/apps/portal/Dockerfile" -t bos/portal:dev "$REPO_ROOT"
  fi
  bash "$REPO_ROOT/infra/scripts/app-up.sh"
  echo
  bos_print_urls
  exit 0
fi

# Host mode: stop any running app containers and ensure Caddy forwards to host.docker.internal.
ensure_host_caddy_mode
stop_bg_processes >/dev/null 2>&1 || true
check_host_ports_free api worker workspace portal

if [[ "$COMPILED_MODE" -eq 1 ]]; then
  ensure_compiled_built all
else
  ensure_worker_built
fi

scan_mode="$(clamav_scan_setting)"
report_scan_mode "$scan_mode"

mkdir -p "$PID_DIR" "$LOG_DIR"
# Ensure background subshells do not become process-group leaders before `exec setsid` (so setsid runs in-place).
set +m

start_svc_bg() {
  local svc=$1
  local log="$LOG_DIR/$svc.log"
  local pidf="$PID_DIR/$svc.pid"
  service_cmd "$svc"
  local cmd=("${SERVICE_CMD[@]}")
  (
    export BOS_DEV_REPO_ROOT="$REPO_ROOT"
    bos_load_service_env "$REPO_ROOT" "$svc" "$scan_mode"
    # Launch in its own session so `stop` can terminate child processes cleanly.
    if command -v setsid >/dev/null; then
      exec setsid "${cmd[@]}"
    else
      exec "${cmd[@]}"
    fi
  ) >"$log" 2>&1 < /dev/null &
  local pid=$!
  echo "$pid" > "$pidf"
}

wait_for_bg_services() {
  local deadline=$((SECONDS + 120))
  local pending=() svc pid port
  local -a services=(api worker workspace portal)
  while :; do
    pending=()
    for svc in "${services[@]}"; do
      pid="$(cat "$PID_DIR/$svc.pid" 2>/dev/null || true)"
      if ! pid_is_alive "$pid"; then
        echo "ERROR: $svc exited or failed to start. Last log lines:" >&2
        tail -n 30 "$LOG_DIR/$svc.log" >&2 || true
        stop_bg_processes >/dev/null 2>&1 || true
        return 1
      fi
      while read -r port; do
        [[ -n "$port" ]] || continue
        if ! bos_port_in_use "$port"; then
          pending+=("$svc:$port")
        fi
      done < <(service_ports "$svc")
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

warn_if_caddy_cannot_reach_host() {
  local caddy_id probe_url="http://${API_UPSTREAM:-host.docker.internal:${API_PORT}}/health/live"
  caddy_id="$(docker ps -q \
    --filter "label=com.docker.compose.project=$PROJECT_NAME" \
    --filter "label=com.docker.compose.service=caddy" | head -n 1)"
  [[ -n "$caddy_id" ]] || return 0
  if ! docker exec "$caddy_id" sh -c 'if command -v wget >/dev/null; then wget -q -T 2 -O /dev/null "$1"; elif command -v curl >/dev/null; then curl -sf --max-time 2 -o /dev/null "$1"; fi' _ "$probe_url" 2>/dev/null; then
    echo "Warning: Caddy container could not reach host API at $probe_url (https://*.localhost will return 502)." >&2
    echo "         On Linux with ufw or another default-deny firewall, allow Docker bridge traffic to host ports 3000, $API_PORT, and 3002 (or run with --docker)." >&2
  fi
}

if [[ "$BG_MODE" -eq 1 ]]; then
  for svc in api worker workspace portal; do
    start_svc_bg "$svc"
  done
  if ! wait_for_bg_services; then
    exit 1
  fi
  warn_if_caddy_cannot_reach_host
  echo "All 4 host dev services started in background."
  bos_print_urls
  project_flag=""
  if [[ "$PROJECT_NAME" != "bos" ]]; then
    project_flag=" --project $PROJECT_NAME"
  fi
  echo
  echo "Commands:"
  echo "  Tail logs:   bash infra/scripts/run-dev.sh logs${project_flag}"
  echo "  Status:      bash infra/scripts/run-dev.sh status${project_flag}"
  echo "  Stop apps:   bash infra/scripts/run-dev.sh stop${project_flag}"
  echo "  Stop all:    bash infra/scripts/run-dev.sh stop --stack${project_flag}"
  exit 0
fi

# Foreground mode: launch all 4 with prefixed output and trap Ctrl+C to clean up every child.
pids=()
interrupted=0
# shellcheck disable=SC2317
cleanup_fg() {
  interrupted=1
  trap - INT TERM EXIT
  echo
  echo "Shutting down host dev servers..."
  local pid alive
  for pid in "${pids[@]:-}"; do
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || continue
    kill -- -"$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
  done
  for _ in $(seq 1 20); do
    alive=0
    for pid in "${pids[@]:-}"; do
      [[ "$pid" =~ ^[1-9][0-9]*$ ]] || continue
      if pid_is_alive "$pid" || pgid_is_alive "$pid"; then
        alive=1
        break
      fi
    done
    [[ "$alive" -eq 0 ]] && break
    sleep 0.25
  done
  for pid in "${pids[@]:-}"; do
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || continue
    if pid_is_alive "$pid" || pgid_is_alive "$pid"; then
      kill -9 -- -"$pid" 2>/dev/null || kill -9 "$pid" 2>/dev/null || true
    fi
  done
  wait 2>/dev/null || true
}
trap cleanup_fg INT TERM EXIT

start_svc_fg() {
  local svc=$1
  service_cmd "$svc"
  local cmd=("${SERVICE_CMD[@]}")
  (
    exec > >(trap '' INT; exec sed -u "s/^/[$svc] /") 2>&1
    bos_load_service_env "$REPO_ROOT" "$svc" "$scan_mode"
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
# Omit PID arguments from `wait -n` so Bash 4.3/5.0 (e.g. Ubuntu 20.04 WSL) is supported; `${pids[@]}` are our only children.
wait -n 2>/dev/null || rc=$?
if [[ "$interrupted" -eq 0 ]]; then
  echo "A host dev service exited (status $rc); stopping the rest." >&2
fi
exit "$rc"
