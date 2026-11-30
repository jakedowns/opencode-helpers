# Media panel for OpenCode Desktop

A session-scoped **Media** panel beside the conversation, like the iOS app's thread media tab: images and videos, files, and links, newest first.

- **Media**: image, video and audio attachments from the session. Audio is included deliberately and labelled "Audio" on its tile.
- **Files**: every other attachment with a filename: documents, archives, code, unknown types.
- **Links**: http(s) URLs found in message text (user text, assistant text, tool output text).

Each list is deduped and newest first. **Media** shows 10 tiles per page with ‹ / › and `Page n / m`; **Files** and **Links** start with 50 rows and **Show all N** reveals 50 more. The counts in the tab bar are the full deduped totals, not the visible page.

The panel asks for a 340 px side region, enough for a two-line link row. Tapping a tile opens a lightbox that pages through the whole media list, not just the visible page.

## What it reads

The panel calls the same client method as agentbook's panel:

~~~ts
props.session.server.client.message.list({ sessionID: props.session.id })
~~~

It walks pages of 200 newest-first (up to 2,000 messages, then shows "Older messages weren't read"), and understands:

- User messages: `text`, and `files` with `mime`, `name`, `data` (base64), and `source` either `{ type: "inline" }` or `{ type: "uri", uri }`.
- User files in the experimental media variant: `uri` as a `media:<sha256>` ref, plus `bytes`, `width` and `height`.
- Assistant messages: `content` parts of type `text` and `tool`; a tool's `state.content` contributes text and `{ type: "file", uri, mime, name }` files.
- Tool files whose `name` is absolute (as Blender and image tools emit) use that name as the path even when `uri` is `data:` or `media:`; the display name is its basename.
- Defensive fallbacks: a `parts` array and parts typed `file`, `image`, `url` or `link` with `url`, `uri`, `data`, `mime` and `name`.
- Times from `message.time.created`, then a part's `time.created` or `at`.

Dedupe key: the local path when known, else the URL (http(s) or `media:`), else a fingerprint of the inline bytes plus mime and name. Newest occurrence wins.

## Caching and scan cost

- One scan per session, keyed by `MountedSession.key` and stored with the session's `time.updated`. Switching back while that stamp is unchanged returns the lists without a request.
- When `time.updated` moves, the newest-first walk stops at the first message id already seen; only the new messages are parsed, then the older lists are merged and deduped. A stamp that moved backwards (revert) starts over.
- Parsing is chunked at 100 messages per tick, yielding with `requestIdleCallback` and an 8 ms timer so a background window still makes progress. A session switch aborts the old scan.
- The cache holds the last two sessions. Inline `data:` bytes are not copied just to fingerprint them, and files never carry a duplicate `data:` URL.
- Refresh forces a full rescan.

## Opening, revealing and jumping

- A local path (from `file://`, an absolute `name`, or the `media:` variant's name) reveals in the system file manager with `ctx.desktop.reveal`; a `false` answer becomes a toast.
- http(s) URLs open with `ctx.system.openExternal`.
- `media:` refs open through the server at `/api/experimental/media/<hash>` when there is no path.
- Inline `data:` bytes with no path and a source message jump to that message instead of showing a dead end.
- Every tile and row carries the absolute path as its `title`, so hover shows where the file lives.

## Lightbox and chat jumps

Clicking a tile with a path (or a remote URL) opens a dark lightbox: image, video or audio centered, with name, type, size and relative time. ‹ / ›, ArrowLeft/ArrowRight page through the full media list; Escape closes. The actions are **Reveal in Finder** (when there is a path), **Open** (http(s)/`media:`), and **Jump to chat** (when the item came from a message).

**Jump to chat** opens the session with `ctx.tabs.open` and uses the app's `message-<id>` anchor. When the message is not mounted yet, the guarded helper scrolls the visible timeline to the top until the anchor appears, flashes its outline, and restores the old scroll position if it never does.

## Build

The workspace node_modules are Linux binaries, so build out of place:

~~~sh
npm run build:here
~~~

That stages into `${TMPDIR}/media-panel-build`, installs, runs Vite, and copies `dist/` back. The result is `dist/gui-experimental.cjs`.

## Load from disk

Point OpenCode's plugin list at this folder (the main session wires this; the package does not edit the user's config):

~~~jsonc
{
  "plugins": ["./packages/media-panel"]
}
~~~

The panel appears in the side region and in the session's **+** panel menu as **Media**, with a matching mobile entry.
