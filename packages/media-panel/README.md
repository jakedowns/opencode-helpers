> Part of the [opencode-helpers](../../README.md) monorepo.

# Media panel for OpenCode Desktop

<p><a href="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/media-panel/media.png"><img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/media-panel/media.png" width="420" alt="Media panel showing images, a video and links from a mock session"></a><br><sub>Mock session data, rendered from the real desktop panel.</sub></p>

A **Media** panel beside the conversation, like the iOS app's thread media tab: images and videos, files, and links, newest first.

- **Media**: image, video and audio attachments from the session — or from every session on the server. Audio is included deliberately and labelled "Audio" on its tile.
- **Files**: every other attachment with a filename: documents, archives, code, unknown types.
- **Links**: http(s) URLs found in message text (user text, assistant text, tool output text). A row shows the domain and time, then the path over up to three lines; the full URL is its tooltip.

Each list is deduped and newest first. The counts in the tab bar are the full deduped totals, not the visible page. **Files** and **Links** start with 50 rows and **Show all N** reveals 50 more.

The panel asks for a 400 px side region, enough for a three-line link row. Tapping a tile opens a lightbox that pages through the whole media list, not just the visible page.

## The Media tab's controls

A second row under the tabs, Media only:

- **This session** / **All media** switches the media scope. Files and Links stay session-scoped.
- **▦** / **☰** switches the grid and the list. The grid shows 10 tiles per page; the list shows 40 rows with a 34 px still beside the name, type, size and relative time.
- **↻** rescans. In This session it forces the full walk and re-checks the files on disk; in All media it rescans the sessions.

Paging is `‹ / ›` with `Page n / m · N total`, recomputed for the view in use (10 grid, 40 list).

### All media

- Reads the newest 12 sessions from `client.session.list({ limit, order: "desc" })`, then one page (200 messages) of each, in batches of four. Results publish as they arrive, so the grid fills in instead of waiting for the slowest session.
- Merged newest first, one tile per file. Each item remembers the session it came from, so **Jump to chat** opens that session, not the panel's.
- **Scan older sessions** widens the window by 12 each press; the button hides when the server returns fewer sessions than asked for.
- The row shows `Scanning 3 / 12 sessions…`, then `12 sessions`. Switching sessions aborts a scan and clears the results, so another server's media never lands here.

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

Dedupe key: the local path when known, else the URL (http(s) or `media:`), else a fingerprint of the inline bytes plus mime and name. Newest occurrence wins, and a real attachment beats a path that was only mentioned.

### Media named but not attached

Tools that render a video return text naming the file, not a file part, so the panel also harvests **absolute video and audio paths** from message text, tool arguments (`state.input`, JSON-encoded) and tool output text. Extensions: `mp4`, `mov`, `m4v`, `webm`, `mkv`, `avi`, `mp3`, `wav`, `m4a`, `aac`, `ogg`, `flac`, `opus`. Quoted paths keep their spaces, so `/Users/…/JUNK DRAWER/…mp4` survives; quoted URLs and protocol-relative links do not match. At most the newest 60 mentioned items per scan are kept, so a directory listing cannot flood the grid. Images are not harvested: tools already return those as parts, and a frame sequence would bury everything else.

## Missing files

A file a message attached can be deleted later — pasted uploads and tool output live in temp directories that get cleaned. After the messages load (and again on Refresh in This session) every media item with a path is checked with `ctx.screen.current()?.file.exists(path)`, which the host answers by listing the directory on the session's server. Items whose file is gone are hidden from the grid, the counts, the pager and the lightbox. When the file model is not the routed session's, or `exists` is unavailable, the check is skipped and nothing is pruned — it never guesses. In All media the check does not run, since those sessions may belong to other workspaces.

## Caching and scan cost

- One scan per session, keyed by `MountedSession.key` and stored with the session's `time.updated` **and** the number of messages the app has loaded. Both have to match for the cached lists to answer: the stamp alone can lag a message that has already arrived, which used to leave a new attachment out of the panel until a manual refresh.
- When `time.updated` moves, the newest-first walk stops at the first message id already seen; only the new messages are parsed, then the older lists are merged and deduped. A stamp that moved backwards (revert) starts over.
- Parsing is chunked at 100 messages per tick, yielding with `requestIdleCallback` and an 8 ms timer so a background window still makes progress. A session switch aborts the old scan.
- The cache holds the last two sessions. Inline `data:` bytes are not copied just to fingerprint them, and files never carry a duplicate `data:` URL.
- Refresh forces a full rescan. All media passes `pages: 1` to the loader: one page per session is enough for a gallery and keeps a twelve-session scan to twelve requests.

