# AGENTS.md — opencode-helpers

One repo, two desktop plugin runtimes: the Electron **OpenCode** desktop (`src/`, TS + Solid)
and **Rune**, the Rust app (`rune/`, Luau). Plus three helper packages published to npm.

## Commands

```sh
npm install                 # root; workspaces = packages/*
npm test                    # only nudge-core, nudge-opencode, theme-picker have tests
npm run typecheck           # only nudge-core + nudge-opencode (tsc -b)
```

**`npm run build` does not work on this machine.** The root `node_modules` was installed on a
Linux VM and has no `@esbuild/darwin-*`, so vite aborts. Use a package's local script instead:

```sh
sh packages/<pkg>/scripts/build-here.sh     # copies to $TMPDIR/<pkg>-build, installs for this
                                            # platform, builds, copies dist/ back
cd "${TMPDIR:-/tmp}/<pkg>-build" && npx tsc --noEmit -p tsconfig.json   # same trick for types
```

Packages **without** `build-here.sh` (`opencode-mymacros`, `opencode-search`, `nudge-opencode`)
have no local build path; copy that script from a sibling if you need one.

## Electron GUI plugins

- Export `./gui-experimental` → `dist/gui-experimental.cjs`, built by `@opencode/plugin/gui/vite`
  (`gui({ entry, outFile })` in `vite.config.ts`). That plugin externalises what the app provides
  (`solid-js`, `effect`, `@opencode/plugin/gui`, `…/file`, `…/review`, `…/browser`,
  `@opencode/client*`) and **fails the build** if any other `solid-js`/`effect`/`@opencode/`
  module would be bundled. Never add one.
- `dist/` is gitignored, but most packages track their bundle because the app loads it straight
  from this checkout. A new GUI package needs `git add -f packages/<pkg>/dist/gui-experimental.cjs`.
- The plugin's main-process half is `src/main.ts`, passed as `main: Plugin.MainSetup` to the same
  `Plugin.define({…})`; the window reaches it with `ctx.main(Ipc)`. An Ipc id must sit under the
  plugin's id — for GUI-only packages that is the **package name** (`@jakedowns/opencode-x.y`).
- `packages/audio-tool` must keep **no `exports` map**: OpenCode finds its `index.ts` / `tui.js` /
  `rpc.ts` / `gui-experimental.cjs` by filename, and an exports map hides them.

## Running a plugin locally

Plugins are registered in `~/.config/opencode/opencode.jsonc` (`plugins` array) by **absolute
path**, not npm. Changes to plugin *code* need a rebuild plus a window reload (⌘R). A new config
entry needs `opencode service restart` — the service reads the plugin list at startup, and
`opencode reload` does not add plugin code.

## Progress tool

`packages/progress-tool` (the OpenCode plugin) and `packages/progress-tool-mcp` (the `progress`/`list`
MCP server + `progress-relay`/`progress-emit`) were imported from the now-archived
`jakedowns/progress-tool` repo. Published names and versions are unchanged — only the source moved.
Both are npm workspaces, so the plugin's `@jakedowns/progress-tool-mcp` dependency links to the
local copy once `npm install` has run.

- The plugin's own package root is what the old repo called `plugin/`: `src/`, `dist/`, `test/`,
  `skills/` live there. `docs/`, `demo/`, `screenshots/`, `launch-gui.sh` and
  `progress-gui-server.js` came from the old repo root.
- Its test suite resolves esbuild through `require.resolve`, not `./node_modules/.bin`.
- Builds stage into `$TMPDIR/opencode/build/progress-gui`; `npm run build:here` is the one that works
  on this machine (root `node_modules` is Linux-only).
- `dist/gui-experimental.cjs` and `dist/tui.js` are committed even though the root .gitignore covers
  `dist/`: `git add -f packages/progress-tool/dist/...`.
- Release tags are `progress-tool@<version>` and `progress-tool-mcp@<version>`; the `-dev` suffix in
  the bundles comes from `scripts/dev-version-flag.mjs` matching that tag.

## Rune variants

Rune does **not** load `gui-experimental` at all ([opencode-rune#1633]); its plugins are Luau
folders. A package that ships both keeps the Rune half in `rune/`:

```sh
sh scripts/install-rune.sh [pkg ...]   # copies rune/ into ~/Library/Application Support/rune-opencode/plugins/<id>
```

- Ids come from `rune/plugin.toml` and must **not** collide with a built-in (`review`, `terminal`,
  `file`, …). Ours are `jakedowns-*`.
- Rune asks to enable each plugin and remembers the files' SHA-256, so every edit asks again.
  `opencode-desktop --plugin-index` shows what loaded and what it contributed.
- Check with `luau-compile --binary <file>`; `luau-analyze --mode=strict` works only on modules
  that avoid host globals (`ui.*`, `require("@opencode/*")`). The host's types live in the
  opencode-rune repo (`plugins/opencode.d.luau`), not here.
- Add `"rune"` to the package's `package.json` `files` array.
- The API map, per-package status and the host gaps (no `Theme:Set`, no panel-menu listing, no
  `Http` redirect control, no `file:` images) are in `docs/rune-variants.md`.

## Releasing

Releases are tag-driven (`nudge-core@1.2.3`) through `.github/workflows/release.yml`, which
publishes only the npm packages; the panel packages are private and local-only. See
`docs/publishing.md`. Do not tag or publish without the maintainer asking.

`.dev/` holds runtime state (audio pairing lock/log); it is gitignored — never commit it.
