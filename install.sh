#!/bin/sh
# Run in a subshell so a truncated curl download cannot start a partial install.
(
set -eu
umask 077

target=${1:-}
usage() { echo "Usage: sh install.sh pi|opencode|both" >&2; exit 2; }
[ "$#" -eq 1 ] || usage
case "$target" in pi|opencode|both) ;; *) usage ;; esac

require_tool() {
  command -v "$1" >/dev/null 2>&1 || { echo "Install $1 first." >&2; exit 1; }
}
[ "$(uname -sm)" = 'Darwin arm64' ] || { echo "Local Laya MLX requires an Apple Silicon Mac." >&2; exit 1; }
for tool in curl tar git uv; do require_tool "$tool"; done
if [ "$target" != opencode ]; then require_tool pi; require_tool node; fi
if [ "$target" != pi ]; then require_tool opencode; fi

tmp=$(mktemp -d "${TMPDIR:-/tmp}/context-router.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
curl -fsSL https://codeload.github.com/pscyk/context-router/tar.gz/refs/heads/main -o "$tmp/router.tgz"
tar -xzf "$tmp/router.tgz" -C "$tmp" --strip-components=1
cd "$tmp"

if [ "$target" != opencode ]; then
  sh setup.sh </dev/null
  pi install git:github.com/pscyk/context-router </dev/null
fi
if [ "$target" != pi ]; then
  sh opencode/setup.sh </dev/null
  opencode plugin add 'github:pscyk/context-router#main' </dev/null
fi
echo "Context Router is ready. Open your agent and run /router status."
)
