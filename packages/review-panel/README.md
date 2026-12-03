> Part of the [opencode-helpers](../../README.md) monorepo.

# Review panel for OpenCode Desktop

<p><a href="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/review-panel/review.png"><img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/review-panel/review.png" width="420" alt="Review panel listing sessions with unread activity"></a><br><sub>Mock session data, rendered from the real desktop panel.</sub></p>

A session-scoped **Review** panel beside the conversation: a compact inbox of the sessions with unread activity, newest first. Opening a session marks it read; a row can be kept unread or marked read from its hover actions.

This is the **unread stack**, not the `session.inbox` message-delivery queue.

## What it lists

The panel asks the server for the newest sessions:

~~~ts
props.session.server.client.session.list({ limit: 100, order: "desc" })
~~~

It accepts both generated shapes — `{ data: SessionInfo[], cursor }` and the SDK's wrapped `{ data: { data, cursor } }` — and fails soft to an empty list. The HTTP page is unioned with the app's event-synced `server.data.session.list()`, so sessions in other locations the client has seen still appear; the merged list is newest first and capped at 100.

Excluded:

- subagent sessions (`parentID`),
- archived sessions (`time.archived`).

Every remaining session has:

- **title** (or "Untitled"),
- **agent** name when the session names one,
- **directory** basename from `location.directory`,
- **relative age** from `time.updated` (`2m`, `3h`, `2d`),
- a **working** hint from `time.busy`/`time.idle` (or the app's live session status).

## Unread, read, and keep

The server exposes no way to write `time.viewed`, so the panel keeps one JSON map in GUI storage, keyed `<server id>\n<session id>`:

~~~ts
{
  readAt: Record<string, number>, // when the panel last marked it read
  keep:   Record<string, number>  // when the user pinned it
}
~~~

- **Unread**: `time.updated > max(time.viewed ?? 0, readAt[key] ?? 0)`. A session with no `viewed` and no local mark is unread.
- **Visible**: `keep[key] !== undefined` **or** unread.
- **Open** a row: open its shell tab with `ctx.tabs.open({ server, id }, { focus: true })` and set `readAt[key] = time.updated`. The app records `viewed` itself; `readAt` covers marking read without opening.
- **Keep unread**: set `keep[key] = time.updated`. The row stays after opening.
- **Mark read**: set `readAt[key] = time.updated` and delete `keep[key]`.

Marks for sessions a complete list no longer returns are dropped opportunistically (a deleted session), keeps expire after 180 days, and both maps are capped (1,000 read marks, 500 keeps). Keys for other servers are left alone.

## Refresh

`createResource` is keyed on the routed session and polls every 4 seconds while mounted; the interval is cleared in `onCleanup`. Opening, Keep unread and Mark read refetch immediately. The store updates reactively, so rows move before the refetch settles.

Rows are capped at 50 with a **Show all N** control that reveals 50 more, like the Media panel.

## Build

The workspace `node_modules` are Linux binaries, so build out of place:

~~~sh
npm run build:here
~~~

That stages into `${TMPDIR}/review-panel-build`, installs for this platform, runs Vite, and copies `dist/` back. The result is `dist/gui-experimental.cjs`.

The panel imports `Schema` from `effect` to describe its store; the app provides `effect` to GUI bundles, so Vite leaves it external.

## Load from disk

Point OpenCode's plugin list at this folder (the main session wires this; the package does not edit the user's config):

~~~jsonc
{
  "plugins": ["./packages/review-panel"]
}
~~~

The panel appears in the side region and in the session's **+** panel menu as **Review**, with a matching mobile entry.
