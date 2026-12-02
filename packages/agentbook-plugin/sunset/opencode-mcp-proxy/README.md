# Parked: the OpenCode MCP proxy

**Why this is here.** Before agentbook shipped its ACP runtime, an OpenCode session that agentbook
hadn't started had no way to reach the `ab_*` tools: the MCP address is static and the identity is
per session, so every call answered *"This session isn't registered with agentbook yet."* The proxy
in `bin/` fixed that by registering the one session it was started for, then forwarding to that
session's proc.

Upstream now starts OpenCode threads itself (`opencode acp`, `plugin/cli/runtimes/acp/driver.ts`)
and hands each one agentbook's MCP server in `session/new`, so the threads that matter have the
tools with nothing to configure. The panel therefore no longer asks anyone to install anything, and
this path is parked rather than deleted — it still works, and it is the stopgap to reach for if a
session agentbook *doesn't* drive ever needs the tools.

Nothing here runs unless it's wired up by hand (below). Nothing in `src/` imports it.

**Unchanged as of agentbook 0.3.45** (checked live): `POST /api/mcp?agent=opencode` with
`_meta["ai.opencode/sessionID"]` still answers `unregistered` for a session agentbook didn't start,
so this remains the only bridge for one. With the `private_terminals` setting on, agentbook refuses
such a session a thread (`KEPT_OFF`), and the proxy can't help.

## Reviving it

1. Wire the stdio proxy into `~/.config/opencode/opencode.jsonc` in place of any remote entry:

```jsonc
{
  "mcp": {
    "servers": {
      "agentbook": {
        "type": "local",
        "command": ["node", "<this package>/sunset/opencode-mcp-proxy/bin/agentbook-mcp.mjs"]
      }
    }
  }
}
```

2. Restart the service (`opencode service restart`) — OpenCode reads the plugin and MCP list at
   startup — and check `ab_page_list` from a session.
3. Un-comment the `sunset:` blocks in `src/contract.ts`, `src/main.ts` and `src/gui.tsx` (the
   `help` Ipc method and the panel's "Agentbook MCP: … install it" line), then rebuild.
4. Clean up after a probe with `POST /api/procs/opencode:<id>/off`; leave real threads alone.

## How the proxy works

```
OpenCode session
  └─ stdio "agentbook"  (configured once, no session in it)
       └─ bin/agentbook-mcp.mjs
            ├─ POST /api/hello              once, at startup: proc = opencode:<sessionId>
            └─ POST /api/mcp?proc=<proc>    per message: passthrough
```

No dependencies on purpose: it must run from a bare `node`. `OPENCODE_SESSION_ID` (set by
OpenCode, `--session <id>` overrides it) says which session it belongs to; `AGENTBOOK_DAEMON`
overrides the daemon address (default `http://127.0.0.1:4320`). It never falls back to
`agent:opencode` — that proc is shared by every session and is never registered, which is the bug
this exists to fix.

## More

- `docs/README.md` — the manual setup this used to require: global vs project vs one-run, the
  `opencode mcp add` form, and uninstalling.
- `docs/add-mcp.sh` — the helper that writes that config (still points at `?agent=opencode`, which
  only works alongside `bin/`).
- `docs/mcp-unregistered-diagnosis.md` — the root-cause write-up, with the live tests that proved
  the fix. Read it before assuming anything above still holds; it's the map of the two identity
  planes (page vs daemon proc).
