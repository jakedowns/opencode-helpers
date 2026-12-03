> Part of the [opencode-helpers](../../../README.md) monorepo.

# Message search — Rune variant

The [Rune](https://github.com/anomalyco/opencode-rune) half of `packages/opencode-search`:
find a past session by what was said in it, and open it at the matching message.
Plugin id **`jakedowns-search`** — deliberately not `search`, because an installed plugin may
not take a built-in id.

## Install

```sh
sh scripts/install-rune.sh opencode-search
```

Copies this folder to `~/Library/Application Support/rune-opencode/plugins/jakedowns-search`.
Rune asks to enable it once; `Settings › Extensions › Plugins` has Reload. `plugin.toml`,
`init.js` and `search.js` are all it loads; `init.luau` and `search.luau` stay beside them as
the Luau-era reference, which Rune no longer loads.

## What it does

- **`⌘⌥P`**, **`/search-messages <words>`**, or the palette's *Search messages in past
  sessions*. The slash argument becomes the query, so `/search-messages bridge proposal`
  searches at once.
- **A dialog** with one query field (`ctx.CreateEditor`, so a reopen — and a hot reload — keeps
  what was typed) and the results under it, filtered as you type after a 140 ms pause.
- **`↑` `↓`** move the highlight, **Enter** or a click opens, **Esc** closes (the host's own
  dismissal).
- **Opening a hit** focuses the session's tab through `Tabs.Open({ server, sessionId, focus: true })`
  and then scrolls its timeline to the message that matched, with a brief pulse.
  `ScrollToMessage` is retried for up to two seconds while the tab routes and its timeline mounts;
  if it never answers, the session is still open and the search never blocks.

## Where the search runs

On the server, as in the Electron build: `src/index.ts` registers the RPC and reads the SQLite
full-text index there; a window has no Node to read it with. This half only asks:

```js
await Server.RpcAsync("jakedowns.search", "search", { query: words });
```

The answer is the shape `src/rpc.ts` declares — `{ results: Hit[] }`, each hit
`{ sessionID, messageID?, title, when, category, snippet, at }`. The HTTP RPC endpoint returns a
method's output inside an envelope, `{ output: { results } }`; `search.js` unwraps that (and
`{ data: { output } }`, and a bare `{ results }`) before decoding, skipping malformed rows.
Without the unwrap every body looks like it has no results, so a query silently returns zero
hits. The call goes to the window's current server (`Servers.Current()`), and a hit reopens on
that same server. An empty answer logs the body's keys to the plugin console (`[search] no hits
for …`) so an envelope change shows up there instead of as a silent blank list.

A failed call is a line in the dialog, never a crash: a `try`/`catch` around the RPC, `status: 0`
reads as "no answer from the server", a 404 as "this server does not run the search plugin
(`jakedowns.search`)", and anything else shows the response's error or clipped body.

The port declares `contract = "1.15"`: both `Server.RpcAsync` and the `Timeline` service it
opens hits with are *Since 1.15*, so an older host refuses it outright rather than loading a
half that cannot work.

## What changed from the Electron half

| Electron (`src/gui.tsx`) | Rune |
|---|---|
| `location.hash = "#message-<id>"` plus a `document.querySelector` loop that outlines the message | `Timeline.ScrollToMessage(sessionId, messageId, { highlight: true })`, which pages older history, clears the sticky header and pulses the message itself |
| `ctx.tabs.open({ server: "sidecar", id }, { focus: true })` | `Tabs.Open({ server, sessionId, focus: true })`, with `server` from `Servers.Current()` — Rune keys the app's own server `local` |
| A Solid `SearchDialog` inside `ctx.dialogs.open`, with `createEffect` + `setTimeout` | `ctx.AddDialog` + `ctx.CreateEditor`, with `task.delay` as the debounce and an attempt counter so a slow answer never overwrites a newer one |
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
cd packages/opencode-search/rune
node --check init.js       # exit 0
node --check search.js     # exit 0
```

`node --check` is syntax only (the plugin runs in PsychoScript, not Node). For a real check,
type-check both files against the contract d.ts with `allowJs` + `checkJs` + `strict` and
`"lib": ["ES2022"]`, `"types": []`, as the workspace d.ts declares DOM-adjacent globals:

```sh
node node_modules/typescript/lib/tsc.js --noEmit -p <tsconfig>
```

`search.js` is pure — no host services and no `require` — so it also checks on its own.
