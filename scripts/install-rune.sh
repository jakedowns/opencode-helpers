#!/bin/sh
# Install the Rune variants: every package's rune/ folder is a complete Rune plugin, so
# installing is a copy into the app's data directory.
#
#   sh scripts/install-rune.sh                  # every package that has a rune/ folder
#   sh scripts/install-rune.sh review-panel     # just these
#
# Rune reads installed plugins at launch and asks to enable each one once, remembering the
# files' SHA-256 — so a changed file asks again. Settings > Extensions > Plugins has Reload.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
data="${RUNE_DATA:-$HOME/Library/Application Support/rune-opencode}"
target="$data/plugins"

list="$*"
if [ -z "$list" ]; then
  list=""
  for dir in "$root"/packages/*/; do
    if [ -d "${dir}rune" ]; then
      list="$list $(basename "${dir%/}")"
    fi
  done
fi

for pkg in $list; do
  src="$root/packages/$pkg/rune"
  if [ ! -d "$src" ]; then
    echo "skip $pkg: no rune/ folder"
    continue
  fi
  id=$(sed -n 's/^id *= *"\(.*\)"/\1/p' "$src/plugin.toml" | head -1)
  if [ -z "$id" ]; then
    echo "skip $pkg: plugin.toml has no id"
    continue
  fi
  mkdir -p "$target/$id"
  # Rune 0.0.0-dev-1391+ runs PsychoScript (init.js); earlier builds ran Luau (init.luau).
  # Copy whichever halves exist so this works across both.
  cp "$src"/plugin.toml "$target/$id/"
  for f in "$src"/*.luau "$src"/*.js; do
    if [ -f "$f" ]; then cp "$f" "$target/$id/"; fi
  done
  if [ -d "$src/locales" ]; then cp -R "$src/locales" "$target/$id/"; fi
  if [ -d "$src/icons" ]; then cp -R "$src/icons" "$target/$id/"; fi
  echo "installed $pkg -> $target/$id"
done

echo "Rune reads them on the next launch; Settings > Extensions > Plugins has Reload."
