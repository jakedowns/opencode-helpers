# Progress — Rune variant

The window half of the progress plugin, for Rune. It reads the trees the plugin's server half
already writes and draws them beside the conversation, plus a pill above the composer that
summarizes the active tree.

Plugin id `jakedowns-progress`.

The server half keeps running unchanged: the Electron panel, the TUI and this panel all read the
same store through the same `opencode-progress` RPC, so progress reported by an agent, the relay
or `progress_touch` shows up here without anything being re-reported.

## Install

```sh
mkdir -p "$HOME/Library/Application Support/rune-opencode/plugins/jakedowns-progress"
cp -R ./* "$HOME/Library/Application Support/rune-opencode/plugins/jakedowns-progress/"
```

Then reload plugins in Rune (or restart the app). The panel appears in a session's + menu under
**Progress**, and in Settings › Shortcuts under the `progress.*` commands.

## Files

| File | What it holds |
|---|---|
| `plugin.toml` | Id, name, contract. No `[[stores]]`: every write goes through the server's RPC. |
| `init.js` | Window half (PsychoScript, contract 1.15): the panel, the composer pill, the commands, the poll and the event hook. |
| `tree.js` | Row shaping, reduced from `src/tree.ts`: text normalization, parent links, rolled-up status and progress, dismissal and revival, sorting, compact suffixes, ages. |
| `rpc.js` | Typed wrappers over the RPC methods this half calls, and the answer unwrapping. |
| `init.luau`, `tree.luau`, `rpc.luau` | The pre-PsychoScript Luau port, kept as reference. Rune loads `init.js`; the `.luau` files no longer run. |

## What it does

**The panel** (side region, 340 pt). One row per task: a status mark (a flat dot by default, or
the emoji family from the indicator-style setting), the title, a block progress bar where the
reporter gave a fraction, the percentage, an age, and the detail on one line. Roots are sorted
most-severe first and children sit indented under their parent. Any row with children has a
chevron on the right; clicking the chevron or the row collapses or expands that subtree. The
footer's **Fold done** toggle (on by default) auto-collapses branches whose tasks are all done or
failed, and expanding one keeps it open. The header's **Settings** button switches the panel to a
settings tab with a **Tree theme** selector (Default, Compact, Ultra compact); **Back** returns to
the tree. Each row has a `×` that dismisses it, and the foot of the panel also has **Dismiss all**,
**Clear finished** and **Hard clear**.

**The pill** above the composer skims the active tree: `(2 · 40%) Build the parser 60%` — root
count and mean progress first, then the most severe root's title and fraction. Clicking it opens
the progress side panel; the host's row-menu popover has not been reliable in Rune 1.15 builds,
and the panel already carries the full tree plus dismiss/clear controls. The pill hides itself
when the session has no tasks, while the panel says so instead.

**Commands**, under the `progress.` prefix so `Commands:Run("<plugin>.<id>")` still reads the
same across plugins — e.g. `jakedowns-progress.progress.clear`:

| Id | What it does |
|---|---|
| `progress.open` | Opens or closes the panel. |
| `progress.swap-layout` | Composer pill or side panel: swaps which surface carries the tree. |
| `progress.clear` | Soft-clears finished and dismissed entries for this session (asks first). |
| `progress.hard-clear-session` | Permanently deletes this session's entries (asks first, shows the bytes freed). |
| `progress.switch-tree-theme` | Pick the tree theme (default, compact, ultra compact); also in the panel's **Settings** tab. |
| `progress.indicator-style` | Flat dots, emoji circles or checkbox emoji; saved locally and to the OpenCode config when the server can reach it. |

## Data and live updates

Everything goes through `Server:RpcAsync("opencode-progress", "<method>", input)`:

- `list` `{ sessionID, scope = "session" }` → `{ entries, notes, updatedAt, revision }`
- `dismiss` `{ key, status }` → `{ ok }` — `key` is the storage key, which may be
  session-scoped; `status` is the rolled-up status at dismiss time, which the server uses for
  revival.
- `clear` `{ sessionID }` → `{ ok, cleared }`
- `hardClearSession` `{ sessionID }` → `{ ok, removed, freedBytes }`
- `stats` `{ sessionID }` → entry counts and bytes, for the delete confirmation
- `setIndicatorStyle` `{ indicatorStyle }` → `{ ok, indicatorStyle, file, error }`

Live updates come from `Server:OnEvent("rpc.opencode-progress.updated")` (and the dot-spelled
`rpc.opencode.progress.updated`, since the prefix is the host's rendering of the id). Events only
shorten the wait: a 2-second `task.wait` poll refreshes every session a surface is drawing, so the
panel stays live on a host that offers no event for the id. A refresh keeps one list call in
flight per session and replaces the snapshot, so a slow answer cannot land out of order.

Dismissals are written optimistically into the snapshot before the RPC, so a row leaves on the
click rather than on the next round trip; a failure toasts and the next list restores the truth.

## What this MVP leaves out

- **Settings.** The panel's **Settings** tab offers only the tree theme (Default, Compact, Ultra
  compact) and calls `setTreeTheme`; there are no per-option rows for the other Electron options
  and no bar-style switch (rows always use block bars).
- **The nudge wizard.** `nudgeList`, `nudgeSet`, `nudgeSetEnabled`, `nudgeClear`, the custom
  nudge commands, and with them the `customNudge` rule authoring.
- **Say notes.** The `notes` array from `list` is ignored: no note rows, no expiry rings, no
  `dismissNote` or `clearNotes`. The second pill is absent too.
- **The task-list mirror.** `taskListStatus` and `toggleTaskListMode` are not wrapped.
- **Hard clear of the whole store** (`hardClearAll`, the type-DELETE prompt). Only this session's
  entries can be deleted from here.
- **Row hover detail.** Electron's ultra-compact rows grow a detail line on hover and clamp
  detail lines per setting; here the detail is always one truncated line under the title.
- **Auto-hide and the success hold.** `showDone`, `successHoldMs` and `autoHideDone` are left at
  their defaults: done entries stay until dismissed or cleared, which is the Electron default too.
- **Two placements, not three.** Electron moves the whole tree into the sidebar; here the panel
  and the pill are separate surfaces, and `progress.swap-layout` toggles which one is the
  summary. The mode is memory-backed and resets with the app, as Electron's is.

One contract note: `Server:RpcAsync` arrived in contract 1.15. On a host that implements only
1.0–1.14 the panel loads, the call fails, and the panel says the progress server did not answer
rather than showing stale rows.
