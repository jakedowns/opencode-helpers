# AGENTS.md — opencode-helpers

One repo, two desktop plugin runtimes: the Electron **OpenCode** desktop (`src/`, TS + Solid)
and **Rune**, the Rust app (`rune/`, CommonJS JavaScript via PsychoScript). Plus three helper packages published to npm.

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

Rune does **not** load `gui-experimental` at all ([opencode-rune#1633]); its plugins are folders
of CommonJS JavaScript ("PsychoScript") plus a `plugin.toml`. App `dev-528` / CLI `dev-1391`
dropped the Luau host entirely — `init.luau` no longer loads, and the `.luau` files that remain
are pre-port reference only. Porting guide: `docs/rune-psychoscript.md`. Contract-1.15 API, type
stubs and shipped JS examples: `docs/psychoscript/`.

```sh
sh scripts/install-rune.sh [pkg ...]   # copies rune/ into ~/Library/Application Support/rune-opencode/plugins/<id>
```

- `rune/` holds `plugin.toml` (`contract = "1.15"`), `init.js` (window half,
  `module.exports = plugin.defineWindow((ctx) => { … })`), an optional `app.js`, and local modules.
  `require("./x")` is extensionless; `@opencode/plugin`, `@opencode/ui` and `@rune/signal` come from the host.
- Ids come from `rune/plugin.toml` and must **not** collide with a built-in (`review`, `terminal`,
  `file`, …). Ours are `jakedowns-*`, and the id often differs from the package name
  (`review-panel` → `jakedowns-inbox`, `session-inspector` → `jakedowns-capabilities`).
- Rune asks to enable each plugin and remembers the files' SHA-256, so every edit asks again.
  Check loading without opening the UI:
  `"/Applications/OpenCode (Rune).app/Contents/MacOS/opencode-desktop" --plugin-index` —
  `Waiting for your OK` is healthy; `Failed` with `the script has no init.js` means that plugin
  is still Luau.
- Typecheck with `node node_modules/typescript/lib/tsc.js` (the `.bin/tsc` shim is broken here):
  `allowJs`, `checkJs`, `strict`, `skipLibCheck`, `"lib": ["ES2022"]`, `"types": []`, against
  `docs/psychoscript/types/{plugin,ui}.d.ts` + `opencode.d.ts`.
- Add `"rune"` to the package's `package.json` `files` array.
- `docs/rune-variants.md` keeps the Luau-era API map and host gaps; its syntax and contract claims
  are historical — defer to `docs/rune-psychoscript.md`.

## Package commit sweep

Trigger: the user says **"do a package commit sweep"** (or "commit sweep", "sweep the packages").
Then run this flow; do not improvise a single mega-commit.

1. **Sweep.** `git status --porcelain` + `git diff --stat`, then bucket every dirty path by
   package: `packages/<pkg>/…` → that package, `docs/`, `scripts/`, root `README.md`,
   `package.json`, `package-lock.json`, `.gitignore` → repo-level (crosses boundaries).
2. **Grill.** Before committing anything, ask the user what to **skip** and what to **include** —
   per package, not in aggregate. Call out anything suspicious: large `dist/` bundles, files that
   look unrelated to the package's state, deleted files, `.dev/` or other runtime state, and any
   package where the change set mixes unrelated work. Wait for the answer; never sweep on a guess.
3. **Commit per package.** One commit per package, message scoped
   `<type>(<slug>): …` where `<slug>` is the package directory name without `opencode-`/`-panel`
   padding (`progress-tool`, `media-panel`, `nudge-core`, …). Stage only that package's paths
   (`git add -A -- packages/<pkg>`), verify with `git diff --cached --name-only` that **no path
   outside the package** is staged, then commit.
4. **Keep boundaries.** Do not mix two packages in one commit, and do not fold repo-level files
   into a package commit. Repo-level changes get their own `chore(repo):` commit — and only after
   the user confirms, since a root `package.json`/lockfile edit usually belongs with the package
   bump that caused it; in that case ask which commit it should ride in.

Tracked-but-gitignored bundles (`dist/gui-experimental.cjs`, `dist/tui.js`) need `git add -f`;
see *Electron GUI plugins* above. Report the resulting commit list per package when done.

## Releasing

Releases are tag-driven (`nudge-core@1.2.3`) through `.github/workflows/release.yml`, which
publishes only the npm packages; the panel packages are private and local-only. See
`docs/publishing.md`. Do not tag or publish without the maintainer asking.

`.dev/` holds runtime state (audio pairing lock/log); it is gitignored — never commit it.
