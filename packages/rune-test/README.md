> Part of the [opencode-helpers](../../README.md) monorepo.

# @jakedowns/opencode-rune-test

A test bench for OpenCode in **both** desktops, from one package:

| Variant | For | Source | Ships as |
| --- | --- | --- | --- |
| Electron | OpenCode desktop 2.4.x | `src/` (Solid + TS) | `dist/gui-experimental.cjs` |
| Rune | OpenCode (Rune), the Rust app | `rune/` (Luau) | a plugin folder |

They exist side by side because Rune does not load Electron `gui-experimental` bundles at all
([anomalyco/opencode-rune#1633](https://github.com/anomalyco/opencode-rune/issues/1633)): the
server half loads, no command or panel appears. Rune's plugin API is Luau, so the same bench is
written twice. See [`rune/README.md`](rune/README.md) for that half.

## What the bench does

- **Luau live** — run Luau in the plugin's own VM: six programmes (interpolation, gradual types,
  table helpers, coroutines, `pcall`, `buffer`) that print what they return.
- **The field** — the OpenCode E as simulated blocks (gravity, walls, restitution, sleeping
  bodies, knock a block out, pop the little guy out of the middle bar), tiles whose bevel and
  specular follow the pointer, and a rotating cube with six 0.5-alpha faces.
- **Rune surfaces** — toast, terminal, settings, closing the panel.

The Rune half rasterises frames itself (RGBA `buffer` → `Images:UpdateRgba` → `ui.surface`).
The Electron half draws the same three stages on a `<canvas>`.

## Electron variant

Loaded from this checkout, not npm; see `plugins` in `~/.config/opencode/opencode.jsonc`:

```jsonc
{ "package": "/Users/jakedowns/Desktop/linux-mount/opencode-helpers/packages/rune-test", "options": {} }
```

Build the bundle the app reads (`dist/gui-experimental.cjs`):

```sh
npm run build:here      # this workspace's node_modules are Linux-built; this installs for this platform
```

`npm run build` alone fails here for that reason.

Open it with **⌘P → "Rune: open the Luau test bench"**, **⌥⇧L**, **/luau**, or the side panel's
**+** menu.

## Rune variant

```sh
sh scripts/install-rune.sh rune-test     # from the repo root
```

Copies `rune/` to `~/Library/Application Support/rune-opencode/plugins/rune-test`. Rune asks to
enable it once, remembers the files' hashes, and reloads from `Settings › Extensions › Plugins`.
`opencode-desktop --plugin-index` lists what it registered.

## Files

| Path | Variant | Role |
| --- | --- | --- |
| `src/gui.tsx` | Electron | panel, command, keybind, `/luau`, New-tab row |
| `src/main.ts` | Electron | main process: finds `luau`, writes the snippet to a file, runs it |
| `src/contract.ts` | Electron | the Ipc the panel calls |
| `src/field.tsx` | Electron | the canvas field: blocks, bevel, cube |
| `src/snippets.ts` | Electron | five starter snippets for the CLI runner |
| `rune/init.luau` | Rune | window half: command, panel, stage switcher, frame loop |
| `rune/physics.luau` | Rune | the block simulation and its rasteriser |
| `rune/lighting.luau` | Rune | the bevel / edge-light stage |
| `rune/cube.luau` | Rune | the half-alpha rotating cube |
| `rune/demos.luau` | Rune | six Luau programmes |
| `../../scripts/install-rune.sh` | Rune | copies `rune/` into the app's data directory |
| `scripts/build-here.sh` | Electron | build `dist/` on this machine |

## Notes

- The Electron half needs `luau` on PATH for its Run button (`brew install luau`); the Rune half
  does not — its "demos" run inside the plugin itself.
- Rune stages only redraw when they have something new: blocks sleep when settled, bevel waits
  for the pointer, the cube animates.
- Rune's plugin docs: `crates/opencode-plugin-spec/docs/{writing-a-plugin.md,api.md}` in
  [anomalyco/opencode-rune](https://github.com/anomalyco/opencode-rune).
