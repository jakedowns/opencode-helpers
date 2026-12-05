# Rune helpers

Standalone Rune (PsychoScript) examples and helpers. These are **not** npm
packages and the Electron app never loads them; each folder with a
`plugin.toml` is a complete Rune plugin.

## Install

```sh
sh rune-helpers/install.sh                 # every helper
sh rune-helpers/install.sh example-tree    # just one
```

The script copies `plugin.toml` and `*.js` into
`${RUNE_DATA:-$HOME/Library/Application Support/rune-opencode}/plugins/<id>`.
Then open **Settings › Extensions › Plugins** in Rune and enable it. Rune asks
again after any file change because it remembers each plugin's SHA-256.

## Index

| Helper | Demonstrates |
|---|---|
| `example-tree/` | Nested expand/collapse built from `ui.box` `onPress`, `ctx.CreateSignal()`, `view.Memo`, and a recursive renderer. |
| `example-sticky/` | iOS-style sticky section headers with push. Fixed-height rows, `onScroll`, and a translated overlay header. |
