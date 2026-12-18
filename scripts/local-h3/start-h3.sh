#!/usr/bin/env bash
# OpenTV Local MiniMax H3 Launcher (macOS & Linux)
#
# Starts the installed local MiniMax H3 runtime (FreeVideo, ComfyUI, or h3.c),
# waits up to 45s for health readiness, and auto-registers it in OpenTV.
#
# Upstream license notes:
# - FlashML-org/FreeVideo: Apache-2.0 (https://github.com/FlashML-org/FreeVideo)
# - MiniMax-H3 weights: subject to upstream MiniMax model license
# - antirez/h3.c: open-source C inference engine (https://github.com/antirez/h3.c)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MIRROR="default"
ENGINE="auto"
INSTALL_DIR="${HOME}/.opentv/local-h3"
PORT="8188"
WAIT_SECONDS=45

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mirror)
      MIRROR="${2:-default}"
      shift 2
      ;;
    --engine)
      ENGINE="${2:-auto}"
      shift 2
      ;;
    --dir)
      INSTALL_DIR="${2:-$INSTALL_DIR}"
      shift 2
      ;;
    --port)
      PORT="${2:-8188}"
      shift 2
      ;;
    -h|--help)
      echo "Usage: bash scripts/local-h3/start-h3.sh [--mirror default|cn] [--engine auto|freevideo|comfyui|h3c|h3-ncnn] [--dir ~/.opentv/local-h3] [--port 8188]"
      exit 0
      ;;
    *)
      echo "[start-h3] Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

DISPLAY_NAME="$(node -p 'require(process.argv[1]).brand.displayName' "$SCRIPT_DIR/../../shared/brand.json")"
log() {
  printf '[start-h3] %s\n' "$*"
}

print_ready_banner() {
  local eng="$1"
  local ep="$2"
  echo ""
  echo "============================================================"
  echo "  Local MiniMax H3 is ready for ${DISPLAY_NAME}!"
  echo "  Engine   : ${eng}"
  echo "  Endpoint : ${ep}"
  echo "  Models   : local/minimax-h3-fl2va, local/minimax-h3-ref2va"
  echo "============================================================"
  echo ""
}

if [[ "$MIRROR" == "cn" ]]; then
  export HF_ENDPOINT="https://hf-mirror.com"
  log "Domestic mirror enabled: HF_ENDPOINT=${HF_ENDPOINT}"
fi

LOG_DIR="${HOME}/.opentv/logs"
mkdir -p "$LOG_DIR"
ENGINE_LOG="${LOG_DIR}/local-h3-engine.log"

check_http_ready() {
  local url="$1"
  curl -fsS --max-time 2 "$url" >/dev/null 2>&1
}

# 1. If a compatible HTTP service is already running, register & exit cleanly
if check_http_ready "http://127.0.0.1:${PORT}/system_stats"; then
  DETECTED_ENGINE="$ENGINE"
  if [[ "$DETECTED_ENGINE" == "auto" ]]; then
    if [[ -d "${INSTALL_DIR}/FreeVideo" || -d "/Applications/FreeVideo.app" || -d "${HOME}/Applications/FreeVideo.app" ]]; then
      DETECTED_ENGINE="freevideo"
    else
      DETECTED_ENGINE="comfyui"
    fi
  fi
  log "Local server already responding on http://127.0.0.1:${PORT}"
  node "$SCRIPT_DIR/register-h3.mjs" --base-url "http://127.0.0.1:${PORT}" --engine "$DETECTED_ENGINE"
  print_ready_banner "$DETECTED_ENGINE" "http://127.0.0.1:${PORT}"
  exit 0
fi

if [[ "$ENGINE" == "auto" || "$ENGINE" == "sglang" ]]; then
  for sg_port in 30000 8000; do
    if check_http_ready "http://127.0.0.1:${sg_port}/v1/models"; then
      log "Detected running SGLang/OpenAI video server on port ${sg_port}"
      node "$SCRIPT_DIR/register-h3.mjs" --base-url "http://127.0.0.1:${sg_port}" --engine sglang
      print_ready_banner "sglang" "http://127.0.0.1:${sg_port}"
      exit 0
    fi
  done
fi

# 2. Check h3.c CLI path (pure headless Metal binary on macOS — no third-party GUI app)
PLATFORM="$(uname -s)"
H3C_BIN=""
for candidate in "${INSTALL_DIR}/h3.c/h3" "${HOME}/h3.c/h3" "$(command -v h3 2>/dev/null || true)"; do
  if [[ -n "$candidate" && -x "$candidate" ]]; then
    H3C_BIN="$candidate"
    break
  fi
done

if [[ "$ENGINE" == "h3-ncnn" ]]; then
  exec bash "$SCRIPT_DIR/setup-h3.sh" --engine h3-ncnn --mirror "$MIRROR" --dir "$INSTALL_DIR" --port "$PORT"
fi

