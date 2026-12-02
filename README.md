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
| `@jakedowns/opencode-agentbook` | Agentbook panel for OpenCode Desktop: a session's thread beside the conversation |
| `@jakedowns/opencode-search` | Find a past session by what was said in it: `/search-messages` over the local full-text index |
| `@jakedowns/opencode-media-panel` | Media panel for OpenCode Desktop: the session's images, files and links, beside the conversation |
| `@jakedowns/opencode-review-panel` | Unread-session inbox beside the conversation: open, keep unread, or mark read |
| `@jakedowns/opencode-launcher-panel` | Every side panel as a responsive grid: three columns down to one |
| `@jakedowns/opencode-session-inspector` | Session Inspector for OpenCode Desktop: what the session can read, write and run, and which rule decides it |
| `@jakedowns/opencode-theme-picker` | Theme next/prev keys, a hover-to-preview grid panel, a theme editor, and a visual gallery |
| `@jakedowns/opencode-rune-test` | Test bench for both desktops: Luau snippets plus a live field (block physics, pointer-driven bevel lighting, a half-alpha cube). Electron half in `src/`, Rune half in `rune/` (Luau) |

## Rune variants

OpenCode (Rune) — the Rust desktop app — does not load Electron `gui-experimental` bundles
([anomalyco/opencode-rune#1633](https://github.com/anomalyco/opencode-rune/issues/1633)); its
plugins are Luau folders (`plugin.toml` + `init.luau`). Packages that ship both keep the Rune
plugin in `rune/`:

| Package | Rune plugin id | What it does |
| --- | --- | --- |
| `rune-test` | `rune-test` | blocks, pointer-driven bevel lighting, a half-alpha cube, Luau demos |
| `opencode-mymacros` | `jakedowns-macros` | a /slash per macro, straight into the composer |
| `review-panel` | `jakedowns-inbox` | sessions with unread activity, as an inbox |

```sh
sh scripts/install-rune.sh                  # every package with a rune/ folder
sh scripts/install-rune.sh review-panel     # just one
```

Rune asks to enable each plugin once and remembers its files' SHA-256; `opencode-desktop
--plugin-index` lists what loaded. Ids never take a built-in's: `review` ships as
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