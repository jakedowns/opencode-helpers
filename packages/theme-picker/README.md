> Part of the [opencode-helpers](../../README.md) monorepo.

# @jakedowns/opencode-theme-picker

<p><a href="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/theme-picker/themes.png"><img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/theme-picker/themes.png" width="420" alt="Theme grid showing every built-in theme with its palette"></a><br><sub>Mock session data, rendered from the real desktop panel.</sub></p>

A local OpenCode plugin that cycles, previews, edits and saves color themes. The
TUI entry writes `theme.name` into `cli.json` and theme documents into
`~/.config/opencode/themes`; the desktop entry adds a grid panel and registers
themes through the GUI plugin API. Neither API has a live theme setter, so the
implementation works through those files and registries.

**Status:** the TUI works today. The desktop panel works, but clicking a theme
only records the choice — the running window repaints on reload.

## Built

### TUI

- **next / prev keys** — one keystroke per theme, written to `cli.json`
- **favorites** — a star per theme and a next/prev ring over the starred ones
- **pins** — per-session and per-workspace theme assignments, re-applied on
  route or directory changes
- **grid panel** — every built-in as a card in its own colors; hover previews,
  click keeps
- **editor** — copies the hovered theme into
  `~/.config/opencode/themes/_theme-picker-draft.json`, re-discovers it with
  `SIGUSR2` for a live preview, and saves a **V1 theme document**
- **gallery** — `preview/index.html`, the same grid as a static page
- **palettes** — `src/palettes.ts` generated from the repo's resolved-token
  parity fixture

### Desktop

- a **launcher row** in the side panel's New tab view and its **+** menu
- the ⌘P command **Themes: open the grid**, **`/themes`**, default keybind **⌥⇧T**
- a **2-column scrolling grid**; a click records the choice in
  `opencode-theme-id` and shows the apply-on-reload bar with a Reload button
- a **Dark / Light toggle** at the top filters which variants the grid shows;
  it starts on the app's current mode and is a view filter only, since
  `ctx.appearance` has no setter
- a **Custom section** above the built-ins lists saved themes; the list lives in
  `localStorage` under `theme-picker:custom` and is re-registered with
  `ctx.add(Theme, ...)` on startup, so a saved theme survives a reload and can
  be re-opened in the editor
- a **☆ on each card** stars a theme; the list lives in `localStorage` under
  `theme-picker:favorites` and starred cards float to the top of their section
  (favorites first, alphabetical inside each group). The TUI keeps its favorites
  in the plugin store, so the two lists are separate
- a **pencil on each card** opens an editor for that base theme: name field,
  17 color rows (`bg`, `panel`, `panelHigh`, `border`, `text`, `muted`, `link`,
  `heading`, `kw`, `str`, `fn`, `com`, `err`, `warn`, `ok`, `diffAdd`,
  `diffRem`), each a swatch, a color picker and a validated hex field. **Save
  theme** registers the result with `ctx.add(Theme, ...)`; the app lists it in
  Settings › Appearance and applies it on reload.

### Tests and build

- `npm test` — cycle, store and prefs cases (`node --test`)
- `npm run typecheck` — `tsc --noEmit`
- `npm run build:here` — copies the package to a temp directory, installs for
  this platform, runs vite, and copies `dist/gui-experimental.cjs` back
  (about a minute)

## Planned / blocked

- **Live theme apply in the desktop window.** `ctx.appearance` exposes only
  `mode()` and `font()`. The selected theme id lives in web storage behind the
  app's theme state machine, so a click writes `opencode-theme-id` and the
  window has to reload.
- **Host-owned row layout in the New tab view.** The host renders those rows in
  one column at a fixed height; a plugin controls only `order`, `title`,
  `icon`, `description`, `primary` and `opened`. The 2-column grid is ours
  because it is our own panel.
