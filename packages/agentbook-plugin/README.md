> Part of the [opencode-helpers](../../README.md) monorepo.

# agentbook's panel, in OpenCode Desktop

<p><a href="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/agentbook-plugin/agentbook.png"><img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/agentbook-plugin/agentbook.png" width="420" alt="Agentbook panel beside a mock session"></a><br><sub>Mock session data, rendered from the real desktop panel.</sub></p>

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

## OpenCode (Rune)

`rune/` is the PsychoScript half for Rune (contract 1.15). It is the same panel in
`ui.*` nodes: this session's thread and birdname, its latest page, promote / page /
group, copy link, and the pages and groups the thread is linked to. Actions that
need a sign-in stay visible and say so in place instead of disappearing.

```sh
sh scripts/install-rune.sh agentbook-plugin    # copies rune/ into Rune's plugins folder
```

Rune asks to enable `jakedowns-agentbook` on the first launch, and again after any
of its files change. The panel is also reachable from the palette as
**Agentbook: open panel**.

### Sign-in, and the redirect Rune can't stop at

The desktop half signs in through agentbook's relay by reading `Location` and
`Set-Cookie` from 302s it refuses to follow (`fetch(..., { redirect: "manual" })`).
Rune's `HttpRequest` has no redirect control, so `rune/init.js` tries three
things in order:

1. The same three-hop flow through `Http.FetchAsync`, then **detects** whether the
   host stopped at the 302 (`status` 3xx with a `location`). If it did, this is
   the whole port and no fallback runs.
2. If the host followed the redirect, the same flow through `Process.RunAsync` and
   `curl --max-redirs 0 -D -`, with a cookie jar (`-c`/`-b`) and the
   `tailscale-user-login` header. Missing `curl` and a refused spawn are ordinary
   failures, not crashes.
3. If neither finishes, the panel explains the limitation and asks for a pasted
   `agentbook_session` cookie (`ctx.CreateEditor` + `Store.Value`). The cookie is
   validated against `/api/auth/me` before it is trusted, and agentbook's own
   `?signin=…` reason is shown when there is one.

The cookie is cached in the plugin's `cookie` store, reused, and never logged. A
401/403 from a later call forgets it and runs sign-in once more, so an expired
cookie is a re-auth path rather than a permanent error. The thread URL and
birdname are cached in the `threads` store, so the panel can still name and link a
thread while agentbook is signed out.

### What differs from the desktop half

- Rune's plugin surface has no message client here, so a thread, page or group is
  built from the session's title, id and folder, not its conversation text.
- The Launcher tile and the `LauncherTiles`/`LauncherOwner` registry handoff are
  Electron-only. Rune gets one **Agentbook: open panel** command instead.
- The Electron dialogs' editable title/description step is not reproduced: the
  Rune panel writes directly and confirms the result in place.
- `acpThreadId` keeps the clean `acp-opencode-<session>` branch. The hash branch
  needs SHA-256, which this host does not expose; real OpenCode session ids take
  the clean branch.

### Typecheck

The Rune half is plain CommonJS, checked against the generated contract types:

```sh
node node_modules/typescript/lib/tsc.js --noEmit -p packages/agentbook-plugin/rune/tsconfig.json
```

`rune/tsconfig.json` is the check itself: `allowJs`, `checkJs`, `strict`,
`skipLibCheck`, `lib: ["ES2022"]`, `types: []`, over the rune sources and
`docs/psychoscript/opencode.d.ts` plus `docs/psychoscript/types/*.d.ts`. That
`types: []` matters: the ambient contract declares DOM-adjacent globals that
collide with `lib.dom`.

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
