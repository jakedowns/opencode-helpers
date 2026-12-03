> Part of the [opencode-helpers](../../../README.md) monorepo.

# Nudges — Rune variant

The Rune side of `packages/nudge-opencode`: the shared nudge gate's telemetry for the
session in front — its state as chips, the counts the gate keeps, and the recent decisions,
newest first. Plugin id **`jakedowns-nudges`**, contract `1.15`.

Rune does not load the Electron `gui-experimental` bundle, so this folder is a second,
read-only implementation of `src/gui.tsx`. Both halves read the same server RPC:

```js
await Server.RpcAsync("opencode-nudge", "nudgeTelemetry", { sessionID: sessionId, limit: 60 });
```

The RPC contract is `src/rpc.ts`; the panel mirrors its fields and keeps the Electron panel's
order: header, state chips, health counts, usage, the standing reminder, then the recent rows.

`init.js` is the PsychoScript (JavaScript) plugin Rune loads; `init.luau` is the pre-port
source kept for reference and is not executed. `Server.RpcAsync` arrived in contract `1.15`,
so this half needs a current Rune build.

## Install

```sh
sh scripts/install-rune.sh nudge-opencode
```

Copies this folder to `~/Library/Application Support/rune-opencode/plugins/jakedowns-nudges`.
Rune asks to enable it once; `Settings › Extensions › Plugins` has Reload.

## What it does

- **Panel** (`id = "main"`, title *Nudges*, order 140) in the session's side region, plus a
  narrow-window More row.
- **Header** — the engine (`shared`), adapter fires, and the number of logged `nudge`
  events, with the telemetry log's size in the tooltip; a slow RPC shows `delayed` instead of
  an error, as the Electron panel does.
- **State chips** — mute (with time left), a standing reminder (severity and age), each grace
  window with nudges skipped, the global gap, the per-stretch cap, or `listening` when none
  applies. Durations and severity map onto `status-*` tokens.
- **Counts** — `counts` (top six), applied reminders by producer (`health.bySource`),
  suppressed attempts by reason (`health.rejects`), and the compliance median when sampled.
- **Usage** — one row per tool: nudges that landed → the agent's uses of that tool, plus the
  skipped count and the rejection reasons.
- **Recent rows** — up to 60 events from `limit`, newest first: direction (`[in]`/`[out]`),
  event name, a one-line summary (producer, id, transition `from → to ×n`, action, severity,
  delivery, reason, tool, agent, description), age, and the reminder text when present.
  Repeated status transitions fold into one row; they are hidden by default behind
  *Show transitions*, matching the Electron panel.
- **Focus** — `onFocus` clears the tab's unread warn/block count and refreshes at once. Before
  that, the count appears in the tab title (`Nudges · 3`) and as a header chip, which is this
  half's version of the Electron tab's amber dot.
- **Polling** — a `task` loop calls the RPC every 15 s, never in a render, and fires a signal;
  the panel's memo keys on the signal's version, so an unchanged snapshot builds nothing.

## Commands

| Where | What |
| --- | --- |
| Palette / `mod+shift+n` | *Nudges: open the gate telemetry* toggles the panel |
| Session + / New tab view | *Nudges* card, from the panel's own launcher (`launcher` defaults to true; there is no `session.panel` menu item) |

## What the Electron panel shows that this leaves out

- **Actions.** *Mute 30m / Unmute*, *Purge*, *Test nudge* and *Clear log* are absent: they call
  `nudgeMute`, `nudgePurge`, `nudgeTest` and `nudgeTruncateLog`, which change the session's
  gate state or delete the log. This variant is a read-only view; use the Electron panel or
  the `nudge` tool for those.
- **The Launcher handoff.** Desktop withdraws its own `session.panel` row while
  `@jakedowns/opencode-launcher-panel` owns the New tab view, through a registry. This variant has
  no menu row to withdraw — the panel's launcher is the only entry — and Rune has no equivalent
  registry to read.
- **The live badge.** Desktop polls for a badge on its tab with a 15 s timer and shows an amber
  dot. Here the same count lives in the tab title and a header chip, and resets on
  `onFocus`; there is no separate navigation badge.
- **A per-session tab.** The Electron panel opens a tab per session, mounted beside the
  conversation. Rune's panel follows the routed session, so switching sessions re-reads the
  new session's snapshot on the next poll (and immediately on focus).
- **Exact colors and 5 s cadence.** Chip colors are semantic (`status-warning`,
  `status-danger`, `status-success`, `status-info`) rather than literal hex, and the poll is
  15 s rather than 5 s.
