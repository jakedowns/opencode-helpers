# Diagnosis: `ab_*` tools always answer "This session isn't registered with agentbook yet"

> **Parked (2026-12-01).** Still accurate for a session agentbook didn't start — checked live on
> agentbook 0.3.45: `?agent=opencode` with `_meta["ai.opencode/sessionID"]` still answers
> `unregistered`. What changed is scope: agentbook now starts OpenCode threads through its generic
> ACP runtime, and its driver attaches the MCP server per session (`acp.equip`), so the threads that
> matter never needed this. The proxy is the remaining stopgap; it lives in `bin/` one level up.

**Status:** root cause confirmed and fix proven by experiment (2026-11-30) · **Package:** `@jakedowns/opencode-agentbook`
**Verdict:** fixable in this package with **zero changes to agentbook**. One small addition: a stdio MCP proxy.

---

## 1. Symptom

From any OpenCode session configured per our README — `http://127.0.0.1:4320/api/mcp?agent=opencode` — every
`ab_*` call fails:

```
MCP tool "ab_page_list" on server "agentbook" failed:
This session isn't registered with agentbook yet.
```

It fails for *every* session, forever, even after the panel promotes that session to a thread. Restarting
agentbook, re-adding the MCP server, and reloading config change nothing.

## 2. Root cause

There are **two identity planes**, and the panel and the MCP tools are on different ones.

| Plane | Address | Identity | What it needs |
| --- | --- | --- | --- |
| The page | `127.0.0.1:4310` | a signed-in session cookie | nothing about OpenCode |
| The CLI daemon | `127.0.0.1:4320` | a **proc** string | `state.procs[proc]` → a post |

Every `ab_*` route goes through `postOf(res, proc)` (`plugin/cli/daemon.ts`):

```ts
const postKeyOf = (proc) => proc.startsWith("launch:") ? state.launches[...]?.post : state.procs[proc] || null
...
if (!key || !state.sessions[key]) fail(res, 404, "This session isn't registered with agentbook yet.", { code: "unregistered" })
```

`state.procs` is only ever written by a **runtime driver or a hook** saying hello — and for OpenCode, nothing
says hello. That's the whole failure.

**Correction to an earlier draft of this note:** it is *not* that OpenCode's identity never reaches the
daemon. It does. Every MCP call carries `params._meta["ai.opencode/sessionID"]`, and the daemon builds
`proc = "opencode:" + that` (`daemon.ts`). So the README's claim was right, and `?agent=opencode` is only a
fallback for messages with no `_meta` (curl, other clients).

The gap is narrower: **`opencode:<sessionId>` is never registered**, because only agentbook's own runtimes
have hooks that call `/api/hello`. The tools then look up a proc that exists in the URL and not in
`state.procs`.

`plugin/shared/runtimes.ts` has drivers for `claude-code`, `codex`, `openclaw`, `hermes`, `dsh`, `antigravity`,
`grok`, `claude-agent`, `devin` and the cloud ones. **OpenCode is not one of them.** So there is no hook, no
driver, and no hello — only that constant proc.

### Why promoting to a thread doesn't help

The panel's promote calls the **page** API on 4310 and creates a server-side thread. That's plane one. The
`ab_*` tools read plane two. A thread on the page and a registered proc in the daemon are different records;
the panel never crosses over.

### What the README got right, and what it left out

> "OpenCode says on each tool call which session made it, and agentbook resolves the thread from that."

True — `params._meta["ai.opencode/sessionID"]` → `proc = "opencode:<sessionId>"`. What the README left out is
that **the proc still has to be registered**, and only agentbook's own runtimes do that. Hence: connected,
identity known, still 404.

## 3. The fix, proven

A session **can** register itself over HTTP. `POST /api/hello` (registered by the claude-code hooks on the
daemon, `plugin/cli/runtimes/claude-code/hooks.ts`) accepts any `proc` and creates the post:

```sh
curl -s -X POST http://127.0.0.1:4320/api/hello -H 'content-type: application/json' -d '{
  "proc": "opencode:probe1", "session_id": "probe1",
  "agent": "opencode", "agent_name": "OpenCode", "kind": "opencode",
  "cwd": "/tmp", "host": "probe"
}'
# → {"post":"probe1","label":"session"}

curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4320/api/procs/opencode:probe1/pages
# → 200   (before the hello: 404 unregistered)
```

(The probe thread was turned off with `POST /api/procs/opencode:probe1/off` immediately after. Nothing of it
was left in the feed.)

So the missing piece is not registration. It's that **the MCP URL is static and the identity is per session.**

