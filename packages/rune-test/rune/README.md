> Part of the [opencode-helpers](../../../README.md) monorepo.

# rune-test — the Rune variant

The Luau side of this package: a plugin for **Rune** (the Rust desktop app), not the Electron one.
Rune does not load `gui-experimental` bundles at all
([anomalyco/opencode-rune#1633](https://github.com/anomalyco/opencode-rune/issues/1633)), so the
bench ships twice from one package: the Electron GUI in `../src`, and this folder.

## Install

```sh
sh scripts/install-rune.sh rune-test     # from the repo root
```

That copies this folder to `~/Library/Application Support/rune-opencode/plugins/rune-test`.
Rune reads installed plugins at launch, asks *Enable plugin "Rune test bench"?* once, and
remembers the files' SHA-256 — so editing them asks again, and `Settings › Extensions › Plugins`
has Reload and an off switch.

```sh
opencode-desktop --plugin-dir <this folder>   # one launch, no install
opencode-desktop --plugin-index               # what it registered
```

## What it does

One panel, three stages on the same 320×200 surface, each rasterised in Luau into an RGBA buffer
and uploaded with `Images:UpdateRgba`:

| Stage | File | What it shows |
| --- | --- | --- |
| Blocks | `physics.luau` | the OpenCode E as simulated blocks: gravity, walls, restitution, pairwise collisions, sleeping bodies, pop-the-guy |
| Bevel | `lighting.luau` | tiles whose face shading, rim highlights and specular dot follow the pointer |
| Cube | `cube.luau` | six coloured faces at 0.5 alpha, perspective-projected and sorted back to front |

Below the field: six Luau programmes (`demos.luau`) that run in the plugin's own VM and print
what they return, and a row of Rune surfaces (toast, terminal, settings, close panel).

## Files

```
rune/
  plugin.toml     id, name, version, contract 1.0
  init.luau       window half: command, panel, mode switcher, frame loop
  physics.luau    the block simulation and its rasteriser
  lighting.luau   the bevel / edge-light stage
  cube.luau       the rotating half-alpha cube
  demos.luau      the six Luau programmes
```

Check with `luau-compile --binary <file>` and `luau-analyze --mode=strict` (both pass today).