- **Custom theme files in the app's picker.** The desktop list is bundled with
  `import.meta.glob` from `packages/ui/src/theme/themes`; it does not read
  `~/.config/opencode/themes` (issue #54235). A GUI plugin can register a theme
  at runtime through the `Theme` registry, but the app does not discover a
  user's file on its own.
- **TUI panel scrolling is not implemented.** The grid scrolls, but in a panel
  shorter than the grid it clips.
- `panel.tsx` / `panel-host.tsx` carry `@ts-nocheck` until `@opentui/core` and
  `@opentui/solid` are installed in this workspace.

## Install

~~~jsonc
// ~/.config/opencode/opencode.jsonc
{
  "plugins": [
    {
      "package": "~/Desktop/linux-mount/opencode-helpers/packages/theme-picker",
      "options": { "notify": true }
    }
  ]
}
~~~

The package maps `./tui` in `exports`, which is how a path-loaded local package
gets a TUI entry (same shape as `packages/opencode-search`).

## Keys and commands

| command | default key | does |
| --- | --- | --- |
| `theme.next` | `<leader>]` (`ctrl+x ]`) | next theme, writes `cli.json` |
| `theme.prev` | `<leader>[` | previous theme |
| `theme.favorite.next` | `<leader>j` | next starred theme |
| `theme.favorite.prev` | `<leader>k` | previous starred theme |
| `theme.favorite.toggle` | `<leader>o` | star / unstar the current theme |
| `theme.panel` | `<leader>p` | open the theme grid beside the session |
| `theme.pin.session` | none | pin the current theme to this session |
| `theme.pin.workspace` | none | pin the current theme to this workspace |
| `theme.pin.clear` | none | clear both pins for here |
| `theme.pick.from_grid` | none | the built-in list (`theme.switch`) |

Also on the palette and as `/theme-next`, `/theme-prev`, `/theme-grid`,
`/theme-picker`.

The cycle ring is every built-in plus themes in
`~/.config/opencode/themes/*.json` and `<cwd>/.opencode/themes/*.json`,
alphabetical, `system` last. An unknown current theme starts at either end.

### Options

| option | default | meaning |
| --- | --- | --- |
| `config` | the TUI's `cli.json` | file to patch |
| `bindNext` | `"<leader>]"` | bind for `theme.next`, `false` to unbind |
| `bindPrev` | `"<leader>["` | bind for `theme.prev` |
| `bindPanel` | `"<leader>p"` | bind for `theme.panel` |
| `notify` | `true` | toast each switch |

`config` resolves from `$OPENCODE_CONFIG`, else `$XDG_CONFIG_HOME/opencode/cli.json`.

## Why the file trick works

The TUI plugin API exposes `context.theme` **read-only**. Two things in the TUI
itself do the work:

1. `ConfigProvider` watches the directory holding `cli.json` and reconciles the
   config store on every change (`packages/tui/src/config/index.tsx`).
2. `context/theme.tsx` has an effect on `config.theme.name` that sets the active
   theme — the same path `/themes` uses when it persists.

So writing `theme.name` into `cli.json` is a live switch, no restart. Writing a
theme file into `~/.config/opencode/themes/` plus `SIGUSR2` makes the TUI
re-discover custom themes (the handler is in `theme.tsx`). The desktop editor
does not use this path: it registers the theme in-process with the GUI `Theme`
registry, and the app's own theme provider lists it.

## Favorites and pins

Stars live in the plugin's durable store (`context.storage.store("prefs")`), so
they survive restarts and sync across TUI instances. `theme.favorite.next/prev`
walk only that ring; an unknown current theme starts at either end. In the
panel, click the ★ on a card (the click does not also switch to it) or the ‹ ›
next to the title.

Core has one theme per client, so scoping is enforced here: the prefs store maps
a **session root id** and a **workspace directory** to a theme name, and an
effect re-applies the most specific pin whenever the route or location changes
(session pin beats workspace pin). Pin buttons sit under the panel title; the
palette commands do the same without opening it.

Limits, on purpose:

- a manual `/themes` pick sticks until the next session/workspace switch, when
  the pin is applied again
- child sessions inherit through `session.root()`
- `theme.pin.clear` removes the pins for the current session and directory

## The grid panel

`theme.panel` docks a panel beside the session (`append: "session.panel"`,
name `themes`). Cards are the built-ins for the current light/dark mode, each
painted in its own colors: name, then a swatch row for keyword, string,
function, number, type, success, error and both diff backgrounds.

- **hover** (mouse move) previews that theme; writes are debounced to ~90ms
- **click** keeps it (and saves it to `cli.json`)
- closing the panel restores the theme you had before, unless you clicked one
- the grid is 1–4 columns depending on panel width

Terminals deliver mouse-move only with mouse reporting on (`"mouse": true`,
the default). Keyboard-only? Use `theme.next` / `theme.prev`.

## The TUI editor

`e` in the panel (or `theme.panel.edit`) copies the hovered theme into a draft:

- the draft is written to `~/.config/opencode/themes/_theme-picker-draft.json`
  and re-discovered with `SIGUSR2`, so every edit previews live
- rows are the 17 colors in `THEME_FIELDS`; clicking one opens a hex prompt
- **save** asks for a name, writes `<name>.json` as a **V1 theme document**
  (OpenCode migrates V1 on load), deletes the draft and keeps the new theme
- **back** deletes the draft and restores the theme you had

V1 is deliberate: it is a flat `{ theme: { key: { dark, light } } }` map, which
is what a panel can generate. The V2 document format (tokens + `$hue` refs) is
richer but not something to hand-assemble from 17 fields.

## The gallery

`preview/index.html` — 63 cards (every built-in × light/dark), each a mini TUI
mock: background, panel, borders, text tiers, syntax colors, diff colors. Filter
by name or mode; click a card to copy its `"theme": { "name", "mode" }`.

~~~bash
npm run preview                                   # refetch the fixture
OPENCODE_REPO=~/Desktop/opencode npm run preview   # or read a local checkout
~~~

Both `src/palettes.ts` and the gallery's data come from the repo's
resolved-token parity fixture (`packages/cli-rs/parity/fixtures/U.1/tokens.json`):
`builtins["<theme>/<mode>"].base` is a string of 8-hex RGBA colors in `paths`
order.
