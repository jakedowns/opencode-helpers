# opencode-helpers — handoff

A monorepo of small extensions for **OpenCode Desktop**: side panels, a TUI command or two, and
three pieces of infrastructure. Each package is independent — its own `package.json`, a Vite build
that emits one CommonJS bundle (`dist/gui-experimental.cjs`), and a README with the specifics. They
load into the desktop app's plugin host; nothing here patches OpenCode itself.

**Nothing is mandatory.** They're separable, and several are experiments.

## Panels (desktop UI)

| Package | What it is |
| --- | --- |
| `launcher-panel` | The session's side panels as a responsive grid — the "home" for the others. |
| `media-panel` | Everything a session touched: images, video, audio, files, links. Lightbox with annotate (click a spot → numbered comment; works on a captured video frame too, and sends the marked copy into the session). |
| `review-panel` | Sessions with unread activity, as a compact inbox. |
| `agentbook-plugin` | agentbook's thread for the current session, beside the conversation — promote a session to a thread/page/group. Ships the stdio MCP proxy that makes `ab_*` tools work from any OpenCode session. |
| `session-inspector` | What the current session can read, write and run — and which permission rule decides it. |
| `opencode-mymacros` | Your own `/slash` and palette macros, configured in a panel; one click inserts text into the composer. |
| `theme-picker` | Cycle and preview themes with next/prev keys, a grid panel, **and a theme editor**. ← probably your starting point. |
| `rune-test` | Test bench: run JS demos in a Rune panel (Luau snippets in the Electron half) and poke Rune's terminal, file and diff surfaces. Experiment. |

## Infrastructure

| Package | What it is |
| --- | --- |
| `progress-tool` | Live task trees in the TUI and desktop, plus an out-of-band relay for long-running command telemetry that costs no tokens. |
| `progress-tool-mcp` | The same as an MCP server (`progress`, `list`, `progress-relay`, `progress-emit`), so non-OpenCode agents can report progress. |
| `nudge-core` | Pure policy for when an agent should be nudged to post a progress update. No OpenCode imports. |
| `nudge-opencode` | The OpenCode host adapter for that policy. |
| `opencode-search` | Find a past session by what was said in it (`/search-messages`, TUI and Desktop). |
| `audio-tool` | Piper-backed local TTS/playback for agent replies. Linux/Piper lineage; least finished of the set. |

## How they're built

- npm workspaces; `packages/*` only. `packages/<name>/scripts/build-here.sh` builds one package in
  place, which is what you want while iterating.
- Panels export a single `gui-experimental` entry (Vite → CJS). Shared helpers live in
  `@opencode/plugin` (host API) and `@opencode/client` (session data + `session.prompt`, which is how
  a panel writes back into a conversation).
- Typecheck: `tsc --noEmit` per package. If `node_modules/.bin` shims ever look broken on this mount,
  run the binaries by path (`node ../../node_modules/vite/bin/vite.js build`) — that's a filesystem
  quirk here, not the code.

## If you're building a theme editor

Read `theme-picker` first: it already has next/prev cycling, a preview grid, and an editor surface,
so the interesting question is what a *better* editor looks like rather than how to hook one up.
Worth comparing notes before either of us writes a second one.

Questions or a package you want pulled out into its own repo — say the word.
