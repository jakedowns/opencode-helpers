> Part of the [opencode-helpers](../../../README.md) monorepo.

# Message search — Rune variant

The Luau side of `packages/opencode-search`: find a past session by what was said in it, and
open it at the matching message. Plugin id **`jakedowns-search`** — deliberately not `search`,
because an installed plugin may not take a built-in id.

## Install

```sh
sh scripts/install-rune.sh opencode-search
```

Copies this folder to `~/Library/Application Support/rune-opencode/plugins/jakedowns-search`.
Rune asks to enable it once; `Settings › Extensions › Plugins` has Reload. `init.luau`,
`search.luau` and `plugin.toml` are all it loads.

## What it does

- **`⌘⌥P`**, **`/search-messages <words>`**, or the palette's *Search messages in past
  sessions*. The slash argument becomes the query, so `/search-messages bridge proposal`
  searches at once.
- **A dialog** with one query field (`ctx:CreateEditor`, so a reopen — and a hot reload — keeps
  what was typed) and the results under it, filtered as you type after a 140 ms pause.
- **`↑` `↓`** move the highlight, **Enter** or a click opens, **Esc** closes (the host's own
  dismissal).
- **Opening a hit** focuses the session's tab through `Tabs:Open({ server, sessionId, focus = true })`
  and then scrolls its timeline to the message that matched, with a brief pulse.
  `ScrollToMessage` is retried for up to two seconds while the tab routes and its timeline mounts;
  if it never answers, the session is still open and the search never blocks.

## Where the search runs

On the server, as in the Electron build: `src/index.ts` registers the RPC and reads the SQLite
full-text index there; a window has no Node to read it with. This half only asks:

```lua
Server:RpcAsync("jakedowns.search", "search", { query = words })
```

The answer is the shape `src/rpc.ts` declares — `{ results = { Hit } }`, each hit
`{ sessionID, messageID?, title, when, category, snippet, at }` — and `search.luau` decodes it,
skipping malformed rows. The call goes to the window's current server
(`Servers:Current()`), and a hit reopens on that same server.

A failed call is a line in the dialog, never a crash: `pcall` around the RPC, `status = 0` reads
as "no answer from the server", a 404 as "this server does not run the search plugin
(`jakedowns.search`)", and anything else shows the response's error or clipped body.

## What changed from the Electron half

| Electron (`src/gui.tsx`) | Rune |
|---|---|
| `location.hash = "#message-<id>"` plus a `document.querySelector` loop that outlines the message | `Timeline:ScrollToMessage(sessionId, messageId, { highlight = true })`, which pages older history, clears the sticky header and pulses the message itself |
| `ctx.tabs.open({ server: "sidecar", id }, { focus: true })` | `Tabs:Open({ server, sessionId, focus = true })`, with `server` from `Servers:Current()` — Rune keys the app's own server `local` |
| A Solid `SearchDialog` inside `ctx.dialogs.open`, with `createEffect` + `setTimeout` | `ctx:AddDialog` + `ctx:CreateEditor`, with `task.delay` as the debounce and an attempt counter so a slow answer never overwrites a newer one |
| `ui.TextInput` with an `onKeyDown` wrapper for arrows and Enter | `ui.field`; Enter is `onSubmit`, arrows come through `field.keys` → `Editor.KeyPressed` |
| A `Style` contribution widening the app's fixed 280 px input | Not needed: the field is the dialog's width |
| `createSignal` results and `<For>` | one `ui.virtualList` building only the visible rows |
| `ctx.t(...)` with the `i18n` block | English literals, as in the other Rune halves here; no `locales/` shipped |

Two smaller differences:

- Rows keep the server's `when` ("3h ago") and `category` ("Today"), but the Electron picker's
  **category headings** are not reproduced: it is one flat list, in the order the server ranked it.
- Nothing is stored. The Electron plugin keeps no state either, so `plugin.toml` declares no
  `[[stores]]`; the query field's text is the only thing that survives, through the host's editor.

## Verify

```sh
luau-compile --binary rune/init.luau     # exits 0
luau-compile --binary rune/search.luau   # exits 0
luau-analyze --mode=strict rune/search.luau   # exits 0: pure module, no host globals
```

`init.luau` needs the host's globals and `@opencode/*` types, so it is compiled, not analyzed
standalone — the same as the other Rune halves in this repo.
