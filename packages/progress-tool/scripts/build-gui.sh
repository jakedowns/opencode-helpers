#!/usr/bin/env bash
# Build the desktop GUI bundle.
#
# Builds happen in a local staging dir: the monorepo's node_modules may be
# hoisted and/or installed for another platform, and Vite needs native
# rollup/esbuild binaries for *this* machine. Sources are copied to $STAGE,
# dependencies are installed there once (and reused while package.json is
# unchanged), and only the finished bundle is copied back.
#
# Usage: scripts/build-gui.sh
#   PROGRESS_BUILD_DIR  staging dir (default: ${TMPDIR:-/tmp}/opencode/build/progress-gui)
set -euo pipefail

PKG=$(cd "$(dirname "$0")/.." && pwd)
STAGE="${PROGRESS_BUILD_DIR:-${TMPDIR:-/tmp}/opencode/build/progress-gui}"

# Release builds are the ones tagged `progress-tool@<version>`;
# PROGRESS_DEV=1/0 overrides detection (see scripts/dev-version-flag.mjs).
REPO_ROOT=$(git -C "$PKG" rev-parse --show-toplevel 2>/dev/null || echo "$PKG")
DEV_FLAG=$(node "$PKG/scripts/dev-version-flag.mjs" "$REPO_ROOT" "$PKG")
export PROGRESS_DEV="$DEV_FLAG"
echo "GUI build version suffix: $( [ "$DEV_FLAG" = "1" ] && echo dev || echo release )"

mkdir -p "$STAGE"
rsync -a --delete \
  --exclude node_modules \
  --exclude dist \
  "$PKG/" "$STAGE/"

# The package tsconfig extends ../../tsconfig.base.json, which isn't staged.
cat > "$STAGE/tsconfig.json" <<'JSON'
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "jsx": "preserve",
    "jsxImportSource": "solid-js",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "strict": true,
    "skipLibCheck": true,
    "noEmit": true,
    "types": ["vite/client"]
  },
  "include": ["src/**/*.ts", "src/**/*.tsx"]
}
JSON

if [ ! -d "$STAGE/node_modules" ] || [ "$STAGE/package.json" -nt "$STAGE/node_modules" ]; then
  ( cd "$STAGE" && npm install --no-audit --no-fund --loglevel=error )
fi

( cd "$STAGE" && npx vite build )

mkdir -p "$PKG/dist"
cp "$STAGE/dist/gui-experimental.cjs" "$PKG/dist/gui-experimental.cjs"
echo "copied dist/gui-experimental.cjs back to $PKG/dist"
