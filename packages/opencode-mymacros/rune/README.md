> Part of the [opencode-helpers](../../../README.md) monorepo.

# Macros — Rune variant

The Luau side of `packages/opencode-mymacros`: a Rune plugin (id `jakedowns-macros`) that puts
the same macros in the same panel, for the Rust desktop app. Rune does not load Electron
`gui-experimental` bundles ([anomalyco/opencode-rune#1633](https://github.com/anomalyco/opencode-rune/issues/1633)).

## Install

```sh
sh ../../scripts/install-rune.sh opencode-mymacros
```

Copies this folder to `~/Library/Application Support/rune-opencode/plugins/jakedowns-macros`.
Rune asks to enable it once; `Settings › Extensions › Plugins` has Reload.

## What it does

- **`/slash` per macro** — one command per macro, re-registered whenever the list changes
  (`Contribution:Withdraw` then `AddCommand`), so the palette and the composer slash menu
  always match the store.
- **Panel** — every macro with Edit and Delete, plus New macro.
- **Editor dialog** — three `ui.field`s bound to `ctx:CreateEditor`, so a reopen keeps what
  you typed; the same validation as the Electron half (lowercase slug, non-empty text, no
  duplicate slash name).
- **Insertion** — `Composer:InsertText` then `Composer:Focus`, so the text lands from your
  side and can be edited before sending.

The store is `prefs` (`[[stores]]`, global) with the same `{ macros = { { id, slash, title, text } } }`
shape as the TypeScript side, so the two variants describe the same data.