if [[ "$ENGINE" == "h3c" ]] || [[ "$ENGINE" == "auto" && "$PLATFORM" == "Darwin" ]] || [[ "$ENGINE" == "auto" && -n "$H3C_BIN" && ! -d "${INSTALL_DIR}/FreeVideo" ]]; then
  exec bash "$SCRIPT_DIR/setup-h3.sh" --engine h3c --mirror "$MIRROR" --dir "$INSTALL_DIR" --port "$PORT"
fi

# 3. Launch installed FreeVideo or ComfyUI server (Linux headless)
LAUNCHED_ENGINE="freevideo"

launch_python_server() {
  local workdir="$1"
  local py_bin="python3"
  if [[ -x "${workdir}/.venv/bin/python" ]]; then
    py_bin="${workdir}/.venv/bin/python"
  elif [[ -x "${workdir}/venv/bin/python" ]]; then
    py_bin="${workdir}/venv/bin/python"
  fi

  if [[ -x "${workdir}/start.sh" ]]; then
    (cd "$workdir" && nohup bash ./start.sh >>"$ENGINE_LOG" 2>&1 &)
  elif [[ -f "${workdir}/main.py" ]]; then
    (cd "$workdir" && nohup "$py_bin" main.py --listen 127.0.0.1 --port "$PORT" >>"$ENGINE_LOG" 2>&1 &)
  else
    return 1
  fi
}

if [[ "$ENGINE" == "comfyui" ]]; then
  LAUNCHED_ENGINE="comfyui"
  COMFY_DIR=""
  for c in "${INSTALL_DIR}/ComfyUI" "${HOME}/ComfyUI" "${HOME}/Desktop/ComfyUI"; do
    if [[ -d "$c" ]]; then
      COMFY_DIR="$c"
      break
    fi
  done
  if [[ -z "$COMFY_DIR" ]]; then
    echo "[start-h3] ComfyUI directory not found. Start your ComfyUI server on port ${PORT} and re-run." >&2
    exit 1
  fi
  log "Starting ComfyUI from ${COMFY_DIR} (logs: ${ENGINE_LOG})..."
  launch_python_server "$COMFY_DIR"
elif [[ "$PLATFORM" == "Darwin" && ( -d "/Applications/FreeVideo.app" || -d "${HOME}/Applications/FreeVideo.app" || -d "${INSTALL_DIR}/FreeVideo.app" ) ]]; then
  LAUNCHED_ENGINE="freevideo"
  APP_PATH="/Applications/FreeVideo.app"
  [[ -d "${HOME}/Applications/FreeVideo.app" ]] && APP_PATH="${HOME}/Applications/FreeVideo.app"
  [[ -d "${INSTALL_DIR}/FreeVideo.app" ]] && APP_PATH="${INSTALL_DIR}/FreeVideo.app"
  log "Launching ${APP_PATH}..."
  open "$APP_PATH"
elif [[ -d "${INSTALL_DIR}/FreeVideo" ]]; then
  LAUNCHED_ENGINE="freevideo"
  log "Starting FreeVideo from ${INSTALL_DIR}/FreeVideo (logs: ${ENGINE_LOG})..."
  launch_python_server "${INSTALL_DIR}/FreeVideo"
else
  log "No local MiniMax H3 runtime installed yet. Running setup-h3.sh first..."
  bash "$SCRIPT_DIR/setup-h3.sh" --mirror "$MIRROR" --engine "$ENGINE" --dir "$INSTALL_DIR" --port "$PORT"
  if [[ "$PLATFORM" == "Darwin" && -d "/Applications/FreeVideo.app" ]]; then
    open "/Applications/FreeVideo.app"
  elif [[ "$PLATFORM" == "Darwin" && -d "${HOME}/Applications/FreeVideo.app" ]]; then
    open "${HOME}/Applications/FreeVideo.app"
  elif [[ -d "${INSTALL_DIR}/FreeVideo" ]]; then
    launch_python_server "${INSTALL_DIR}/FreeVideo"
  fi
fi

# 4. Poll health endpoint up to 45s
log "Waiting up to ${WAIT_SECONDS}s for http://127.0.0.1:${PORT}/system_stats ..."
READY=0
for ((i = 1; i <= WAIT_SECONDS; i++)); do
  if check_http_ready "http://127.0.0.1:${PORT}/system_stats"; then
    READY=1
    break
  fi
  sleep 1
done

# 5. Register provider regardless so OpenTV knows the configured endpoint
node "$SCRIPT_DIR/register-h3.mjs" --base-url "http://127.0.0.1:${PORT}" --engine "$LAUNCHED_ENGINE"

if [[ "$READY" -eq 1 ]]; then
  print_ready_banner "$LAUNCHED_ENGINE" "http://127.0.0.1:${PORT}"
  exit 0
fi

log "Timed out waiting ${WAIT_SECONDS}s for port ${PORT}. The engine may still be downloading weights or warming up."
log "Check logs at: ${ENGINE_LOG}"
exit 1
