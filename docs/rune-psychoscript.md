# Porting Rune plugins from Luau to PsychoScript

Rune **0.0.0-dev-1391** (app `dev-528`) replaced its Luau plugin host with
**PsychoScript**, a confined CommonJS JavaScript engine. The binary contains no Luau
interpreter at all, so every old `init.luau` plugin fails to load with:

```text
plugin: jakedowns-progress 1.0.0 (contract 1.0, Installed, Failed)
error: jakedowns-progress: the script has no init.js
```

This is not a permissions, trust or hashing problem. `plugin_trust` rows persist across
restarts; the plugins simply cannot be executed. `packages/theme-picker` is the reference
port — read `packages/theme-picker/rune/init.js` before writing a new one.

## Reference material

`docs/psychoscript/` holds the contract material, generated straight from the app:

| path | what it is |
|---|---|
| `api.md` | the full contract **1.15** API — contexts, contributions, every service |
| `writing-a-plugin.md` | folder layout, `plugin.toml` fields, `entry` default |
| `types/plugin.d.ts`, `types/ui.d.ts` | exact shapes for ctx and the ui builders |
| `opencode.d.ts` | ambient types (UiNode, prop interfaces, globals) |
| `plugin.schema.json` | manifest schema |
| `examples/` | six shipped JS plugins (context, sources, file, review, btw, goal) — house style |

Regenerate the types from any installed Rune build:

```sh
"/Applications/OpenCode (Rune).app/Contents/MacOS/opencode-desktop" \
  --write-plugin-types /tmp/ps-types
```

## Layout

```text
packages/<pkg>/rune/
  plugin.toml      id, name, version, contract = "1.15", description
  init.js          the window half  -> module.exports = plugin.defineWindow((ctx) => { ... })
  app.js           optional app half, before any window
  *.js             local modules, required relatively
```

Keep the `.luau` files until the port is verified; the installer copies both extensions.

## Translation table

| Luau | PsychoScript |
|---|---|
| `require("@opencode/plugin")` | same |
| `require("@opencode/ui")` | same module name, same `ui.*` builder names |
| `require("@self/x")` | `require("./x")` — extensionless, as every shipped example does |
| `local M = require(...)` | `const M = require(...)` |
| `return plugin.defineWindow(function(ctx) ... end)` | `module.exports = plugin.defineWindow((ctx) => { ... });` |
| `ctx:GetService("Layout")` | `ctx.GetService("Layout")` |
| `ctx:AddPanel{...}` / `AddCommand` / `AddTheme` | `ctx.AddPanel({...})` — table literal becomes an object, `:f` becomes `.f` |
| `function(a, b) ... end` | `(a, b) => { ... }` |
| `table.freeze(t)` | `Object.freeze(t)` |
| `table.insert(t, x)` | `t.push(x)` |
| `#t` | `t.length` |
| `a .. b` | `a + b` |
| `for _, v in ipairs(t) do` | `for (const v of t) {` |
| `for k, v in pairs(t) do` | `for (const [k, v] of Object.entries(t)) {` |
| `tostring(x)` | `String(x)` |
| `type X = {...}` | delete it, or `/** @typedef {{...}} X */` for JSDoc |
| `--!strict`, `--` comments | `//` comments |

Everything else — prop names, `ui.hex`, `view.Memo(key, version, fn)`, signals — keeps its
meaning; check `api.md` for the exact JS spelling of services and handler helpers rather
than guessing from the Luau.

## Verify

1. **Type-check.** The repo's `node_modules/.bin/tsc` is a shim pointing at a missing
   `typescript/bin/tsc` (node_modules came from the Linux VM). Use the compiled entry point:

   ```sh
   node node_modules/typescript/lib/tsc.js --noEmit -p <project>
   ```

   with `allowJs`, `checkJs`, `strict`, `skipLibCheck`, `"lib": ["ES2022"]` and `"types": []` — the `types: []`
   matters, because `opencode.d.ts` declares DOM-adjacent globals that collide with
   `lib.dom`. Point `paths` at `docs/psychoscript/types/plugin.d.ts` and `ui.d.ts`.
   Standalone helpers need an explicit `/** @param {View} view */`; only `render` gets a
   contextual type from `PanelSpec`.

2. **Install.** `sh scripts/install-rune.sh <pkg>` — copies `plugin.toml` plus `*.js`
   and `*.luau` into `$RUNE_DATA/plugins/<id>/`.

3. **Index.** Confirm the host accepts it without opening the app UI:

   ```sh
   "/Applications/OpenCode (Rune).app/Contents/MacOS/opencode-desktop" \
     --plugin-index > /tmp/index.txt 2>&1 &
   sleep 8; kill %1 2>/dev/null
   grep -A2 '<plugin-id>' /tmp/index.txt
   ```

   Success is `(contract 1.15, Dev, On)` or `Installed, Waiting for your OK` — **not**
   `Failed`. A new panel needs one click in Settings › Extensions › Plugins after the
   files change, because Rune re-prompts when an installed plugin's hash changes.

## Known host gaps

- No API lists the side region's panel menu, so `launcher-panel` cannot be ported — see
  `docs/rune-variants.md`.
