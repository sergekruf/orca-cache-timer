#!/bin/sh
# Пересобирает docs/cover.png и docs/screenshot-*.png для страницы плагина в каталоге Orca.
# Панель рисуется на демо-данных src/fixtures.ts, настоящие сессии в картинки не попадают.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
DEMO_HTML="$tmp/panel.html" DEMO_SEARCH_HTML="$tmp/search.html" orca plugin test . --json >/dev/null
python3 scripts/catalog-images.py "$tmp"
chrome="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
shot() { # страница, файл, ширина, высота, масштаб
  "$chrome" --headless=new --hide-scrollbars --force-device-scale-factor="$5" \
    --window-size="$3,$4" --screenshot="docs/$2" "file://$tmp/$1.html" >/dev/null 2>&1
}
shot cover cover.png 1600 1000 1
shot shot-panel screenshot-panel.png 1280 800 2
shot shot-row screenshot-row.png 1280 800 2
shot shot-search screenshot-search.png 1280 800 2
ls -l docs/cover.png docs/screenshot-*.png
