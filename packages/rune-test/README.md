> Part of the [opencode-helpers](../../README.md) monorepo.

# @jakedowns/opencode-rune-test

<p><a href="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/rune-test/rune-test.png"><img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/rune-test/rune-test.png" width="420" alt="Rune test bench with the block field and the JavaScript demo list"></a><br><sub>Mock session data, rendered from the real desktop panel.</sub></p>

A test bench for OpenCode in **both** desktops, from one package:

| Variant | For | Source | Ships as | Added |
| --- | --- | --- | --- | --- |
| Electron | OpenCode desktop 2.4.x | `src/` (Solid + TS) | `dist/gui-experimental.cjs` | [`1912969`](https://github.com/jakedowns/opencode-helpers/commit/1912969) |
| Rune — Luau | OpenCode (Rune), the Rust app | `rune/*.luau` | a plugin folder, **no longer loaded** | [`1912969`](https://github.com/jakedowns/opencode-helpers/commit/1912969) |
| Rune — PsychoScript | OpenCode (Rune) `dev-1391` and later | `rune/*.js`, contract 1.15 | a plugin folder — the build Rune loads today | [`1473b43`](https://github.com/jakedowns/opencode-helpers/commit/1473b43) |

The measured Electron-vs-Rune stage results, build numbers and the VM/renderer changes are in
[`BENCHMARK.md`](BENCHMARK.md).

They exist side by side because Rune does not load Electron `gui-experimental` bundles at all
([anomalyco/opencode-rune#1633](https://github.com/anomalyco/opencode-rune/issues/1633)): the
server half loads, no command or panel appears. Rune's plugin API is CommonJS JavaScript
("PsychoScript", `init.js`, contract 1.15 — the Luau host was removed in `dev-1391`), so the same
bench is written twice: the field is the same maths, the demos are not the same language. The
`.luau` build stays as pre-port reference; Rune only loads the `.js` one. See
[`rune/README.md`](rune/README.md) for that half.

## What the bench does

- **JavaScript live** — run JS in the plugin's own VM: seven short programmes (the engine itself,
  string interpolation, JSDoc types, generators, `try/catch`, `Uint8Array` buffers, frozen objects)
  that print what they return. Running one proves the whole host pipeline.
- **The field** — the OpenCode E as simulated blocks (gravity, walls, restitution, sleeping
  bodies, knock a block out, pop the little guy out of the middle bar), tiles whose bevel and
  specular follow the pointer, a rotating cube with six 0.5-alpha faces, and a displacement
  pond that refracts an image texture over a wave field.
- **Rune surfaces** — toast, terminal, settings, closing the panel.

The Rune half rasterises frames itself (RGBA `Uint8Array` → `Images.UpdateRgba` → `ui.surface`).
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
Check it loads without opening the app:

```sh
"/Applications/OpenCode (Rune).app/Contents/MacOS/opencode-desktop" --plugin-index
```

`rune-test  1.0.0 (contract 1.15, Installed, Waiting for your OK)` is healthy;
`Failed` + `the script has no init.js` means the folder is still Luau-only.

## Files

| Path | Variant | Role |
| --- | --- | --- |
| `src/gui.tsx` | Electron | panel, command, keybind, `/luau`, New-tab row |
| `src/main.ts` | Electron | main process: finds `luau`, writes the snippet to a file, runs it |
| `src/contract.ts` | Electron | the Ipc the panel calls |
| `src/field.tsx` | Electron | the canvas field: blocks, bevel, cube |
| `src/snippets.ts` | Electron | five starter snippets for the CLI runner |
| `rune/init.js` | Rune | window half: command (`/bench`), panel, stage switcher, frame loop |
| `rune/physics.js` | Rune | the block simulation and its rasteriser |
| `rune/lighting.js` | Rune | the bevel / edge-light stage |
| `rune/cube.js` | Rune | the half-alpha rotating cube |
| `rune/slider.js` | Rune | the paint-time meter |
| `rune/demos.js` | Rune | seven JavaScript programmes |
| `rune/*.luau` | — | pre-port reference, not loaded |
| `../../scripts/install-rune.sh` | Rune | copies `rune/` into the app's data directory |
| `scripts/build-here.sh` | Electron | build `dist/` on this machine |

## Notes

- The Electron half needs `luau` on PATH for its Run button (`brew install luau`); the Rune half
  does not — it runs JavaScript in the plugin's own VM.
- Rune stages only redraw when they have something new: blocks sleep when settled, bevel waits
  for the pointer, the cube animates.
- Rune's plugin docs: `docs/psychoscript/{api.md,writing-a-plugin.md}` in this repo, plus
  `docs/rune-psychoscript.md` for the Luau→JS port itself.
