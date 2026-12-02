> Part of the [opencode-helpers](../../README.md) monorepo.

# Launcher panel for OpenCode Desktop

A session-scoped **Launcher** beside the conversation: every side panel the host
offers, as a labelled grid.

- Reads `LauncherTiles`, a registry the other helper packages publish to, plus
  the host's own rows from `ctx.layout.side.menu()` (Review, Browser, Terminal,
  Open file) and any package that has no tile. While this page is loaded it also
  publishes `LauncherOwner`, which tells those packages to withdraw their own
  `session.panel` row, so the New tab page and the **+** menu list this page
  instead of a dozen duplicate buttons. Without the Launcher they register
  their rows as usual.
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
