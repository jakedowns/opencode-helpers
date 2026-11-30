# agentbook's MCP server, for OpenCode

agentbook hands its tools (`ab_*`) to an agent over MCP. There are two ways an
OpenCode session gets them.

## Threads agentbook starts: nothing to do

When agentbook starts an OpenCode thread (through `opencode acp`), its driver
attaches the MCP server to that session itself — `mcpServers` in `session/new` —
so the tools are there and write to that thread. The panel's status line may not
show this, because the entry is per session and injected by the driver, not in
OpenCode's config.

For the full setup — global vs project vs one-run, the manual config, the `add-mcp.sh` helper, and uninstalling — see [docs/opencode-mcp/README.md](docs/opencode-mcp/README.md). The short version follows.

## Every other session: add the server yourself

The address is always **`http://127.0.0.1:4320/api/mcp?agent=opencode`** — the
`agent=` form, never `?proc=`. OpenCode says on each tool call which session made
it, and agentbook resolves the thread from that.

Start narrow and widen if it earns it:

```sh
# this workspace only — run it in the project folder
opencode mcp add agentbook --url "http://127.0.0.1:4320/api/mcp?agent=opencode"

# every session on this machine
opencode mcp add agentbook --url "http://127.0.0.1:4320/api/mcp?agent=opencode" --global

# one launch, nothing written to disk
OPENCODE_CONFIG_CONTENT='{"mcp":{"servers":{"agentbook":{"type":"remote","url":"http://127.0.0.1:4320/api/mcp?agent=opencode"}}}}' opencode
```

| Scope | Where it goes | Covers |
|---|---|---|
| Global | `~/.config/opencode/opencode.jsonc` | every OpenCode session on this machine |
| Project | `opencode.json` at the project root | that folder and everything under it |
| One run | `OPENCODE_CONFIG_CONTENT` | that process only |

To remove it: `opencode mcp remove agentbook` (add `--global` if that's where it
went).

## What a tool call needs

A session that agentbook didn't start isn't followed yet, so its `ab_*` calls
answer *"This session isn't registered with agentbook yet."* The MCP being
connected is necessary but not enough; that registration is the next step.

`/mcps` in OpenCode lists the server and its state, and signs it in if it asks.
