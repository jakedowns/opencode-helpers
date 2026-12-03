> Part of the [opencode-helpers](../../../README.md) monorepo.

# rune-test — the Rune variant

The Rune side of this package: a plugin for **Rune** (the Rust desktop app), not the Electron one.
Rune does not load `gui-experimental` bundles at all
([anomalyco/opencode-rune#1633](https://github.com/anomalyco/opencode-rune/issues/1633)), so the
bench ships twice from one package: the Electron GUI in `../src`, and this folder.

Rune replaced its Luau host with **PsychoScript**, a confined CommonJS JavaScript engine. The
plugin is plain `.js`; the `.luau` files beside it are the pre-port reference and are not loaded.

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

One panel, three stages on the same 320×200 surface, each rasterised in JavaScript into an RGBA
buffer and uploaded with `Images.UpdateRgba`:

| Stage | File | What it shows |
| --- | --- | --- |
| Blocks | `physics.js` | the OpenCode E as simulated blocks: gravity, walls, restitution, pairwise collisions, sleeping bodies, pop-the-guy |
| Bevel | `lighting.js` | tiles whose face shading, rim highlights and specular dot follow the pointer |
| Cube | `cube.js` | six coloured faces at 0.5 alpha, perspective-projected and sorted back to front |

Below the field: seven short programmes (`demos.js`) that run in the plugin's own VM and print
what they return, and a row of Rune surfaces (toast, terminal, settings, close panel).

## Files

```
rune/
  plugin.toml     id, name, version, contract 1.15
  init.js         window half: command, panel, mode switcher, frame loop
  physics.js      the block simulation and its rasteriser
  lighting.js     the bevel / edge-light stage
  cube.js         the rotating half-alpha cube
  slider.js       the Images-surface slider the Bevel stage uses
  demos.js        the seven JavaScript programmes
  *.luau          the pre-port Luau reference, kept but not loaded
```

## Where the reference diverges

The `.luau` files are **history, not a baseline**. They keep two bugs that the JavaScript has
fixed, so the two no longer produce the same frames (first divergence ~frame 87 under seeded
input, worst 20.4 px):

| Bug in the Luau | Fix in `physics.js` |
| --- | --- |
| A pair that overlaps pushes both bodies by the whole overlap, and walls were only enforced *before* the pair passes. A block reached 38.5 px outside the field, one stayed out for 1,892 consecutive frames, and another fell asleep 12.2 px outside — invisible for good. | `contain()` runs after the pair passes too. |
| Nothing ever slept: gravity plus a bounce off every contact kept `|vy|` above the sleep threshold every other frame, so a settled pile jittered 0.5 px forever. | `CONTACT_SPEED = 60`: contacts and walls below it absorb the normal velocity instead of bouncing. A settled pile freezes and sleeps. |

The Luau also lacks the Bevel stage's overdraw culling (a halo's pixels under its own opaque
socket are skipped), which is worth 12–25% of that stage. Neither is backported: the twin exists
so the original algorithm can be read, and the comments in `physics.js` name the failures where
they were fixed.

Type-check with the repo's compiled TypeScript entry point (`node_modules/.bin/tsc` is a broken
shim here):

```sh
node node_modules/typescript/lib/tsc.js --noEmit -p <a tsconfig with allowJs + checkJs,
  lib ES2022, types [], and this folder's *.js included>
```