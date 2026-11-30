# opencode-helpers

monorepo

## Packages

| Package | Purpose |
|---|---|
| [<img src="https://cdn.simpleicons.org/npm/CB3837" width="14" height="14" alt="npm">`@jakedowns/opencode-nudge-core`](https://www.npmjs.com/package/@jakedowns/opencode-nudge-core) | Pure nudge policy, rules, matcher, scheduler, wording pools |
| [<img src="https://cdn.simpleicons.org/npm/CB3837" width="14" height="14" alt="npm">`@jakedowns/opencode-nudge`](https://www.npmjs.com/package/@jakedowns/opencode-nudge) | OpenCode host adapter: hooks, shared state, one `nudge` key/tool |
| [<img src="https://cdn.simpleicons.org/npm/CB3837" width="14" height="14" alt="npm">`@jakedowns/assistant-voice-opencode-plugin`](https://www.npmjs.com/package/@jakedowns/assistant-voice-opencode-plugin) | Local Piper TTS: voice tools, auto-speak, GUI/TUI panels, host/client modes |
| `@jakedowns/opencode-agentbook` | Agentbook panel for OpenCode Desktop: a session's thread beside the conversation |
| `@jakedowns/opencode-search` | Find a past session by what was said in it: `/search-messages` over the local full-text index |
| `@jakedowns/opencode-media-panel` | Media panel for OpenCode Desktop: the session's images, files and links, beside the conversation |
| `@jakedowns/opencode-review-panel` | Unread-session inbox beside the conversation: open, keep unread, or mark read |
| `@jakedowns/opencode-launcher-panel` | Every side panel as a responsive grid: three columns down to one |
| `@jakedowns/opencode-session-inspector` | Session Inspector for OpenCode Desktop: what the session can read, write and run, and which rule decides it |
| `@jakedowns/opencode-theme-picker` | Theme next/prev keys, a hover-to-preview grid panel, a theme editor, and a visual gallery |
| `@jakedowns/opencode-rune-test` | Rune test bench for OpenCode Desktop: run Luau snippets, and open the terminal, file and diff surfaces |

Consumers: 

- [`@jakedowns/progress-tool-opencode-plugin`](https://www.npmjs.com/package/@jakedowns/progress-tool-opencode-plugin) uses the voice plugin (`packages/audio-tool`, also reachable via a relative symlink as-needed)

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