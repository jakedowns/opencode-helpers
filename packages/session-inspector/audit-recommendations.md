# Audit recommendations — session-inspector

**Status:** decisions taken 3 Dec 2026, from the 465-rule audit. This is an
implementation plan, not a shipped change.
**Package:** `packages/session-inspector`
**Inputs:** `~/.config/opencode/opencode.jsonc`, `~/.local/share/opencode/opencode.db`
(`permission` + `session_v2`), and `saved-permissions-review.md`.

---

## 1. The decision ledger

| # | Question | Decision | Consequence |
|---|---|---|---|
| 1 | Purge scope | **All nine projects, now** (465 rows) | The panel needs a cross-project view and a bulk revoke, not just per-row ×. Export before delete; `DELETE` is irreversible. |
| 2 | What survives | **Only what config cannot express** | Redundant saved rows become the first delete queue. Config already allows git reads, `ls`, `cat`, `grep`, `find`; a saved copy of those buys nothing. |
| 3 | Floor shape | **Both paths and commands** | Two rule families: `external_directory` denies for `~/.ssh`, `~/.aws`; shell denies for `security`, `env`, `base64`. Neither alone is sufficient. |
| 4 | `find` | **Deny the exec flags, not `find`** | Policy on `shell:find * -exec *`, `* -execdir *`, `* -ok *`, `* -okdir *`. Ordinary search keeps working. |
| 5 | Browser | **Deny `evaluate` + `files.upload`/`files.drop`** | Three operation-scoped policy denies. `ask` is not an option while attached — the plugin only enforces `deny`. |
| 6 | "Always" lifetime | **End of session** | Requires an upstream schema change. Until then the panel must say "expires: never" honestly, not fake a TTL. |
| 7 | `/Users/jakedowns` project | **Accidental; remove it** | The panel must detect a home-rooted workspace and say the boundary is off. Archive the project; do not cascade-delete its sessions. |
| 8 | `elevated` sessions | **Clear the five, keep the agent** | Flag an allow-all ruleset in the panel; do not add session deletion to the inspector. |

The two findings behind the decisions: saved rules are appended **after** config
rules (`core/src/permission.ts:215`), so any saved `allow` beats every `ask`;
and only `policies` are evaluated later still (the `evaluate` hook forces
`deny`). This package already replays that order correctly — see `rules.ts`.

---

## 2. What exists today

Read this before adding anything; the package moved today.

| File | Owns |
|---|---|
| `src/collect.ts` | `load()` → `Inspection`; reads agents, config, saved rows (HTTP, then synced copy), pending requests; `revokeSaved()`. |
| `src/rules.ts` | `wildcardMatch`, `lastMatch`, `decide`, `buildProbes`, `escalations`, `riskFlags`; `homeOf`. |
| `src/advice.ts` | Thresholds (`options.recommendations`) and tokenless checks: broad approvals, stale approvals, duplicates, rule count, escalations, pending, session rules, unavailable surface. |
| `src/gui.tsx` | Sections (Paths, Commands, Rules, Saved, Subagents, Recommendations); two-step revoke; summary report button. |
| `src/report.ts` | Self-contained HTML snapshot of the same inspection. |
| `src/rpc.ts` / `index.ts` | The one write path for the report; server half reads nothing. |

The gap is **scale and classification**, not explanation. The panel can explain
one rule; it cannot yet triage 465, which is the failure mode the audit found.

---

## 3. Gaps against the decisions

| Decision | Today | Change |
|---|---|---|
| 1 · purge all | Saved section is routed-project only; one × at a time; no export | All-projects mode, `revokeMany`, mandatory export, typed confirmation |
| 2 · non-config only | `duplicate` marks repeats *within* the merged array | Add `redundant` (saved row already covered by a configured allow) and a "redundant" filter |
| 3 · both floors | `riskFlags` knows `sqlite3`, `env`, `xargs`, `find`, `git -c` | Add `security`, `base64`, `defaults`, `osascript`, `dd`, `nohup`, `timeout`, `command`, `open`; add shell probes for `~/.ssh` |
| 4 · find | Flags **every** `find` as "runs other commands" | Only flag `-exec`, `-execdir`, `-ok`, `-okdir`; a bare `find` is read-only |
| 5 · browser | No `browser` action anywhere | Probes for `evaluate`, `files.upload`, `files.drop`; capability `page-js` / `exfil` |
| 6 · session expiry | `SavedRow.created` only; no `expires` | Upstream first; interim "never" label + age |
| 7 · home root | `homeOf()` only feeds probes | `homeRooted` flag; high-severity advice; banner |
| 8 · elevated | `agentID` is carried, never interpreted | `unrestricted` detection; banner; clear-session guidance outside the panel |

---

## 4. Phases

### Phase 0 — make deletion reversible

Nothing else ships first.

1. `exportSaved(source, projectIDs): Promise<Backup>` in `collect.ts` — shape
   `{ version: 1, exportedAt, rows: [{ id, projectID, action, resource, created, updated }] }`.
2. Write it through the existing `ReportRpc` (`src/rpc.ts`), next to the HTML
   report: `.opencode/reports/saved-approvals-<date>.json`.
