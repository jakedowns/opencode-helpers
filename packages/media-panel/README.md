# Media panel for OpenCode Desktop

A session-scoped **Media** panel beside the conversation, like the iOS app's thread media tab: images and videos, files, and links, newest first.

- **Media**: image, video and audio attachments from the session. Audio is included deliberately and labelled "Audio" on its tile.
- **Files**: every other attachment with a filename: documents, archives, code, unknown types.
- **Links**: http(s) URLs found in message text (user text, assistant text, tool output text).

Each list is deduped, newest first, and capped at 50 rows with a **Show all N** control that reveals 50 more at a time. The counts in the tab bar are the full deduped totals, not the capped page.

## What it reads

The panel calls the same client method as agentbook's panel:

~~~ts
props.session.server.client.message.list({ sessionID: props.session.id })
~~~

It walks pages of 200 newest-first (up to 2,000 messages, then shows "Older messages weren't read"), and understands:

- User messages: `text`, and `files` with `mime`, `name`, `data` (base64), and `source` either `{ type: "inline" }` or `{ type: "uri", uri }`.
- User files in the experimental media variant: `uri` as a `media:<sha256>` ref, plus `bytes`, `width` and `height`.
- Assistant messages: `content` parts of type `text` and `tool`; a tool's `state.content` contributes text and `{ type: "file", uri, mime, name }` files.
- Defensive fallbacks: a `parts` array and parts typed `file`, `image`, `url` or `link` with `url`, `uri`, `data`, `mime` and `name`.
- Times from `message.time.created`, then a part's `time.created` or `at`.

Dedupe key: the local path when known, else the URL (http(s) or `media:`), else a fingerprint of the inline bytes plus mime and name. Newest occurrence wins.

## Opening

- http(s) URLs open with `ctx.system.openExternal`.
- Local paths (from `file://` URIs or absolute paths) open with `ctx.desktop.launch`.
- `media:` refs open through the server at `/api/experimental/media/<hash>`.
- A purely inline `data:` attachment has no path, so it shows a toast explaining it can't be opened. The image still previews in the Media grid.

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
