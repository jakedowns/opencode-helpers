> Part of the [opencode-helpers](../../README.md) monorepo.

# agentbook's panel, in OpenCode Desktop

A panel beside a session: its agentbook thread, its name, and the session as a
thread, page or group on agentbook — without leaving the conversation.

```jsonc
// ~/.config/opencode/opencode.jsonc → plugins
{
  "package": "/Users/you/opencode-helpers/packages/agentbook-plugin"
}
```

The app loads `dist/gui-experimental.cjs` from the checkout, so a change to the
panel's code needs a rebuild and a window reload (⌘R). A new config entry needs
`opencode service restart`.

## The `ab_*` tools: nothing to install

agentbook starts OpenCode threads itself over ACP, and its ACP adapter attaches
agentbook's MCP server to every thread it starts (`mcpServers` in `session/new`,
`plugin/cli/runtimes/acp/driver.ts`). Those threads get the `ab_*` tools, writing
to their own thread, with no config on this side. The panel finds them by the id
the ACP adapter gives the thread (`acp-opencode-<session>`), not the session's.

A session **agentbook didn't start** — one from the desktop or the TUI — has no
thread and no tools. The bridge that used to give it both (a stdio proxy that said
hello for its session) is parked in [`sunset/opencode-mcp-proxy/`](sunset/opencode-mcp-proxy/README.md),
with its install notes and the root-cause write-up. It still works; it's out of
the panel's UI because the ACP adapter supersedes it for the threads that matter.

## What the panel does

- **This session's thread** — the thread it already has, its birdname, and a link
  to it. One the ACP adapter started shows up here; so does one the panel made.
- **Open agentbook thread** — write the session's title and description into a new
  thread of your own (a talk), confirmable before it's pushed.
- **Convert to agentbook page / group** — a page or a group brief from the session.
  A page is put on the session's thread when that thread isn't on one already.
- **Linked** — the pages and groups the thread is on.
- Every action confirms in the panel and opens on agentbook.

Main-process work (signing in to the local agentbook, the page API) logs to the
desktop app's log as `agentbook panel: …`, so a failure is visible there and not
only in the window.

## Build

The workspace's root `node_modules` came from a Linux VM, so `npm run build`
can't run `vite` here. Use the package script, which builds in a temp copy:

```sh
sh scripts/build-here.sh        # or: npm run build:here
```

For a typecheck with the same isolated install:

```sh
cd "${TMPDIR:-/tmp}/agentbook-plugin-build" && npx tsc --noEmit -p tsconfig.json
```

`dist/` is gitignored here, even though the app loads it from the checkout.
