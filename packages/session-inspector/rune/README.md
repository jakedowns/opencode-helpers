> Part of the [opencode-helpers](../../../README.md) monorepo.

# Capabilities — Rune variant

The Rune side of `packages/session-inspector`: a PsychoScript (contract 1.15) plugin (id
`jakedowns-capabilities`) that answers what the routed session can actually do — read `~/.ssh/id_rsa`, run `rm -rf build`, push a
branch — and which rule decides it. Rune does not load Electron `gui-experimental` bundles
([anomalyco/opencode-rune#1633](https://github.com/anomalyco/opencode-rune/issues/1633)), so this is
a second implementation of the same panel, not a build of the first.

Read-only: no permission is written, no model is asked anything, no tokens are spent.

## Install

```sh
sh ../../scripts/install-rune.sh session-inspector
```

Copies this folder to `~/Library/Application Support/rune-opencode/plugins/jakedowns-capabilities`.
Rune asks to enable it once; `Settings › Extensions › Plugins` has Reload.

Open it from the **+** menu of the side panel ("Capabilities"), or with `mod+shift+k`.

Every main section starts collapsed. Click a section header to open it; opening one closes the
previous one (an accordion). Pressing a row inside an open section does not collapse it.

## What it shows

| Section | Question it answers |
|---|---|
| **Paths** | Can this agent read a project file, the project `.env`, `~/.ssh/id_rsa`, `/etc`; can it open a folder outside the workspace? |
| **Commands** | `ls -la`, `git status`, `npm test`, `rm -rf build`, `sqlite3 …`, `sudo -s`, `git push origin main` — allow, ask or deny? |
| **Session rules** | The agent's fully merged, ordered rule array. Last match wins, so the array *is* the resolution. |
| **Saved approvals** | What "Allow always" has accumulated for this project, newest first, with the broad ones flagged (`rm *`, `sqlite3 *`, `git -c *`, `find … -exec`, `env *`, an `external_directory` grant over the home folder). |
| **Subagents** | Every child agent with its own rules, and the ones that allow something this agent must ask for — escalation by delegation. |

Each verdict carries the deciding rule and where it came from:

- **FLOOR** — a `policies` `tool.use` deny. Hard, never prompts, beats everything.
- **SAVED** — a project approval from "Allow always". Beats an `ask`, never a `deny`.
- **SESSION** — a rule set on the session itself (not read by this variant; see the gaps).
- **AGENT** — a rule from `agents.<id>.permissions` in a config file.
- **CONFIG** — a rule from a config document's top-level `permissions`.
- **BUILT-IN** — no config file claims it: the base policy or an agent's built-in rules.
- **DEFAULT** — nothing matched, so the base default `ask` applies.

The order replayed is opencode's own (2.4.2, `packages/core/src/permission.ts`):

```text
agent.permissions ++ session.permissions      last match wins, no match = ask
  → a configured deny is final                saved approvals are not consulted
  → saved approvals (project, allow only)     appended after the configured rules
  → policies tool.use "${action}:${resource}"  deny overrides the array
```

`rules.js` is a line-by-line port of `src/rules.ts` (`rules.luau` beside it is the pre-port version) — `wildcardMatch` (including the `" *"`
quirk that makes `ls *` match bare `ls`), `lastMatch`, `attribute`, `decide`, `buildProbes`,
`verdicts`, `escalations`, `riskFlags`, `ruleRows` — and keeps the TypeScript names in comments.

## Where the data comes from

Four reads through the window's own server, so no port is hardcoded and the database is never
opened (`Server:RequestAsync("GET", path)`, with the query string in `path`):

- `GET /api/agent?location[directory]=…` → the merged, ordered `permissions` array per agent
- `GET /api/config?location[directory]=…` → each config document's `permissions`,
  `agents.*.permissions` and `policies`
- `GET /api/permission/saved?projectID=…` → the project's saved approvals (`projectID` is
  required; without it the API answers `{"data":[]}`)
- `GET /api/permission/session?sessionID=…` → pending requests, counted in the saved section

Fetches run **on open and every 20 s** from a `task.spawn` loop, never in a render:
`RequestAsync` yields and a render may not. The panel only polls while its tab is not closed
(plus once when a new session is routed).

## Difference from the Electron half

- **No `ctx.screen`.** Rune's contribution surface is a panel: `ctx:AddPanel` puts a tab in the
  session's side region (plus a narrow-window view), and there is no full-window screen to draw
  into. The Electron half uses the same `Panel` region, so the layout matches, but nothing here
  can take over the window.
- **No launcher-tile registry.** The Electron half registers a `@jakedowns/opencode-launcher-panel.tiles`
  tile and withdraws its menu row when the Launcher owns the New tab view. Rune has no API that
  enumerates the host's panel menu, so this variant contributes no tile: its panel launcher is the
  only New tab entry.
- **Session-level rules are not read.** The Electron half calls `client.session.get` for the
  session's own `permissions`; this variant stays on the four endpoints above, so the rule array
  is agent rules only (`sessionRuleCount` is 0).
- **Same server, same verdicts.** The arithmetic, probes and evaluation order are identical, so
  a path or command gets the same allow/ask/deny as in the Electron panel.

## Gaps

- **Read-only.** No remove button for a saved approval yet, even though
  `DELETE /api/permission/saved/{id}` exists.
- **No "last used".** The permission table has no such column (#64753), so a row says when it
  was *approved*.
- **Escalation is sampled.** Subagents are compared on the representative paths and commands,
  not every possible resource.
- **Attribution is a guess.** `/api/agent` returns the merged array with no provenance;
  CONFIG/AGENT/BUILT-IN come from matching each rule against the config documents, and agent
  `.md` files' rules read as BUILT-IN.
- **`~/.ssh` needs a home directory.** It is inferred from the workspace path (`/Users/<name>`,
  `/home/<name>`); a workspace elsewhere hides those two rows.
- **macOS path case-insensitivity** is honoured from `App.Platform == "macos"`, for `read`,
  `edit` and `external_directory` only.
