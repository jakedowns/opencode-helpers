> Part of the [opencode-helpers](../../README.md) monorepo.

# Launcher panel for OpenCode Desktop

<p><a href="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/launcher-panel/launcher.png"><img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/launcher-panel/launcher.png" width="420" alt="Launcher panel showing every side panel as a grid"></a><br><sub>Mock session data, rendered from the real desktop panel.</sub></p>

A session-scoped **Launcher** beside the conversation: every side panel the host
offers, as a labelled grid.

- Reads `LauncherTiles`, a registry the other helper packages publish to, plus
  the host's own rows from `ctx.layout.side.menu()` (Review, Browser, Terminal,
  Open file) and any package that has no tile. While this page is loaded it also
  publishes `LauncherOwner`, which tells those packages to withdraw their own
  `session.panel` row, so the New tab page and the **+** menu list this page
  instead of a dozen duplicate buttons. Without the Launcher they register
  their rows as usual.
- Built-ins list first, in the host's order, with a cool tint and border; the
  tiles our packages publish (and any other plugin's panel) follow, plain and
  in their `order`. The host's `side.menu()` strips which plugin contributed an
  item, so built-ins are the four host titles in `BUILTIN_PANELS`: Review,
  Browser, Terminal, Open file.
- **Customize** (the sliders button) shows every tile, including hidden ones:
  drag to reorder (Alt+← → also moves the focused tile), the eye hides a tile,
  and **Reset** drops the saved order and visibility. A saved order wins over
  the order a package asked for; a package installed later lands after the
  saved keys instead of disappearing. Hidden and reordered tiles are stored in
  `localStorage["opencode-helpers:launcher.layout"]`.
- Three columns at a normal side width, two as the pane narrows, one on a phone
  (container queries on the panel's own width, not the window's).
- A dot marks a panel whose tab is already open.
- `fallback: true`: it is the side region's empty state, so opening the region
  with no tabs lands here.

## Optional runtime config

Pin the Launcher tab, open it for each session, or both, without rebuilding.
Use the palette (`Launcher: pin the tab`, `Launcher: open on every session`) or
set the stored flag by hand and reload:

```js
localStorage["opencode-helpers:launcher"] = JSON.stringify({ pin: true, autoOpen: true })
```

Both default to off. Pin keeps the tab in the side strip even when nothing is
stored; auto-open selects it once per session in this window (closing it by hand
stays closed for that session). The values sync across windows.

## Build

The workspace node_modules are Linux binaries, so build out of place:

```sh
npm run build:here
```

That stages into `${TMPDIR}/launcher-panel-build`, installs, runs Vite, and
copies `dist/` back.

## Load from disk

Point OpenCode's plugin list at this folder:

```jsonc
{
  "plugins": ["./packages/launcher-panel"]
}
```

The launcher lists the host's own rows too (Review, Browser, Terminal, Open
file), so it is a complete new-tab page rather than only a plugin switcher.

## OpenCode (Rune)

The Rune half is `rune/` (`plugin.toml` + `init.js`, contract `1.15`, plugin id
`jakedowns-launcher`, panel id `launcher`). Install it with:

```sh
sh scripts/install-rune.sh launcher-panel
```

**What carries over:** the idea (every first-party side panel as a labelled grid),
the open dot, three columns reflowing to two and one as the pane narrows, and
customize as a persisted layout.

**What Rune cannot do**, and the port says so in one line of muted text at the
top of the panel, is enumerate panels. There is no counterpart to
`ctx.layout.side.menu()`: `Layout` only opens, closes and reports the state of a
panel id you already name. So the port degrades rather than pretends:

- The grid is `CURATED` in `rune/init.js`, a clearly fenced stand-in listing the
  first-party panels this repo ships — `jakedowns-progress:progress`,
  `jakedowns-inbox:main`, `jakedowns-capabilities:main`,
  `jakedowns-nudges:main`, `jakedowns-macros:macros`,
  `jakedowns-themes:themes`, `rune-test:main` — with their title, icon and order.
  `jakedowns-search` is absent: it contributes a dialog, not a side panel.
- The host's own panels (Review, Terminal, File, Browser) are **not** listed,
  because nothing exposes their ids. They stay reachable from the host's own
  **+** menu and New tab view.
- Clicking a tile calls `Layout.TogglePanel("<pluginId>:<panelId>")`. A dot marks
  a panel whose tab is already in the strip, from `Layout.PanelState`.
  `PanelState` cannot tell "absent" from "closed", so a tile for a plugin that is
  not installed still draws and pressing it does nothing; a host that raised
  instead would get a toast, never a broken panel.
- If a `jakedowns-launcher.tiles` contract is ever provided, its tiles are merged
  over the curated list by id (published wins), and ids the curated list does not
  know append in their `order`. Contract `1.15` only lets a plugin `Provide` ids
  under its own id, so no sibling package can publish into that shared id yet;
  the read path is ready for when that changes.
- **Customize** is degraded: Rune has no drag-and-drop. The button turns on
  move-up/move-down arrows and a hide/show eye per tile, plus **Reset**. The
  saved order wins over the curated order and lives in
  `Store.Value("layout")` (`[[stores]] name = "layout"` in `rune/plugin.toml`); a
  panel installed after the order was saved appends after the stored ids instead
  of disappearing. Hidden tiles stay visible while customizing so they can come
  back.
- The Electron page's `fallback: true` (the side region's empty state) has no Rune
  counterpart; Rune's `fallback` means "select when another tab closes", which is
  not the same thing, so the port leaves it off. A `mobile` entry keeps the panel
  reachable in a narrow window's More drawer.

`docs/rune-variants.md`'s packaging table still lists this package as blocked;
that row predates this port and is outside this package's change scope.