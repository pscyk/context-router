#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
root="$HOME/.local/share/context-router"
bin="$HOME/.local/bin"
for tool in uv node codex agy; do
  command -v "$tool" >/dev/null || { echo "Missing $tool on PATH" >&2; exit 1; }
done
for path in "$root" "$bin/agy-router" "$bin/codex-router"; do
  if [ -e "$path" ] || [ -L "$path" ]; then echo "An installation exists at $path" >&2; exit 1; fi
done
test -f router.mjs && test -x fresh && test -f plugins/codex/.agents/plugins/marketplace.json || { echo 'Run clients/build.sh first.' >&2; exit 1; }
mkdir -p "$bin" "$root"
cp -R plugins fresh router.mjs worker.py requirements.txt setup-model.py model.sha256 README.md "$root/"
uv venv --python 3.12 "$root/.venv"
uv pip install --python "$root/.venv/bin/python" -r requirements.txt
if [ -z "${PI_LAYA_MODEL_SOURCE:-}" ] && [ -f "$HOME/.pi/agent/context-router/model/model.safetensors" ]; then
  export PI_LAYA_MODEL_SOURCE="$HOME/.pi/agent/context-router/model"
fi
"$root/.venv/bin/python" setup-model.py "$root/model"
for host in codex agy; do
  printf '%s\n' '#!/bin/sh' "exec node \"\$HOME/.local/share/context-router/router.mjs\" $host \"\$@\"" > "$bin/$host-router"
  chmod 700 "$bin/$host-router"
  "$bin/$host-router" --doctor
done
agy plugin validate "$root/plugins/antigravity/context-router" --strict --json
codex plugin marketplace add "$root/plugins/codex" --json
codex plugin add context-router@context-router-local --json
agy plugin install "$root/plugins/antigravity/context-router"
