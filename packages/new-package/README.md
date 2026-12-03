> Part of the [opencode-helpers](../../README.md) monorepo.

# New package shortcut

<p><a href="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/new-package/new-package.png"><img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/new-package/new-package.png" width="420" alt="New package dialog over a mock session"></a><br><sub>Mock session data, rendered from the real desktop panel.</sub></p>

A launcher tile for starting a package. The tile opens a dialog for the
package's **name** and **description**, then:

1. creates a session in the chosen workspace with the package name as its
   title (`POST /session` with `location.directory`),
2. opens that session in the shell's tab strip,
3. puts the description in the composer — or sends it as the first user
   message when **Send the description as the first message** is on.

The workspace picker lists the active server's projects and their sandboxes,
with the current session's workspace preselected when it is one of them. The
session is where the package gets written; this plugin only opens it.

## Registry handoff

Publishes `@jakedowns/opencode-launcher-panel.tiles` (`id: "new-package"`,
order 160), so the Launcher panel lists it with the other helper tiles. When the
Launcher page owns the New tab view, this package withdraws its own
`session.panel` row and the tile is the only entry; without the Launcher the
host's New tab page and **+** menu show the row instead.

## Build

The workspace node_modules are Linux binaries, so build out of place:

```sh
npm run build:here
```

That stages into `${TMPDIR}/new-package-build`, installs, runs Vite, and copies
`dist/` back.

## Load from disk

Point OpenCode's plugin list at this folder, then restart the service so it
picks up a new entry (`opencode service restart`) and reload the window:

```jsonc
{
  "plugins": ["./packages/new-package"]
}
```
