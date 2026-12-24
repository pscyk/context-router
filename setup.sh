#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
for tool in uv pi node; do
  command -v "$tool" >/dev/null || { echo "Missing $tool on PATH" >&2; exit 1; }
done
[ "$(uname -sm)" = 'Darwin arm64' ] || { echo "Apple Silicon macOS is required." >&2; exit 1; }
node -e 'require("node:sqlite")'
home=${1:-${PI_CONTEXT_ROUTER_DIR:-"${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/context-router"}}
case "$home" in /*) ;; *) echo "PI_CONTEXT_ROUTER_DIR must be an absolute path" >&2; exit 1;; esac
mkdir -p "$home"
if [ ! -x "$home/.venv/bin/python" ]; then
  uv venv --python 3.12 "$home/.venv"
fi
python="$home/.venv/bin/python"
uv pip install --python "$python" -r requirements.txt
"$python" setup-model.py "$home/model"
