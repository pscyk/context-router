#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
# Source checkout and built plugin both use this installer.
if [ ! -f worker.py ] && [ -f ../worker.py ] && [ -f ../setup-model.py ]; then cd ..; fi
[ -f worker.py ] && [ -f requirements.txt ] && [ -f setup-model.py ] || { echo "Missing router assets." >&2; exit 1; }
[ "$(uname -sm)" = "Darwin arm64" ] || { echo "English Laya MLX requires an Apple Silicon Mac." >&2; exit 1; }
command -v uv >/dev/null || { echo "Install uv first." >&2; exit 1; }
data=${1:-${OPENCODE_CONTEXT_ROUTER_DIR:-"${XDG_DATA_HOME:-$HOME/.local/share}/opencode/context-router"}}
case "$data" in /*) ;; *) echo "Use an absolute directory for OpenCode router data." >&2; exit 1 ;; esac
mkdir -p "$data"
if [ ! -x "$data/.venv/bin/python" ]; then uv venv --python 3.12 "$data/.venv"; fi
uv pip install --python "$data/.venv/bin/python" -r requirements.txt
if [ -z "${PI_LAYA_MODEL_SOURCE:-}" ] && [ -f "$HOME/.pi/agent/context-router/model/model.safetensors" ]; then
  export PI_LAYA_MODEL_SOURCE="$HOME/.pi/agent/context-router/model"
fi
"$data/.venv/bin/python" setup-model.py "$data/model"
