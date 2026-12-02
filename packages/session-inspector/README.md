> Part of the [opencode-helpers](../../README.md) monorepo.

# opencode-session-inspector

What can this session actually do — read `~/.ssh/id_rsa`, run `rm -rf`, push a
branch — and which rule decided that? The inspector shows the verdict, not the
config, for the routed session's project.

A side panel in OpenCode Desktop. Read-only: no writes, no model calls, no
tokens.

## What it shows

| Section | Question it answers |
|---|---|
| **Paths** | Can this agent read a project file, the project `.env`, `~/.ssh/id_rsa`, `/etc`; can it open a folder outside the workspace? |
| **Commands** | `ls -la`, `git status`, `npm test`, `rm -rf build`, `sqlite3 …`, `sudo -s`, `git push origin main` — allow, ask, or deny? |
| **Session rules** | The agent's fully merged, ordered rule array, and the session's own rules appended after it. Last match wins, so the array *is* the resolution. |
| **Saved approvals** | What "Allow always" has accumulated for this project, newest first, with the broad-or-escaping ones flagged (`rm *`, `sqlite3 *`, `git -c *`, `find … -exec`, `env *`, an `external_directory` grant over the home folder). |
| **Subagents** | Every child agent with its own rules, and the ones that allow something this agent must ask for — escalation by delegation. |

Each verdict carries the deciding rule and where it came from:

- **FLOOR** — a `policies` `tool.use` deny. Hard, never prompts, beats everything.
- **SAVED** — a project approval from "Allow always". Beats an `ask`, never a `deny`.
- **SESSION** — a rule set on the session itself (rare).
- **AGENT** — a rule from `agents.<id>.permissions` in a config file.
- **CONFIG** — a rule from a config document's top-level `permissions`.
- **BUILT-IN** — no config file claims it: the base policy or an agent's built-in rules.
- **DEFAULT** — nothing matched, so the base default `ask` applies.

The order it replays is opencode's own (2.4.2, `packages/core/src/permission.ts`):

```text
agent.permissions ++ session.permissions   last match wins, no match = ask
  → a configured deny is final              saved approvals are not consulted
  → saved approvals (project, allow only)   appended after the configured rules
  → policies tool.use "${action}:${resource}"  deny overrides the array
```

## Where the data comes from

Everything is read through the app's own server client — the base URL and its
password come from the running app, so no port is hardcoded and the database is
never opened:

- `GET /api/agent` → the merged, ordered `permissions` array per agent
- `GET /api/config` → each config document's `permissions`, `agents.*.permissions` and `policies`
- `GET /api/permission/saved?projectID=<id>` → the project's saved approvals
  (the `projectID` query param is **required**; without it the API answers
  `{"data":[]}`, which reads like "nothing is saved")
- `GET /api/session/{id}/permission` → pending requests, counted in the header
  of the saved section (they are session-scoped; saved rules are not)

**The constraint, up front (#61767).** A *server* plugin cannot read saved
permissions on 2.4.2: `ctx.permission` covers pending requests only,
`permission.saved.*` is HTTP-only, and no bus event is published when one is
added. This panel is a *window* entry, and the client it receives has both
`permission.saved.list({ projectID })` (HTTP) and a synced
`data.project.permission.list(projectID)` (the TUI plugin surface). It tries the
first, falls back to the second, and says so in the panel when neither exists.
`src/index.ts` is the server half and deliberately does nothing: that is where a
hook would go the day saved permissions reach server plugins.

## Load it

Build the GUI bundle, then add the package to `plugins` in
`~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "package": "/Users/jakedowns/Desktop/linux-mount/opencode-helpers/packages/session-inspector",
  "options": {}
}
```

```sh
cd packages/session-inspector
npm run typecheck
npm run build        # or: npm run build:here on this machine
```

Then open **Capabilities** from the side panel's **+** menu.

## Known limits

- **Read-only.** No remove button for a saved approval yet, even though
  `DELETE /api/permission/saved/{id}` exists. That is the deliberate v1 line.
- **No "last used".** The permission table has no such column (#64753 asks for
  it), so a row says when it was *approved*.
- **Escalation is sampled.** Subagents are compared on the representative paths
  and commands above, not on every possible resource.
- **Attribution is a guess.** `/api/agent` returns the merged array with no
  provenance; CONFIG/AGENT/BUILT-IN come from matching each rule against the
  config documents, and agent `.md` files' rules read as BUILT-IN.
- **`~/.ssh` needs a home directory.** It is inferred from the workspace path
  (`/Users/<name>`, `/home/<name>`); a workspace elsewhere hides those two rows.
- **macOS path case-insensitivity** is honoured only when the user agent says
  Mac, and only for `read`, `edit` and `external_directory`.
