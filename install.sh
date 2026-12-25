#!/bin/sh
# Wait for the entire command group before running a piped download.
(
set -eu
umask 077

usage() { echo "Usage: sh install.sh pi|opencode|both" >&2; exit 2; }
[ "$#" -eq 1 ] || usage
case "$1" in pi|opencode|both) ;; *) usage ;; esac

require_tool() {
  command -v "$1" >/dev/null 2>&1 || { echo "Install $1 first." >&2; exit 1; }
}

# Run outside the caller's project, with both hosts using their global defaults.
tmp=$(mktemp -d /tmp/context-router.XXXXXXXX)
trap 'rm -rf "$tmp"' 0
trap 'exit 1' HUP INT TERM
cd "$tmp"
if [ "$1" != opencode ]; then require_tool pi; fi
if [ "$1" != pi ]; then require_tool opencode; fi

if [ "$1" != opencode ]; then
  pi install git:github.com/pscyk/context-router </dev/null
fi
if [ "$1" != pi ]; then
  opencode plugin add 'github:pscyk/context-router#main' </dev/null
fi
echo "Context Router installed. Open your agent and run /router status."
)