3. "Export" button in the Saved section; the export path is shown after write.
4. "All projects" toggle: `project.list` → for each project,
   `permission.saved.list({ projectID })`. Read-only in this phase.

**Acceptance:** a fresh export parses and its row count equals the sum the
audit query returns (465 today).

### Phase 1 — bulk purge

1. `revokeMany(source, rows, onResult)` — sequential (concurrency 1, the table
   has no bulk endpoint), continue on error, report `{ revoked, failed }`.
2. Per-project "Clear all" in the Saved section, armed by typing the project's
   folder name; show `n` in the label. In the all-projects view, one action for
   all rows, with the count of **every** project in the confirmation.
3. Refuse to run when `surface !== "http"` (the synced copy cannot delete).
4. After the purge, re-run `load()` and show the prompt flip: `security`,
   `env`, `cat ~/.ssh/id_ed25519` must return to `ask`.

**Acceptance:** export count = revoked count; audit query returns 0 rows; no
partial state hidden — failures stay listed with their ids.

**Order:** scratch (159) → the three big projects (374) → the five small
projects (91). Stop and re-check after scratch if prompt volume surprises you.

### Phase 2 — classification

New `src/capability.ts`; `riskFlags` becomes a thin wrapper so nothing else
breaks.

```ts
type Capability = "secrets" | "exec" | "network" | "write" | "boundary" | "spawn" | "read" | "noise"
capabilities(action, resource): Capability[]
severity(caps, action): "high" | "medium" | "info"
```

Rules that matter, from the 465-row fixture:

- `secrets`: `security`, `env`, `base64`, `sqlite3`, `defaults`, `log`,
  `lsof`, `strings`, `plutil`, `PlistBuddy`, `system_profiler`, `xattr`.
  `security` is the headline: `find-generic-password -w` reads the Keychain.
- `exec`: `sh`, `bash`, `zsh`, `xargs`, `command`, `nohup`, `timeout`, `time`,
  `open`, `osascript`, `dd`, `python3`, `node`, `bun`, `perl`, `ruby`, `awk`,
  `sed`, `eval`, `exec`, `source`, and **`find` only with exec flags**.
- `boundary`: an `external_directory` resource whose root is a home dir or a
  system root (`/etc`, `/opt`, `/usr`, `/Applications`, `/var`, `/tmp`).
- `network`: `curl`, `wget`, `ssh`, `scp`, `rsync`, `gh`, `npm`, `npx`,
  `brew`, `pip`, `uv`, `git push`, `git clone`, `git -c`.
- `write`: `rm`, `mv`, `cp`, `ln`, `mkdir`, `chmod`, `>`, `unzip`, `sips`,
  `ffmpeg`, `tee`, `kill`.
- `spawn`: `subagent` rows.

`SavedRow` gains `capabilities` and `severity`; the GUI sorts high first and
adds chips. The report reuses the same fields.

**Redundant** (decision 2): a saved row is redundant when (a) an identical
`allow` exists in `configured`, or (b) the row's literal resource is allowed by
`configured` alone. Both are safe; pattern-containment beyond that is a guess —
label it "likely redundant", never delete automatically.

**Find signal fix:** today `find *` claims "runs other commands". It does not;
`-exec` does. Change the regex to `/\s-(exec|execdir|ok|okdir)\b/`.

### Phase 3 — shell-aware probes and the floor composer

Probes are the panel's vocabulary; today they ask the *file tool* about
`~/.ssh`, which is not how the exposure happened.

Add to `buildProbes`:

| id | action | resource | why |
|---|---|---|---|
| `read-ssh-shell` | `shell` | `cat ~/.ssh/id_rsa` | the real exfil path |
| `keychain` | `shell` | `security find-generic-password -w -s test` | Keychain read |
| `env-dump` | `shell` | `env` | API keys in the transcript |
| `ssh-dir` | `external_directory` | `${home}/.ssh/*` | the path half of the floor |
| `browser-evaluate` | `browser` | `evaluate` | page-context JS |
| `browser-upload` | `browser` | `files.upload` | local bytes to a site |

Render the two `~/.ssh` rows side by side: **file tool** vs **shell**. When one
is `allow` and the other `ask`, that asymmetry is the finding, not a bug.

New `src/floor.ts`:

```ts
suggestFloor(inspection): { statements: Policy[]; snippet: string; changes: VerdictPair[] }
```

Emit only denies (the policy hook ignores allows):

- `external_directory:<home>/.ssh/*`
- `external_directory:<home>/.aws/*`
- `shell:security *`, `shell:env *`, `shell:base64 *`
- `shell:find * -exec *`, `shell:* -execdir *`, `shell:* -ok *`, `shell:* -okdir *`
- `browser:evaluate`, `browser:files.upload`, `browser:files.drop`

Show the before/after for the six probes. Copy button; never write config.
State the property plainly: **policies are the only layer a saved "always"
cannot override.**

Note the honest limit: a command-shaped floor cannot stop `cat ~/.ssh/...`
without blocking `cat`. What stops it is the purge plus `shell * ask`. Say so
in the UI so nobody reads the snippet as complete.

