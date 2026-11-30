#!/usr/bin/env bash
# Start the whole Otto web app: MongoDB, the backend (Express, port 4000)
# and the frontend (Vite dev server, port 5173).
#
# Usage:   ./start.sh            start everything
#          ./start.sh --no-install   skip the npm install check
#
# Press Ctrl+C to stop the backend and frontend. MongoDB keeps running
# in the background so your data stays available (stop it with
# `docker stop otto-mongo`, or kill the mongod process if run natively).

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/web_app/backend"
FRONTEND_DIR="$ROOT_DIR/web_app/frontend"
LOG_DIR="$ROOT_DIR/.logs"

MONGO_PORT="${MONGO_PORT:-27017}"
MONGO_CONTAINER="${MONGO_CONTAINER:-otto-mongo}"
MONGO_IMAGE="${MONGO_IMAGE:-mongo:7}"
MONGO_DATA_DIR="${MONGO_DATA_DIR:-$ROOT_DIR/database/mongo}"

INSTALL=1
[[ "${1:-}" == "--no-install" ]] && INSTALL=0

mkdir -p "$LOG_DIR"

log()  { printf '\033[1;34m[start]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[start]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[start]\033[0m %s\n' "$*" >&2; exit 1; }

port_open() {
  # Returns 0 if something is listening on localhost:$1
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null && exec 3>&- 3<&-
}

wait_for_port() {
  local port=$1 name=$2 tries=${3:-30}
  for ((i = 0; i < tries; i++)); do
    port_open "$port" && return 0
    sleep 1
  done
  die "$name did not come up on port $port (see $LOG_DIR)"
}

# ---------------------------------------------------------------- checks
command -v node >/dev/null || die "node is not installed"
command -v npm  >/dev/null || die "npm is not installed"
[[ -f "$ROOT_DIR/.env" ]] || warn "No .env at repo root — agents will have no API keys."

# ---------------------------------------------------------------- MongoDB
start_mongo() {
  if port_open "$MONGO_PORT"; then
    log "MongoDB already running on port $MONGO_PORT"
    return
  fi

  if command -v docker >/dev/null && docker info >/dev/null 2>&1; then
    if docker ps -a --format '{{.Names}}' | grep -qx "$MONGO_CONTAINER"; then
      log "Starting existing MongoDB container '$MONGO_CONTAINER'"
      docker start "$MONGO_CONTAINER" >/dev/null
    else
      log "Creating MongoDB container '$MONGO_CONTAINER' ($MONGO_IMAGE)"
      docker run -d --name "$MONGO_CONTAINER" \
        -p "$MONGO_PORT:27017" \
        -v otto-mongo-data:/data/db \
        "$MONGO_IMAGE" >/dev/null
    fi
  elif command -v mongod >/dev/null; then
    log "Starting local mongod (data in $MONGO_DATA_DIR)"
    mkdir -p "$MONGO_DATA_DIR"
    mongod --dbpath "$MONGO_DATA_DIR" --port "$MONGO_PORT" --bind_ip 127.0.0.1 \
      --fork --logpath "$LOG_DIR/mongod.log" >/dev/null
  else
    die "MongoDB is not running and neither docker nor mongod is available."
  fi

  wait_for_port "$MONGO_PORT" "MongoDB"
  log "MongoDB is up on port $MONGO_PORT"
}

# ---------------------------------------------------------------- deps
install_deps() {
  local dir=$1
  if [[ ! -d "$dir/node_modules" ]]; then
    log "Installing dependencies in ${dir#$ROOT_DIR/}"
    (cd "$dir" && npm install)
  fi
}

# ---------------------------------------------------------------- run
PIDS=()
cleanup() {
  log "Stopping backend and frontend..."
  for pid in "${PIDS[@]}"; do
    # kill the whole process group so tsx/vite children die too
    kill -- "-$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
  log "Stopped. (MongoDB left running.)"
}
trap cleanup EXIT INT TERM

start_mongo

if (( INSTALL )); then
  install_deps "$ROOT_DIR"       # backend imports the agents/ package
  install_deps "$BACKEND_DIR"
  install_deps "$FRONTEND_DIR"
fi

log "Starting backend  -> http://localhost:${PORT:-4000}  (log: .logs/backend.log)"
setsid bash -c "cd '$BACKEND_DIR' && exec npm run dev" > >(tee "$LOG_DIR/backend.log" | sed 's/^/[backend]  /') 2>&1 &
PIDS+=($!)

wait_for_port "${PORT:-4000}" "Backend" 60

log "Starting frontend -> http://localhost:5173  (log: .logs/frontend.log)"
setsid bash -c "cd '$FRONTEND_DIR' && exec npm run dev" > >(tee "$LOG_DIR/frontend.log" | sed 's/^/[frontend] /') 2>&1 &
PIDS+=($!)

log "All services started. Press Ctrl+C to stop."
wait -n "${PIDS[@]}" || true
warn "A service exited — shutting down the others."
