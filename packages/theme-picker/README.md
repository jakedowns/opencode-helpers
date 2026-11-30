# @jakedowns/opencode-theme-picker

Cycle, preview and edit OpenCode themes without leaving the TUI.

- **next / prev keys** — one keystroke per theme, remembered in `cli.json`
- **theme grid panel** — every built-in as a card: hover previews live, click keeps it
- **editor** — copy a theme, change its colors, save it as a new theme
- **gallery** — `preview/index.html`, a static page of the same grid

> **Status: stub.** TUI only, and it works by writing config/theme files —
> the plugin API has no theme setter.

## Why the file trick works

The TUI plugin API exposes `context.theme` **read-only**. Two things in the TUI
itself do the work:

1. `ConfigProvider` watches the directory holding `cli.json` and reconciles the
   config store on every change (`packages/tui/src/config/index.tsx`).
2. `context/theme.tsx` has an effect on `config.theme.name` that sets the active
   theme — the same path `/themes` uses when it persists.

So writing `theme.name` into `cli.json` is a live switch, no restart. Writing a
theme file into `~/.config/opencode/themes/` plus `SIGUSR2` makes the TUI
re-discover custom themes (the handler is in `theme.tsx`).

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
| `theme.panel` | `<leader>p` | open the theme grid beside the session |
| `theme.pick.from_grid` | none | the built-in list (`theme.switch`) |

Also on the palette and as `/theme-next`, `/theme-prev`, `/theme-grid`, `/theme-picker`.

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

## Editor mode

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

## Limits

- **No atomic merge with the settings UI.** If `/themes` writes `cli.json` at the
  same moment, last write wins. The patcher only touches `theme.name`, so the
  rest of the file (and its comments) survives.
- **Drafts are files.** A crash mid-edit can leave `_theme-picker-draft.json`
  behind; delete it from the themes directory.
- **TUI only.** The desktop app's shortcuts and appearance picker are a different
  surface; the preview PRs there (#61960, #62775) both died unmerged.
- **Panel needs a session.** It docks beside one; with no session open the
  command toasts instead.
- `panel.tsx` / `panel-host.tsx` carry `@ts-nocheck` until `@opentui/core` and
  `@opentui/solid` are installed in this workspace.

## Tests

~~~bash
npm test        # cycle + JSONC patcher, 15 cases
npm run typecheck
~~~
