> Part of the [opencode-helpers](../../../README.md) monorepo.

# Review inbox — Rune variant

The Rune side of `packages/review-panel`: sessions with unread activity, newest first, in a
side panel. Plugin id `jakedowns-inbox` — deliberately not `review`, because Rune already has a
built-in plugin with that id and an installed plugin may not take one.

The window half is `init.js`, a PsychoScript (contract 1.15) plugin: Rune replaced its Luau host,
so `init.luau` stays beside it as the original and is no longer loaded.

## Install

```sh
sh ../../scripts/install-rune.sh review-panel
```

## How "unread" works

Rune's `Session` carries no writable `time.viewed`, so the panel keeps its own marks in the
`marks` store (global): `readAt` is when a session was last read here, and `keep` pins a row so
it survives being opened. A session is unread when it changed after `readAt`, or while kept.
That is the same model the Electron half uses, and it degrades gracefully: no session is ever
hidden, the list just sorts and dots what moved.

## What it does

- Every top-level session (`parentId == null`) from `Sessions.List()`, sorted by `updated`.
- `Open` focuses the tab through `Tabs.Open` and marks it read.
- `Keep` and `Read` write the store. `Sessions.Changed` and `Tabs.Changed` ask for a redraw at
  once; a 4-second tick covers the relative ages ("now" → "5m"), which move with the clock.
- A filter field (`ctx.CreateEditor`) matches title, folder or agent; `Show more` pages 50 at a
  time.
