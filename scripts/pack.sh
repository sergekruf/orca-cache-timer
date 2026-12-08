#!/bin/sh
# Собирает dist/orca-cache-timer-<version>.zip: только то, что нужно для `orca plugin install`.
set -eu
cd "$(dirname "$0")/.."
version=$(node -p "require('./orca-plugin.json').version")
name="orca-cache-timer-$version"
stage="dist/$name"
rm -rf "$stage" "dist/$name.zip"
mkdir -p "$stage/src" "$stage/docs"
cp orca-plugin.json README.md LICENSE "$stage/"
cp docs/panel.png "$stage/docs/"
for file in src/*.ts; do
  case "$file" in *.test.ts | src/fixtures.ts) continue ;; esac
  cp "$file" "$stage/src/"
done
(cd dist && zip -qrX "$name.zip" "$name")
rm -rf "$stage"
echo "dist/$name.zip"
