> Part of the [opencode-helpers](../../../README.md) monorepo.

# Macros — Rune variant

The Rune side of `packages/opencode-mymacros`: a PsychoScript plugin (id `jakedowns-macros`) that
puts the same macros in the same panel, for the Rust desktop app. Rune does not load Electron
`gui-experimental` bundles ([anomalyco/opencode-rune#1633](https://github.com/anomalyco/opencode-rune/issues/1633)).

- **Plugin id:** `jakedowns-macros`
- **Contract:** `1.15` (PsychoScript, the JS engine in Rune `0.0.0-dev-1391+`)
- **Entry:** `init.js`

## Install

~~~sh
sh ../../scripts/install-rune.sh opencode-mymacros
~~~

Copies this folder to `~/Library/Application Support/rune-opencode/plugins/jakedowns-macros`.
Rune asks to enable it once; `Settings › Extensions › Plugins` has Reload.

## What it does

- **`/slash` per macro** — one command per macro, re-registered whenever the list changes
  (`Contribution.Withdraw()` then `AddCommand`), so the palette and the composer slash menu
  always match the store.
- **Panel** — every macro with Edit and Delete, plus New macro.
- **Editor dialog** — three `ui.field`s bound to `ctx.CreateEditor`, so a reopen keeps what
  you typed; the same validation as the Electron half (lowercase slug, non-empty text, no
  duplicate slash name).
- **Insertion** — `Composer.InsertText` then `Composer.Focus`, so the text lands from your
  side and can be edited before sending.

The store is `prefs` (`[[stores]]`, global) with the same
`{ macros: [{ id, slash, title, text }] }` shape as the TypeScript side, so the two variants
describe the same data.

## Files

~~~text
rune/
  plugin.toml    id, name, version, contract = "1.15"
  init.js        the whole plugin: commands, panel, editor dialog
  README.md      this file
~~~

`init.luau` is kept beside the JS as the Luau-era reference; Rune no longer loads it.

## Verification

~~~sh
cd packages/opencode-mymacros/rune
node --check init.js       # exit 0
~~~

`node --check` is syntax only (the plugin runs in PsychoScript, not Node). Installation and
`--plugin-index` are run centrally; the manifest is the same one the host reads.

## Notes

- **The fields carry their names, not visible labels.** In contract 1.15 `ui.field`'s `label`
  is the accessible name, so each field is named for screen readers and the placeholder is
  what the eye sees — the props the Luau passed.
- **Validation is state, not an editor.** `problem` has no signal of its own, so a failed
  Save fires the panel signal to redraw the memo; `editing` rides the same version.
- **A new macro's id is `System.RandomId()`**, matching the Electron half: editing reuses the
  id and replaces the entry in place, so a bound keybind and the slash name survive a rename.
