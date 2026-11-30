# Launcher panel for OpenCode Desktop

A session-scoped **Launcher** beside the conversation: every side panel the host
offers, as a labelled grid.

- Reads `ctx.layout.side.menu()`, the same items as the **+** menu, already in
  `MenuItem.order`.
- Three columns at a normal side width, two as the pane narrows, one on a phone
  (container queries on the panel's own width, not the window's).
- A dot marks a panel whose tab is already open.
- `fallback: true`: it is the side region's empty state, so opening the region
  with no tabs lands here.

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
