#!/bin/sh
# Build the GUI plugin on this machine.
#
# The workspace's node_modules came from the Linux VM (only linux rollup/esbuild
# binaries), so `vite` can't run in place here. This copies the package to a
# temp dir, installs for this platform, builds, and copies dist/ back.
#
#   npm run build:here
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
tmp="${TMPDIR:-/tmp}/rune-test-build"
rm -rf "$tmp"
mkdir -p "$tmp"
cp -R "$here/package.json" "$here/vite.config.ts" "$here/src" "$tmp/"
# The package's tsconfig extends ../../tsconfig.base.json, which isn't in the temp dir.
cat > "$tmp/tsconfig.json" <<'JSON'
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
    "types": ["node", "vite/client"]
  },
  "include": ["src/**/*.ts", "src/**/*.tsx"]
}
JSON
cd "$tmp"
npm install --no-audit --no-fund --loglevel=error
npx vite build
rm -rf "$here/dist"
cp -R "$tmp/dist" "$here/dist"
echo "built $here/dist/gui-experimental.cjs"
