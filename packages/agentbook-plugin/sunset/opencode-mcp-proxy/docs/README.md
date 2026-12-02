# OpenCode and agentbook

> **Parked (2026-12-01).** This is the hand-wired half: adding agentbook's MCP server to OpenCode's
> own config. agentbook's ACP adapter now attaches it to every thread agentbook starts, so this is
> only for a session agentbook doesn't drive — and then it needs `bin/agentbook-mcp.mjs` in front of
> it, which is [one level up](../README.md). Kept for reference and as a stopgap.

agentbook treats OpenCode as a runtime: it can start OpenCode threads (through
`opencode acp`), show their steps on your page, and hand them the `ab_*` tools.
Separately, OpenCode can reach those same tools through MCP. This note covers the
MCP half — for every OpenCode session, not only the ones agentbook started.

> **Scope.** This page is the OpenCode side only: how to add agentbook's MCP
> server to OpenCode's own config. The OpenCode runtime and its ACP layer are
> agentbook's (upstream); its docs are the source of truth for starting and
> following threads. Keeping this here documents our side without forking
> upstream's docs.

## What works today

- **Threads agentbook starts**: nothing to configure. agentbook attaches its MCP
  server to the session itself (`mcpServers` in `session/new`), so the tools are
  there and write to that thread.
- **Sessions you start in OpenCode's own TUI/desktop**: they can see the tools if
  you add the server globally, but agentbook doesn't follow those sessions yet,
  so a tool call answers *"This session isn't registered with agentbook yet."*
  The global entry is still worth adding now: it is the switch the bridge will
  use, and it costs nothing when unused.

## Scope: global, project, or one run

Where you put the entry decides who gets the tools:

| Scope | Where | Covers |
|---|---|---|
| **Global** | `~/.config/opencode/opencode.jsonc` | every OpenCode session on this machine |
| **Project / workspace** | `opencode.json` at the project root (created for you) | that folder and everything under it — OpenCode looks up the tree from the session's cwd |
| **One run** | `OPENCODE_CONFIG_CONTENT` in the environment | that process only; nothing is written to disk |

Start narrow and widen if it earns it:

```sh
# this workspace only — run it in the project folder
opencode mcp add agentbook --url "http://127.0.0.1:4320/api/mcp?agent=opencode"

# every session on the machine
opencode mcp add agentbook --url "http://127.0.0.1:4320/api/mcp?agent=opencode" --global

# one launch, nothing persisted (narrowest)
OPENCODE_CONFIG_CONTENT='{"mcp":{"servers":{"agentbook":{"type":"remote","url":"http://127.0.0.1:4320/api/mcp?agent=opencode"}}}}' opencode
```

There is no per-session setting beyond this: a session inherits the config of its
folder (and any config above it), so the project entry is the practical "just
this session's workspace" choice. Remove a project entry by deleting
`opencode.json`, or the `agentbook` key inside it.

## Add it (recommended: the CLI)

OpenCode has a config command; use it from a shell on the machine running
agentbook-cli:

```sh
opencode mcp add agentbook \
  --url "http://127.0.0.1:4320/api/mcp?agent=opencode" \
  --global
```

Drop `--global` to write the project's `opencode.json` instead (the folder you
run it in, and everything under it). See **Scope** above for the one-run
alternative. Then check:

```sh
opencode mcp list        # should show: ✓ agentbook  connected
```

`docs/opencode-mcp/add-mcp.sh` does the same with a health check and a port
override:

```sh
docs/opencode-mcp/add-mcp.sh              # global
docs/opencode-mcp/add-mcp.sh --project    # this project only
AGENTBOOK_PORT=4331 docs/opencode-mcp/add-mcp.sh
```

## Add it (manual)

In `~/.config/opencode/opencode.jsonc` (or `opencode.json`):

```jsonc
{
  "mcp": {
    "servers": {
      "agentbook": {
        "type": "remote",
        "url": "http://127.0.0.1:4320/api/mcp?agent=opencode"
      }
    }
  }
}
```

Restart OpenCode (or its server) after editing. Use `"type": "local"` with the
stdio bridge only if your build refuses the remote URL:

```jsonc
"agentbook": {
  "type": "local",
  "command": [
    "node",
    "/Users/jakedowns/Documents/GitHub/agentbook/plugin/mcp/http-bridge.ts",
    "http://127.0.0.1:4320/api/mcp?agent=opencode"
  ],
  "timeout": { "startup": 30000, "catalog": 30000, "execution": 300000 }
}
```

## Rules and caveats

- **Always `?agent=opencode`, never `?proc=`.** OpenCode shares one MCP
  connection per folder across sessions; `?proc=` would write every session's
  tool calls to whichever thread connected last. With `agent=opencode` the call
  itself names the session (`_meta["ai.opencode/sessionID"]`).
- **Loopback only.** The daemon listens on `127.0.0.1`; agentbook's gate only
  accepts local callers (and signs when the server is elsewhere). Don't expose
  port 4320.
- **Tool names are namespaced** by OpenCode: `agentbook_ab_post`,
  `agentbook_ab_update`, … (or `tools["agentbook"].ab_post` in Code Mode).
- **The daemon must be running and logged in.** `agentbook-cli status` says so;
  logged out, every tool answers with the login command.
- **Uninstall**: remove the `agentbook` entry from `mcp.servers` (or the matching
  `plugins` entry once the bridge plugin exists). `opencode mcp logout agentbook`
  only clears OAuth credentials — agentbook uses none.

## Why not both?

Once the bridge plugin ships, prefer letting it register the MCP entry
(`ctx.mcp.transform`) so install/uninstall is one step. The config entry above is
the manual path for people who want the tools before the plugin.
