# opencode-helpers

monorepo

## Packages

| Package | Purpose |
|---|---|
| [<img src="https://cdn.simpleicons.org/npm/CB3837" width="14" height="14" alt="npm">`@jakedowns/opencode-nudge-core`](https://www.npmjs.com/package/@jakedowns/opencode-nudge-core) | Pure nudge policy, rules, matcher, scheduler, wording pools |
| [<img src="https://cdn.simpleicons.org/npm/CB3837" width="14" height="14" alt="npm">`@jakedowns/opencode-nudge`](https://www.npmjs.com/package/@jakedowns/opencode-nudge) | OpenCode host adapter: hooks, shared state, one `nudge` key/tool |
| [<img src="https://cdn.simpleicons.org/npm/CB3837" width="14" height="14" alt="npm">`@jakedowns/assistant-voice-opencode-plugin`](https://www.npmjs.com/package/@jakedowns/assistant-voice-opencode-plugin) | Local Piper TTS: voice tools, auto-speak, GUI/TUI panels, host/client modes |
| [<img src="https://cdn.simpleicons.org/npm/CB3837" width="14" height="14" alt="npm">`@jakedowns/progress-tool-opencode-plugin`](https://www.npmjs.com/package/@jakedowns/progress-tool-opencode-plugin) | Native progress indicators for the TUI and desktop GUI, plus an out-of-band relay for zero-token long-running command telemetry (`packages/progress-tool`) |
| [<img src="https://cdn.simpleicons.org/npm/CB3837" width="14" height="14" alt="npm">`@jakedowns/progress-tool-mcp`](https://www.npmjs.com/package/@jakedowns/progress-tool-mcp) | The `progress`/`list` MCP server and the `progress-relay`/`progress-emit` CLIs that the plugin drives (`packages/progress-tool-mcp`) |
| [<img src="https://cdn.simpleicons.org/npm/CB3837" width="14" height="14" alt="npm">`@jakedowns/permissionless-blender-mcp`](https://www.npmjs.com/package/@jakedowns/permissionless-blender-mcp) | Blender without a shell: `bt_*` MCP tools over a project's fixed-verb runner (job read/write, build/render/preflight/clean, watch/stop, ffprobe, frame audit, encode), plus the render guard and latch that cap per-frame times (`packages/permissionless-blender-mcp`) |
| `@jakedowns/opencode-agentbook` | Agentbook panel for OpenCode Desktop: a session's thread beside the conversation |
| `@jakedowns/opencode-search` | Find a past session by what was said in it: `/search-messages` over the local full-text index |
| `@jakedowns/opencode-media-panel` | Media panel for OpenCode Desktop: the session's images, files and links, beside the conversation |
| `@jakedowns/opencode-review-panel` | Unread-session inbox beside the conversation: open, keep unread, or mark read |
| `@jakedowns/opencode-launcher-panel` | Every side panel as a responsive grid: three columns down to one |
| `@jakedowns/opencode-new-package` | Launcher shortcut: name and description, then a titled session in the chosen workspace with the description pre-filled |
| `@jakedowns/opencode-session-inspector` | Session Inspector for OpenCode Desktop: what the session can read, write and run, and which rule decides it |
| `@jakedowns/opencode-theme-picker` | Theme next/prev keys, a hover-to-preview grid panel, a theme editor, and a visual gallery |
| `@jakedowns/opencode-rune-test` | Test bench for both desktops: Luau snippets (Electron) plus a live field (block physics, pointer-driven bevel lighting, a half-alpha cube). Electron half in `src/`, Rune half in `rune/` (PsychoScript JS) |

## Screenshots

Rendered from each package's real desktop panel against a mock session. Click a card for the full-size image.

| | | | |
| --- | --- | --- | --- |
| [<img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/launcher-panel/launcher.png" width="220" alt="Launcher panel">](https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/launcher-panel/launcher.png)<br><sub>**Launcher**</sub> | [<img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/media-panel/media.png" width="220" alt="Media panel">](https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/media-panel/media.png)<br><sub>**Media**</sub> | [<img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/review-panel/review.png" width="220" alt="Review panel">](https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/review-panel/review.png)<br><sub>**Review**</sub> | [<img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/agentbook-plugin/agentbook.png" width="220" alt="Agentbook panel">](https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/agentbook-plugin/agentbook.png)<br><sub>**Agentbook**</sub> |
| [<img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/session-inspector/capabilities.png" width="220" alt="Capabilities panel">](https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/session-inspector/capabilities.png)<br><sub>**Capabilities**</sub> | [<img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/opencode-mymacros/macros.png" width="220" alt="Macros panel">](https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/opencode-mymacros/macros.png)<br><sub>**Macros**</sub> | [<img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/theme-picker/themes.png" width="220" alt="Theme grid">](https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/theme-picker/themes.png)<br><sub>**Themes**</sub> | [<img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/rune-test/rune-test.png" width="220" alt="Rune test bench">](https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/rune-test/rune-test.png)<br><sub>**Rune test bench**</sub> |
| [<img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/progress-tool/progress.png" width="220" alt="Progress panel">](https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/progress-tool/progress.png)<br><sub>**Progress**</sub> | [<img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/nudge-opencode/nudges.png" width="220" alt="Nudges panel">](https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/nudge-opencode/nudges.png)<br><sub>**Nudges**</sub> | [<img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/audio-tool/audio.png" width="220" alt="Audio panel">](https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/audio-tool/audio.png)<br><sub>**Audio**</sub> | [<img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/opencode-search/search.png" width="220" alt="Search messages dialog">](https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/opencode-search/search.png)<br><sub>**Search**</sub> |
| [<img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/new-package/new-package.png" width="220" alt="New package dialog">](https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/new-package/new-package.png)<br><sub>**New package**</sub> | | | |

## Rune variants

OpenCode (Rune) — the Rust desktop app — does not load Electron `gui-experimental` bundles
([anomalyco/opencode-rune#1633](https://github.com/anomalyco/opencode-rune/issues/1633)); its
plugins are folders of CommonJS JavaScript ("PsychoScript", `plugin.toml` + `init.js`, contract
1.15). Rune `dev-1391` dropped the Luau host, so the `.luau` files kept in each `rune/` are
pre-port reference — see [`docs/rune-psychoscript.md`](docs/rune-psychoscript.md).

| Package | Rune plugin id | What it does |
| --- | --- | --- |
| `rune-test` | `rune-test` | blocks, pointer-driven bevel lighting, a half-alpha cube, JS demos |
| `opencode-mymacros` | `jakedowns-macros` | a /slash per macro, straight into the composer |
| `review-panel` | `jakedowns-inbox` | sessions with unread activity, as an inbox |
| `opencode-search` | `jakedowns-search` | search every message in a project, jump to the hit |
| `session-inspector` | `jakedowns-capabilities` | what a session can read, write and run, and why |
| `nudge-opencode` | `jakedowns-nudges` | telemetry, chips, health, usage and folded events |
| `theme-picker` | `jakedowns-themes` | a gallery of contributed themes (Settings › Appearance picks one) |
| `progress-tool` | `jakedowns-progress` | the agent-progress tree, panel pill and commands |

```sh
sh scripts/install-rune.sh                  # every package with a rune/ folder
sh scripts/install-rune.sh review-panel     # just one
```

Rune asks to enable each plugin once and remembers its files' SHA-256, so a port or edit asks
again — approving is a Settings › Extensions › Plugins click. Check loading without opening the
app: `"/Applications/OpenCode (Rune).app/Contents/MacOS/opencode-desktop" --plugin-index`.
`Waiting for your OK` is healthy. Ids never take a built-in's: `review` ships as
`jakedowns-inbox`.

Consumers:

- [`@jakedowns/progress-tool-opencode-plugin`](https://www.npmjs.com/package/@jakedowns/progress-tool-opencode-plugin)
  (`packages/progress-tool`) uses the voice plugin (`packages/audio-tool`, also
  reachable via a relative symlink as-needed)

`packages/audio-tool` deliberately has **no `exports` map**: its package name is
for npm workspaces, while OpenCode discovers its `index.ts` / `tui.js` /
`rpc.ts` / `gui-experimental.cjs` parts by file name. Adding `exports` drops the
rpc and gui parts.

## Commands

```bash
npm install
npm test
npm run build
```