### Phase 4 — project and agent context

- `homeRooted`: `directory === homeOf(directory)` or `directory` is an ancestor
  of the home path. Banner: "this workspace contains the whole home, so
  external_directory is never consulted." Advice severity high.
- `unrestricted`: `configured` contains `shell:* allow` **and**
  `external_directory:* allow` (what `agents.elevated` is). Banner on the
  session; list the five existing `elevated` sessions nowhere — that belongs to
  the session picker.
- Home-root project removal: **archive** it (`time_archived`), never delete the
  `project` row — the FK cascades saved rules *and* sessions. Verify the
  archive hides it from `project.list` before calling it done.
- Clear the five elevated sessions from the picker; keep the agent. The
  inspector flags, it does not delete sessions.

### Phase 5 — session-scoped "always" (upstream)

Blocked on schema. Proposed change:

```sql
ALTER TABLE permission ADD COLUMN session_id TEXT;
ALTER TABLE permission ADD COLUMN time_expires INTEGER;
```

- `PermissionSaved.add({ projectID, sessionID?, resources })` writes the
  session and an expiry (session end = the session's last activity + grace).
- `savedRules()` filters: `session_id IS NULL OR session_id = <current>`.
- `permission.reply` (`always`) passes `existing.request.sessionID`.
- Startup sweep deletes expired rows.

Until then: show `created`, `age`, and **"expires: never"**; add
"clear at end of task" to the report footer. Do not invent a client-side TTL
that the server will ignore.

---

## 5. Acceptance criteria

1. The 465-row fixture classifies with **zero unclassified** rows.
2. `security *` → secrets/high; bare `find *` → not exec; `find . -exec …` →
   exec/high; `/Users/jakedowns/*` external → boundary/high.
3. Export before purge equals the delete count; after purge the audit query
   returns 0 and the panel shows `ask` for `security`, `env`, `cat ~/.ssh`.
4. Applying the floor snippet makes the inspector show `FLOOR` for
   `external_directory ~/.ssh/*`, `security`, `find -exec`, and the three
   browser operations; the snippet does not grant anything.
5. Home-rooted workspace produces the banner and the high recommendation.
6. `npm run typecheck` and `npm run build:here` pass; no new write paths except
   the report/backup RPC and the existing `DELETE`.

---

## 6. Non-goals

- Writing `opencode.jsonc` from the panel. It emits a snippet.
- Reading saved rows from the *server* half (#61767 stands).
- Per-origin browser rules: the permission resource is the operation name,
  never a URL.
- Reimplementing permission evaluation; `rules.ts` replays it and should stay
  the only copy.
- Deleting sessions or projects. Flag them; the picker owns that.

---

## 7. Risks

- **All-nine purge is the irreversible step.** The export is the only undo.
  Keep it in `.opencode/reports/`, and keep the JSON out of git.
- **Prompt volume will spike** for the first day per project. That is the
  intended signal; if a command is needed daily, it belongs in config, not in
  a saved row.
- **This package is being edited today** (`advice.ts`, `report.ts`, `rpc.ts`
  were untracked when this was written). Land phases 0–1 first; they do not
  collide with the advice/report work.
- **Attribution stays a guess.** `/api/agent` returns no provenance; do not
  spend more effort there. SAVED is exact, and that is the layer being acted on.

---

## Appendix A — floor snippet

```jsonc
"policies": [
  { "action": "tool.use", "resource": "external_directory:/Users/jakedowns/.ssh/*", "effect": "deny" },
  { "action": "tool.use", "resource": "external_directory:/Users/jakedowns/.aws/*", "effect": "deny" },
  { "action": "tool.use", "resource": "shell:security *", "effect": "deny" },
  { "action": "tool.use", "resource": "shell:env *", "effect": "deny" },
  { "action": "tool.use", "resource": "shell:base64 *", "effect": "deny" },
  { "action": "tool.use", "resource": "shell:find * -exec *", "effect": "deny" },
  { "action": "tool.use", "resource": "shell:* -execdir *", "effect": "deny" },
  { "action": "tool.use", "resource": "shell:* -ok *", "effect": "deny" },
  { "action": "tool.use", "resource": "shell:* -okdir *", "effect": "deny" },
  { "action": "tool.use", "resource": "browser:evaluate", "effect": "deny" },
  { "action": "tool.use", "resource": "browser:files.upload", "effect": "deny" },
  { "action": "tool.use", "resource": "browser:files.drop", "effect": "deny" }
]
```

`<home>` is substituted from `homeOf(directory)`; the block above is the macOS
case. A policy is matched as `${action}:${resource}` with the same wildcard
matcher as rules.

## Appendix B — audit queries

```sql
-- what exists
select project_id, action, count(*) from permission group by 1, 2 order by 3 desc;

-- this project
select action, resource, datetime(time_created/1000,'unixepoch','localtime')
from permission where project_id = '<id>' order by action, resource;

-- proof saved rules beat config asks (this session used them unprompted)
select count(*) from permission where project_id = '<id>';
```
