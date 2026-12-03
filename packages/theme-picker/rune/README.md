> Part of the [opencode-helpers](../../../README.md) monorepo.

# Themes — Rune variant

A gallery of themes **contributed** to [Rune](https://github.com/anomalyco/opencode-rune) by this
package: twelve curated palettes from the Electron half (`src/palettes.ts`), each ported to
Rune's nine seed colours and published with `AddTheme`.

- **Plugin id:** `jakedowns-themes`
- **Contract:** `1.15` (PsychoScript, the JS engine in Rune `0.0.0-dev-528+`)
- **Entry:** `init.js`, palettes in `palettes.js`

## Install

From the repository root:

~~~sh
sh scripts/install-rune.sh theme-picker
~~~

That copies this folder to
`~/Library/Application Support/rune-opencode/plugins/jakedowns-themes` (or `$RUNE_DATA/plugins/...`).
Rune asks once to enable it; **Settings › Extensions › Plugins** has Reload after a change.

## It cannot switch your theme — and does not pretend to

Rune's `Theme` service is **read-only**:

| Member | What it gives |
|---|---|
| `Current()` | the theme in use, `{ id, name, scheme }` |
| `IsDark()` | whether the dark scheme is active |
| `Resolve(color)` | a token as `#RRGGBBAA` |
| `Font(family)` | a font family name |
| `.Changed` | fires when the theme or scheme changes |

There is **no `Theme.Set`**, no `Theme.Select`, no preference write. A Rune plugin cannot make
another theme active, so this variant does not try: the panel is a gallery, not a switcher.

What a plugin *can* do is `ctx.AddTheme(spec)`. That contributes a theme to the host's list,
where it shows as `jakedowns-themes:<id>` and the **user** picks it in **Settings › Appearance**.
The panel says so in its own words at the top. Its **Open Settings › Appearance** button calls
`Layout.OpenSettings("appearance")`.

> Caveat: the spec types `OpenSettings(pageId)` as a plugin page id or the top
> (`HostSettingsPage` is only `general` | `servers`). If the host does not know
> `"appearance"`, the call opens Settings at the top and the Appearance page is one click
> further. The button never switches a theme.

## What it adds

- **Twelve themes**, published once at setup with `ctx.AddTheme`:

  | id | name | look |
  |---|---|---|
  | `catppuccin` | Catppuccin | pastel mauve and teal |
  | `dracula` | Dracula | purple, pink and cyan |
  | `everforest` | Everforest | forest green on warm gray |
  | `flexoki` | Flexoki | warm paper, muted ink |
  | `gruvbox` | Gruvbox | retro amber and brick |
  | `kanagawa` | Kanagawa | Japanese indigo |
  | `nord` | Nord | arctic blue-gray |
  | `opencode` | OpenCode | brand orange with violet |
  | `rosepine` | Rosé Pine | rose, pine and foam |
  | `solarized` | Solarized | teal and cream |
  | `synthwave84` | Synthwave '84 | neon magenta and cyan |
  | `tokyonight` | Tokyo Night | deep night blue |

  Each has a **dark** and a **light** variant, taken from that palette's `dark`/`light` entry in
  `src/palettes.ts`.

- **`themes` command** (`mod+alt+t`), in the **Themes** group of the palette: toggles the panel.

- **Themes panel** (side region, 360 pt): the theme in use, a seed legend, then one card per
  theme with its `jakedowns-themes:<id>` key and two rows of nine swatches — `ui.box` with
  `fill: ui.hex(seed)` — one row for the dark variant and one for the light. A button at the
  top and the bottom opens Settings.

## Seeds, not CSS variables

The Electron half describes a theme with ~40 CSS variables (`bg`, `panel`, `text`, `kw`,
`str`, `diffAdd`, …). A Rune theme takes **nine seeds**, and Rune generates the scales — surfaces,
borders, muted inks, diff tints — from them. So each palette is reduced to its key colours:

| Rune seed | Read from | On `src/palettes.ts` |
|---|---|---|
| `neutral` | `bg` | the scheme's base surface |
| `primary` | `heading` | its signature accent |
| `success` | `ok` | success ink |
| `warning` | `warn` | warning ink |
| `error` | `err` | error ink |
| `info` | `info` | informational ink |
| `interactive` | `link` | links and controls |
| `diffAdd` | `addText` | added-line ink (not the `diffAdd` wash) |
| `diffDelete` | `remText` | removed-line ink (not the `diffRem` wash) |

Variables with no seed are **not copied**: `panel`, `panelHigh`, `border`, `text`, `muted`,
`faint`, `sel`, `com`, `accentBg`, `accentText`, `diffAdd`/`diffRem` backgrounds, and the
syntax colours (`kw`, `str`, `fn`, `num`, `typ`, `pun`). Rune derives equivalents from the
seeds, and `ThemeVariant.overrides` / `v2Overrides` exist if a look ever needs pinning exactly —
this variant does not use them, so a theme stays one table of nine colours per scheme.

## Files

~~~text
rune/
  plugin.toml    id, name, version, contract
  init.js        AddTheme per palette, themes command, gallery panel
  palettes.js    the twelve palettes as [{ id, name, dark: Seeds, light: Seeds }]
  README.md      this file

`init.luau` and `palettes.luau` are kept beside the JS as the Luau-era reference; Rune no
longer loads them.
~~~

## Verification

~~~sh
cd packages/theme-picker/rune
node --check init.js       # exit 0
node --check palettes.js   # exit 0
~~~

`node --check` is syntax only (the plugin runs in PsychoScript, not Node). To see the host load
it, run the folder as a dev plugin, which needs no trust prompt:

~~~sh
B="/Applications/OpenCode (Rune).app/Contents/MacOS/opencode-desktop"
"$B" --plugin-dir packages/theme-picker/rune --plugin-index | grep -A2 jakedowns-themes
~~~

~~~text
plugin index: plugin: jakedowns-themes 1.0.0 (contract 1.15, Dev, On) from packages/theme-picker/rune
plugin index: panel: jakedowns-themes.themes Themes
plugin index: command: jakedowns-themes.themes Themes: gallery [mod+alt+t] section Some(General)
~~~

An installed copy (`scripts/install-rune.sh`) reports `Waiting for your OK` until the app's
*Enable plugin* prompt is answered; its files' SHA-256 change with every edit, so it asks again.

## Gaps

- **No switching**, by design and by API. The panel's "current theme" line is read from
  `Theme.Current()`; the pick itself is the host's.
- **A theme needs both schemes.** `ThemeSpec` has non-optional `light` and `dark` variants, so
  every chosen palette is one that `src/palettes.ts` ships in both. Dark-only palettes there
  (aura, ayu, night owl, Catppuccin Frappé/Macchiato) are left out rather than inventing a
  light look for them.
- **Curated twelve, not all thirty-four.** The rest remain available in the Electron half;
  the port is a seed reduction, not a fidelity copy.
- `synthwave84`, `kanagawa` and `dracula` light variants in `src/palettes.ts` reuse the dark
  syntax colours on a light background; their light seeds inherit that, as the Electron
  preview does.
- The **seed order** in the panel matches `ThemeSeeds`' documented field order, not a
  user-configurable order.
