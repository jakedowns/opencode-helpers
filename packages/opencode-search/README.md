> Part of the [opencode-helpers](../../README.md) monorepo.

# opencode-search

<p><a href="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/opencode-search/search.png"><img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/opencode-search/search.png" width="520" alt="Search messages dialog with matching sessions"></a><br><sub>Mock session data, rendered from the real desktop panel.</sub></p>

Find a past session by what was said in it, from the OpenCode TUI.

```
/search-messages deduction limit      # or ⌘⌥P → "Search messages"
```

Results are grouped by session (title, when, a line with the match); Enter opens
that session.

## Why

OpenCode's session picker searches **titles only** (`session.list({ search })`
is a `GLOB` on `session.title`). Message text is in the full-text index, but
nothing in the UI reads it yet.

This plugin reads it directly:

```
session_search (FTS5: title, summary, user_text, assistant_text)
  └─ session_search_document → session_message / session_v2
```

## Requirements

- The `session_search*` tables in `~/.local/share/opencode/opencode.db`. OpenCode
  builds them when the experimental `sqlite_fts` flag is on (on by default in
  local/dev builds); once built, SQLite triggers keep them current.
- `sqlite3` on the PATH (macOS ships it). The DB is opened read-only
  (`file:…?mode=ro`), so a search never writes.
- Set `OPENCODE_DB` to point at another database; `XDG_DATA_HOME` is respected.

## Behaviour

- Plain words are OR'd as **prefixes**, so `brid` finds `bridge`; quotes,
  `term*`, `AND`/`OR`/`NOT` are passed through to FTS5 as typed.
- Ranked by SQLite's `bm25`, best session first, up to 40 sessions and three
  hits' worth of text each.
- All projects, all sessions (including subagents). Nothing is filtered by the
  current directory yet.

## Load

List it in the global `opencode.json(c)`; Desktop reads only that file, and the
CLI picks up a package's TUI part from the same entry.

```jsonc
{
  "plugins": [
    { "package": "/path/to/opencode-helpers/packages/opencode-search", "options": {} }
  ],
}
```

## Build

```bash
npm run build    # vite build → dist/gui-experimental.cjs (what Desktop loads)
```

`node_modules` in this checkout was installed on Linux, so on a Mac the bundled
esbuild is the wrong platform. Point it at a native one:

```bash
ESBUILD_BINARY_PATH=/path/to/node_modules/@esbuild/darwin-arm64/bin/esbuild \
  node ../../node_modules/vite/bin/vite.js build
```

The server and TUI parts are loaded from `src/` and need no build; rebuild only
after changing `src/gui.tsx`.

## What this is not

Not a replacement for the built-in search once OpenCode ships one: this is a
bridge over the index that already exists, until the picker and the SDK endpoint
search message text themselves.