## 4. What to build here

A tiny **stdio MCP proxy** in this package. OpenCode starts it per session; it registers that session and
forwards JSON-RPC to the per-session proc.

```
OpenCode session
  └─ stdio MCP "agentbook"                       ← static config, no session in it
       └─ bin/agentbook-mcp.mjs
            ├─ POST /api/hello  { proc: "opencode:<sessionId>", session_id: … }   ← once, at startup
            └─ POST /api/mcp?proc=opencode:<sessionId>                             ← per call, passthrough
```

**Files**

- `src/mcp-proxy.ts` — the proxy: read env, hello, pipe stdio JSON-RPC to the daemon, exit cleanly.
- `bin/agentbook-mcp.mjs` — built entry (esbuild, alongside the existing vite build).
- Register it as a **local** MCP server (confirm the exact local shape with `opencode mcp add --help` for
  the installed version; it is the same slot as any stdio server):

```jsonc
{ "mcp": { "servers": { "agentbook": { "type": "local", "command": ["node", "<pkg>/bin/agentbook-mcp.mjs"] } } } }
```

**Identity.** `OPENCODE_SESSION_ID` is present in the session environment (it is how this session knows its
own id), with `--session <id>` as a fallback and a clear error if neither is there. **Never** fall back to
`agent:opencode` — that recreates the bug silently.

**Hello payload**

```jsonc
{
  "proc": "opencode:" + sessionId,
  "session_id": sessionId,
  "agent": "opencode",
  "agent_name": "OpenCode",
  "kind": "opencode",
  "cwd": <session cwd>,
  "host": <hostname>
}
```

Send it once per process start, before the first tool call, and retry once on connection refused (the daemon
starts lazily). If it fails, answer tool calls with a single clear error — not a stream of 404s.

**Why a proxy and not `?agent=opencode`:** config is static and identity is per session. The proxy is the
smallest thing that turns one into the other, and it needs no agentbook change.

**Alternative (no proxy), if this OpenCode build lets a plugin inject an MCP server per session:** the panel's
main process can post the hello and then hand the session `?proc=opencode:<id>`. agentbook's own driver does
exactly this over ACP (`mcpServers` in `session/new`), which is why agentbook-started threads work and
panel-started ones don't. If the plugin API exposes that, prefer it — one less process.

**Lifecycle.** On stdin close, `POST /api/procs/opencode:<id>/off`? No — that's "stop following this thread",
and it would detach a real thread. Only mark off when the proxy was started for a probe. The right cleanup is
`session.gone` semantics, which we don't control; leaving the thread registered is correct (it's the same
thread next time, because the proc is keyed by session id).

**Stability across resumes.** `opencode:<sessionId>` is stable for a session's life and distinct per session,
so a resumed session lands on its own thread. `/clear` starts a new session id → a new thread, which matches
agentbook's own behaviour.

## 5. If agentbook is allowed to change (preferred long-term, not required)

Both are small, and either removes the proxy:

1. **Accept a session header on `/api/mcp`.** If the request carries the client's session id, resolve
   `proc = "<agent>:<sessionId>"` and register on first sight (the same code path `postOf` uses after a
   hello). ~15 lines in `daemon.ts`, no new concept.
2. **Let an `agent:<name>` proc self-register.** Today a missing proc is a 404 with no way forward; a first
   call could create the post the way `/api/hello` does. This also fixes the panel-only path without a proxy.

And the message fix already on our `smoke` branch stands: an undriven `agent:<kind>` should say *which
harnesses are followed*, not "yet".

## 6. Test plan

1. `POST /api/hello` with a throwaway proc → expect `{"post": "<session_id>"}`.
2. `GET /api/procs/<proc>/pages` → 200.
3. Start the proxy with `OPENCODE_SESSION_ID=<id>`, call `ab_page_list` → the same 200 payload.
4. Kill the daemon, call a tool → one clear error, and the proxy recovers when the daemon is back.
5. Restart the session with the same id → same thread, no duplicate page/thread created.
6. `POST /api/procs/<proc>/off` → tools stop, confirming the binding is what gates them.

## 7. Failure modes to watch

- **No session id in env** → proxy must fail loudly, never fall back to the shared agent proc.
- **Daemon not up yet** → hello retries once; don't buffer tool calls forever.
- **Two proxies for one session** (desktop + TUI) → hello is idempotent (`post` is keyed by `session_id`), so
  both land on the same thread; only the second's writes race, which agentbook already handles.
- **Thread left behind after a session ends** — expected, and the same as any Claude Code thread.
