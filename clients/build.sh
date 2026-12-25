#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p dist
bun build cli.ts --target=node --outfile=dist/router.mjs
swiftc -parse-as-library Fresh.swift -o dist/fresh
cp install.sh README.md dist/
cp ../worker.py ../requirements.txt ../model.sha256 ../setup-model.py dist/
mkdir -p dist/plugins
cp -R plugins/codex plugins/antigravity dist/plugins/
