#!/bin/sh
# Full local build: the GUI bundle plus the compiled TUI entry.
#
# Both steps run in the staging dir that build-gui.sh prepares, because the
# hoisted workspace node_modules can belong to another platform (the checkout
# can live on a shared VM mount) and the TUI build needs a local esbuild and
# @opentui/solid. Only dist/ is copied back.
#
#   npm run build:here
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
top=$(git -C "$here" rev-parse --show-toplevel 2>/dev/null || echo "$here")
dev=$(node "$here/scripts/dev-version-flag.mjs" "$top" "$here")
stage="${PROGRESS_BUILD_DIR:-${TMPDIR:-/tmp}/opencode/build/progress-gui}"

PROGRESS_DEV="$dev" sh "$here/scripts/build-gui.sh"
PROGRESS_DEV="$dev" node "$stage/scripts/build-tui.mjs"

mkdir -p "$here/dist"
cp "$stage/dist/tui.js" "$here/dist/tui.js"
echo "built $here/dist/tui.js"
