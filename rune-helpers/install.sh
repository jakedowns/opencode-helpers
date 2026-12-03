#!/bin/sh
# Install the standalone Rune helpers under rune-helpers/.
#
#   sh rune-helpers/install.sh                 # every helper
#   sh rune-helpers/install.sh example-tree    # just these
set -eu
here=$(cd "$(dirname "$0")" && pwd)
target="${RUNE_DATA:-$HOME/Library/Application Support/rune-opencode}/plugins"
list="$*"

for toml in "$here"/*/plugin.toml; do
    [ -f "$toml" ] || continue
    dir=$(dirname "$toml")
    name=$(basename "$dir")
    if [ -n "$list" ]; then
        case " $list " in
            *" $name "*) ;;
            *) continue ;;
        esac
    fi
    id=$(sed -n 's/^id *= *"\(.*\)"/\1/p' "$toml" | head -1)
    if [ -z "$id" ]; then
        echo "skip $name: plugin.toml has no id"
        continue
    fi
    mkdir -p "$target/$id"
    cp "$toml" "$target/$id/"
    for f in "$dir"/*.js; do
        if [ -f "$f" ]; then cp "$f" "$target/$id/"; fi
    done
    echo "installed $name -> $target/$id"
done

echo "Rune reads them on the next launch; Settings > Extensions > Plugins has Reload."
