# Media panel — files test

A plain markdown file for exercising the Media panel's **Files** tab.

Mentioned from the chat as `@MEDIA-FILES-TEST.md`, it arrives as a user attachment:

- `mime`: `text/plain`
- `name`: `MEDIA-FILES-TEST.md`
- `source.uri`: `file:///…/opencode-helpers/MEDIA-FILES-TEST.md`

Expected in the panel:

1. **Files** count goes up by one and a row named `MEDIA-FILES-TEST.md` appears.
2. Clicking the row reveals the file in Finder.
3. Hovering shows the absolute path.
4. Deleting the file and pressing ↻ removes the row (files are checked on refresh).

If the count stays at 0 while the attachment is in the message, the panel did not rescan:
the messages are read once per session and again whenever the session's `time.updated`
or its loaded message count changes.