## Long sessions

A session with thousands of messages and hundreds of images must open without taking the window with it:

- **Reading** walks pages of 200 messages, and the parser yields every 100 messages (`requestIdleCallback`, 8 ms timer), so a switch or a scroll is not blocked behind it.
- **Checking files on disk** asks the host a few paths at a time (4), yielding between batches. Each answer is a directory listing on the server; firing a whole session's worth at once was enough to stall the window.
- **The progress bar** sits under the header and says where the work is: `Reading messages 1,200`, `Checking files on disk 40 / 195`, `Scanning sessions 8 / 12`. It disappears when the scan is done, and it is only shown while something is running.
- **An error boundary** wraps the panel: if a render throws, the panel shows the message in place and the conversation around it keeps running.

Workers are not used for this: the cost is HTTP round trips and host IPC, not CPU, so chunked `setTimeout(0)` yields are what keep the window responsive.

## Opening, revealing and jumping

- **Reveal in Finder** calls `ctx.desktop.reveal(path)` first. Only when it answers `false` does the panel ask the file model why: a missing file prunes the tile and says `That file is no longer on disk: …`; otherwise it says Finder could not reveal it. A failed reveal closes the lightbox so the toast is not hidden behind its backdrop.
- http(s) URLs open with `ctx.system.openExternal`.
- `media:` refs open through the server at `/api/experimental/media/<hash>` when there is no path.
- Inline `data:` bytes with no path and a source message jump to that message instead of showing a dead end.
- Every tile and row carries the absolute path as its `title`, so hover shows where the file lives.

## Lightbox and chat jumps

Clicking a tile with a path (or a remote URL) opens a dark lightbox: image, video or audio centered, with name, type, size and relative time. ‹ / ›, ArrowLeft/ArrowRight page through the full media list; Escape or a click on the backdrop (never on the panel) closes it. The actions are **Reveal in Finder** (when there is a path), **Open** (http(s)/`media:`), and **Jump to chat** (when the item came from a message).

Two things here are not obvious and cost an afternoon each if missed:

- The app's dialog layer (`[data-component=dialog-v2]`) is `pointer-events: none`; only the app's own dialog container opts back in. Plugin content inherits "no clicks", so the lightbox sets `pointer-events: auto` on its backdrop or every control inside it is dead.
- Solid's JSX `onClick` is delegated at the document. The lightbox binds its controls with native listeners instead, so they do not depend on the event surviving whatever the dialog host does on the way up.

**Jump to chat** opens the item's session with `ctx.tabs.open` and uses the app's `message-<id>` anchor. When the message is not mounted yet, the guarded helper scrolls the visible timeline to the top until the anchor appears, flashes its outline, and restores the old scroll position if it never does.

## Known limitation: `file://` in the renderer

The app's renderer refuses `file://` resources (the log shows `Not allowed to load local resource: file://…`), so an item whose only source is a path cannot preview: a harvested video shows the tile and the lightbox frame, but plays nothing. Items that also carry inline `data:` bytes (most images) preview normally, and every item can still be revealed in Finder or jumped back to.

## Build

The workspace node_modules are Linux binaries, so build out of place:

~~~sh
npm run build:here
~~~

That stages into `${TMPDIR}/media-panel-build`, installs, runs Vite, and copies `dist/` back. The result is `dist/gui-experimental.cjs`. A window reload (⌘R) picks it up.

Every build bakes its start time in as `__MEDIA_BUILD__`, shown in the panel footer as `media panel · app 2.4.3 · build Dec 1, 19:18:42`. That is the fastest check that a reload actually loaded the new bundle: if the stamp is old, the window kept the previous one.

## Load from disk

Point OpenCode's plugin list at this folder (the main session wires this; the package does not edit the user's config):

~~~jsonc
{
  "plugins": ["./packages/media-panel"]
}
~~~

The panel appears in the side region and in the session's **+** panel menu as **Media**, with a matching mobile entry.
