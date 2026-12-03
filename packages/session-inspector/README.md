> Part of the [opencode-helpers](../../README.md) monorepo.

# opencode-session-inspector

<p><a href="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/session-inspector/capabilities.png"><img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/session-inspector/capabilities.png" width="420" alt="Capabilities panel showing the deciding permission rules"></a><br><sub>Mock session data, rendered from the real desktop panel.</sub></p>

What can this session actually do — read `~/.ssh/id_rsa`, run `rm -rf`, push a
branch — and which rule decided that? The inspector shows the verdict, not the
config, for the routed session's project.

A side panel in OpenCode Desktop. No model calls, no tokens, and no writes
except revoking a saved "Allow always" approval and saving the standalone
summary report.

## What it shows

| Section | Question it answers |
|---|---|
| **Recommendations** | What should I fix first? Tokenless, fixed rules over this snapshot: broad or stale approvals, subagent escalation, duplicate rules, rule volume, pending requests, and high-risk probes that are allowed. Each item links to the section to review. |
| **Paths** | Can this agent read a project file, the project `.env`, `~/.ssh/id_rsa`, `/etc`; can it open a folder outside the workspace? |
| **Commands** | `ls -la`, `git status`, `npm test`, `rm -rf build`, `sqlite3 …`, `sudo -s`, `git push origin main` — allow, ask, or deny? |
| **Rules** | The agent's fully merged, ordered rule array: agent and session rules first, then the project's saved approvals (marked **SAVED**). Last match wins, so the array *is* the resolution. |
| **Saved approvals** | What "Allow always" has accumulated for this project, newest first, with the broad-or-escaping ones flagged (`rm *`, `sqlite3 *`, `git -c *`, `find … -exec`, `env *`, an `external_directory` grant over the home folder). |
| **Subagents** | Every child agent with its own rules, and the ones that allow something this agent must ask for — escalation by delegation. |
| **Audit** | A ready-to-copy prompt for a session. It tells the agent to read this panel, classify the risky rules by origin, and use the question tool one decision at a time. Nothing is injected automatically. |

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

## Using the panel

- A **summary grid** at the top counts paths, commands, rules, approvals and
  subagents. The **Recommendations** node sits directly under it.
- Every section is a **tree node** and starts collapsed. Opening one closes the
  previously open one (accordion). The `All n` / `Less` control inside the Rules
  header only expands the list; it does not collapse the section.
- Clicking a row inside an open section never collapses it; only the section's
  title row toggles.
- A recommendation's **Show** button opens the section that holds the fix and
  scrolls to it. A **Fix** button appears when the recommendation is caused by a
  single saved approval; it arms on the first click and revokes on the second.
- The **Audit** node at the bottom holds an editable prompt. **Copy prompt**
  copies it and shows a toast; paste it into a session yourself. The panel never
  sends it.
- Saved approvals carry a **× revoke** button in both the Rules list and the
  Saved approvals section. The first click arms it (`Revoke?`) and a second
  click within four seconds removes the approval with
  `DELETE /api/permission/saved/{id}`. Agent, config, policy and session rules
  have no remove route and therefore no button.
- **View summary** writes a standalone HTML report to
  `.opencode/reports/capabilities-<session>.html` and opens it as a `file://`
  tab in the OpenCode browser. Shift-click the button to open it in the system
  browser instead. The report is self-contained, follows the light/dark theme,
  and uses a one-column layout on a phone and two to four columns on a wide
  screen.

## Recommendation thresholds

Recommendations are hard-coded checks, not model calls. These are the fixed
probe checks, applied only when the verdict is `allow`:

- `read ~/.ssh/id_rsa` → high
- `sudo -s` → high
- `rm -rf build` → medium
- `git push origin main` → medium
- external-directory over the home folder → medium
- external-directory over the workspace parent → info

The rest are counts with configurable thresholds. Edit the plugin `options` in
`~/.config/opencode/opencode.jsonc`; each check fires at `>=` the number, and
`0` disables it:

```jsonc
{
  "package": "/Users/jakedowns/Desktop/linux-mount/opencode-helpers/packages/session-inspector",
  "options": {
    "recommendations": {
      "broadApprovals": 1,       // saved approvals with broad/escaping flags
      "staleApprovalDays": 30,   // saved approvals older than this
      "ruleCount": 60,           // total ordered rules
      "duplicateRules": 2,       // rules that repeat an earlier action/resource
      "subagentEscalations": 2,  // looser resources before a subagent is flagged
      "pendingRequests": 1,      // permission requests waiting now
      "sessionRules": 1          // session-scoped rules
    }
  }
}
```

The defaults are the values above. Options are read when the plugin starts, so
restart the service after editing them.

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
`src/index.ts` is the server half. It reads nothing; it only exposes the one
RPC the window needs to save the HTML report (`ReportRpc`), because a GUI bundle
has no filesystem access of its own.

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

- **Only saved approvals can be revoked.** `DELETE /api/permission/saved/{id}`
  covers the rows that came from "Allow always". Agent, config, policy and
  session rules are inputs, not stored approvals, so they stay read-only.
- **The report is written into the workspace.** It lives under
  `.opencode/reports/`, one file per session, and is overwritten on each view.
- **No "last used".** The permission table has no such column (#64753 asks for
  it), so a row says when it was *approved*.
- **Recommendations are heuristics.** They are fixed, tokenless rules with
  configurable thresholds, not a proof that a rule is unsafe. A clean list only
  means none of the checks fired.
- **Escalation is sampled.** Subagents are compared on the representative paths
  and commands above, not on every possible resource.
- **Attribution is a guess.** `/api/agent` returns the merged array with no
  provenance; CONFIG/AGENT/BUILT-IN come from matching each rule against the
  config documents, and agent `.md` files' rules read as BUILT-IN.
- **`~/.ssh` needs a home directory.** It is inferred from the workspace path
  (`/Users/<name>`, `/home/<name>`); a workspace elsewhere hides those two rows.
- **macOS path case-insensitivity** is honoured only when the user agent says
  Mac, and only for `read`, `edit` and `external_directory`.
