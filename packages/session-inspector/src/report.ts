/**
 * The standalone report the panel's "View summary" button opens.
 *
 * One self-contained HTML file: no scripts, no network, light and dark themes,
 * a stat strip, and a card grid that uses one column on a phone and two to four
 * on a wide screen. Everything the panel shows is included, so the report can
 * be read, printed or handed to someone else without the app.
 */

import { relativeAge, type Inspection, type SavedRow, type SessionRule, type SubagentRow } from "./collect";
import { recommend, type Recommendation, type RecommendationThresholds } from "./advice";
import type { ProbeVerdict } from "./rules";

const ESC: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ESC[char] ?? char);
}

function tail(value: string): string {
  const clean = value.replace(/[\\/]+$/, "");
  const cut = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return cut >= 0 ? clean.slice(cut + 1) || clean : clean;
}

const BADGE: Record<string, string> = {
  policy: "FLOOR",
  saved: "SAVED",
  session: "SESSION",
  agent: "AGENT",
  config: "CONFIG",
  builtin: "BUILT-IN",
  default: "DEFAULT",
};

const TONE: Record<string, string> = {
  policy: "#dc503c",
  saved: "#5691ff",
  session: "#b478dc",
  agent: "#e6aa46",
  config: "#7f7f7f",
  builtin: "#7f7f7f",
  default: "#7f7f7f",
};

function badge(origin: string): string {
  const label = BADGE[origin] ?? origin.toUpperCase();
  return `<span class="badge" style="--tone:${TONE[origin] ?? "rgba(127,127,127,1)"}">${esc(label)}</span>`;
}

function effect(effect: string): string {
  return `<span class="effect ${esc(effect)}">${esc(effect)}</span>`;
}

function verdictRows(rows: readonly ProbeVerdict[]): string {
  if (rows.length === 0) return `<p class="empty">Nothing probed.</p>`;
  return rows
    .map(({ probe, verdict }) => {
      const path = verdict.path ? `<span class="path" title="${esc(verdict.path)}">${esc(tail(verdict.path))}</span>` : "";
      return `
        <article class="row">
          <div class="row-head">
            <span class="label">${esc(probe.label)}</span>
            ${effect(verdict.effect)}
          </div>
          <div class="row-meta">
            ${badge(verdict.origin)}
            <code>${esc(verdict.rule.action)} · ${esc(verdict.rule.resource)}</code>
            ${path}
          </div>
          <p class="detail">${esc(verdict.detail)}</p>
        </article>`;
    })
    .join("");
}

function ruleRows(rows: readonly SessionRule[]): string {
  if (rows.length === 0) return `<p class="empty">No rules: the base default ask applies.</p>`;
  return rows
    .map(
      (row) => `
        <article class="rule-row${row.duplicate ? " dim" : ""}">
          <span class="idx">${row.index}</span>
          <code class="rule-text" title="${esc(row.rule.action + " · " + row.rule.resource)}">${esc(row.rule.action)} · ${esc(row.rule.resource)}</code>
          ${effect(row.rule.effect)}
          ${badge(row.origin)}
          ${row.savedID ? `<span class="revoke" title="Revoke it from the Capabilities panel">revocable</span>` : ""}
        </article>`,
    )
    .join("");
}

function savedRows(rows: readonly SavedRow[], now: number): string {
  if (rows.length === 0) return `<p class="empty">Nothing is pre-approved for this project.</p>`;
  return rows
    .map((row) => {
      const flags = row.flags.length > 0 ? `<span class="flags">${esc(row.flags.join(" · "))}</span>` : "";
      return `
        <article class="row">
          <div class="row-head">
            <code class="grow">${esc(row.action)} · ${esc(row.resource)}</code>
            <span class="age">${esc(relativeAge(row.created, now))}</span>
          </div>
          ${flags ? `<div class="row-meta">${flags}</div>` : ""}
        </article>`;
    })
    .join("");
}

function subagentRows(rows: readonly SubagentRow[]): string {
  if (rows.length === 0) return `<p class="empty">This agent can launch no subagents.</p>`;
  return rows
    .map((row) => {
      const weaker =
        row.escalations.length > 0
          ? `<span class="weaker">${row.escalations.length} looser</span>`
          : `<span class="age">same or stricter</span>`;
      const labels =
        row.escalations.length > 0
          ? `<div class="row-meta"><span class="flags">${esc(row.escalations.map((item) => item.label).join(", "))}</span></div>`
          : "";
      return `
        <article class="row">
          <div class="row-head">
            <span class="label">${esc(row.id)}</span>
            ${weaker}
          </div>
          <div class="row-meta"><span class="age">${esc(row.mode)}${row.hidden ? " · hidden" : ""}</span></div>
          ${labels}
        </article>`;
    })
    .join("");
}

function stat(value: number, label: string): string {
  return `<div class="stat"><b>${value}</b><span>${esc(label)}</span></div>`;
}

const SECTION_LABEL: Record<string, string> = {
  paths: "paths",
  commands: "commands",
  rules: "rules",
  saved: "saved approvals",
  subagents: "subagents",
};

function adviceRows(items: readonly Recommendation[]): string {
  if (items.length === 0) return `<p class="empty">No issues at the current thresholds.</p>`;
  return `<div class="advice-grid">${items
    .map(
      (item) => `
        <article class="advice-item ${item.severity}">
          <div class="advice-head">
            <span class="advice-sev">${esc(item.severity)}</span>
            <span class="advice-title">${esc(item.title)}</span>
          </div>
          <p class="advice-detail">${esc(item.detail)}</p>
          <div class="advice-foot">
            ${item.section ? `<a class="advice-link" href="#${esc(item.section)}">Review ${esc(SECTION_LABEL[item.section] ?? item.section)}</a>` : ""}
            ${item.fix ? `<span class="advice-fix">Fixable in the panel</span>` : ""}
          </div>
        </article>`,
    )
    .join("")}</div>`;
}

export function renderReport(
  view: Inspection,
  thresholds: RecommendationThresholds,
  now = Date.now(),
): string {
  const paths = view.verdicts.filter((row) => row.probe.kind === "path");
  const commands = view.verdicts.filter((row) => row.probe.kind === "command");
  const weaker = view.subagents.filter((row) => row.escalations.length > 0).length;
  const broad = view.saved.filter((row) => row.flags.length > 0).length;
  const advice = recommend(view, thresholds, now);
  const generated = new Date(now).toLocaleString();
  const notes = view.notes.map((note) => `<p class="note">${esc(note)}</p>`).join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Capabilities · ${esc(view.agentID)}</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f4f4f6;
    --panel: #ffffff;
    --text: #1b1b1f;
    --muted: #6b6b74;
    --line: rgba(0, 0, 0, 0.11);
    --soft: rgba(0, 0, 0, 0.04);
    --allow: #338a58;
    --ask: #a77419;
    --deny: #c04434;
    --shadow: 0 1px 2px rgba(0, 0, 0, 0.05);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #121214;
      --panel: #1b1b1f;
      --text: #ececf1;
      --muted: #9a9aa4;
      --line: rgba(255, 255, 255, 0.12);
      --soft: rgba(255, 255, 255, 0.05);
      --allow: #67c48c;
      --ask: #e0b25c;
      --deny: #ef7f6f;
      --shadow: 0 1px 2px rgba(0, 0, 0, 0.4);
    }
  }
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  .wrap { max-width: 1720px; margin: 0 auto; padding: clamp(16px, 3vw, 34px); }
  header { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 10px 24px; margin-bottom: 18px; }
  .eyebrow { margin: 0; color: var(--muted); font-size: 11px; font-weight: 650; letter-spacing: 0.12em; text-transform: uppercase; }
  h1 { margin: 2px 0 4px; font-size: clamp(25px, 3.2vw, 38px); line-height: 1.08; letter-spacing: -0.025em; }
  .sub { margin: 0; color: var(--muted); font-size: 12.5px; overflow-wrap: anywhere; }
  .agent { color: var(--text); font-weight: 600; }
  .stamp { margin: 0; color: var(--muted); font-size: 11.5px; text-align: right; }
  .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(118px, 1fr)); gap: 10px; margin-bottom: 16px; }
  .stat { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 12px 14px; box-shadow: var(--shadow); min-width: 0; }
  .stat b { display: block; font-size: clamp(21px, 3.5vw, 29px); line-height: 1.05; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
  .stat span { display: block; margin-top: 3px; color: var(--muted); font-size: 10.5px; font-weight: 600; letter-spacing: 0.07em; text-transform: uppercase; }
  .note { margin: 0 0 12px; padding: 9px 12px; border: 1px solid rgba(230, 170, 70, 0.38); border-radius: 10px; color: var(--ask); font-size: 12px; }
  .advice-card { margin-bottom: 14px; }
  .advice-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 270px), 1fr)); gap: 10px; margin-top: 4px; }
  .advice-item { --tone: var(--muted); min-width: 0; padding: 10px 12px; border: 1px solid var(--line); border-left: 3px solid var(--tone); border-radius: 10px; background: var(--soft); }
  .advice-item.high { --tone: var(--deny); }
  .advice-item.medium { --tone: var(--ask); }
  .advice-item.info { --tone: #5691ff; }
  .advice-head { display: flex; align-items: baseline; gap: 8px; }
  .advice-sev { flex: none; color: var(--tone); font-size: 9px; font-weight: 750; letter-spacing: 0.07em; text-transform: uppercase; }
  .advice-title { font-weight: 650; }
  .advice-detail { margin: 4px 0 0; color: var(--muted); font-size: 11.5px; }
  .advice-foot { display: flex; align-items: center; gap: 10px; margin-top: 6px; }
  .advice-link { color: var(--tone); font-size: 11px; text-decoration: none; }
  .advice-link:hover { text-decoration: underline; }
  .advice-fix { margin-left: auto; color: var(--muted); font-size: 10px; }
  .grid { display: grid; gap: 14px; grid-template-columns: minmax(0, 1fr); align-items: start; }
  @media (min-width: 620px) { .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  @media (min-width: 980px) { .grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
  @media (min-width: 1200px) {
    .grid { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
    .card { padding: 12px 13px 8px; }
    .card h2 .tail { max-width: 42%; }
  }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px 10px; box-shadow: var(--shadow); min-width: 0; }
  .card h2 { display: flex; align-items: baseline; gap: 8px; margin: 0 0 6px; font-size: 15px; letter-spacing: -0.01em; }
  .card h2 .count { color: var(--muted); font-size: 11.5px; font-weight: 500; }
  .card h2 .tail { margin-left: auto; color: var(--muted); font-size: 11px; font-weight: 400; max-width: 48%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row { padding: 8px 0; border-bottom: 1px solid var(--line); }
  .row:last-child { border-bottom: 0; }
  .row-head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
  .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 550; }
  .grow { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .row-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 7px; margin-top: 4px; color: var(--muted); font-size: 10.5px; min-width: 0; }
  .detail { margin: 4px 0 0; color: var(--muted); font-size: 10.5px; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 10.8px; }
  .row-meta code { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .path { flex: none; opacity: 0.8; }
  .effect { flex: none; font-size: 9.5px; font-weight: 750; letter-spacing: 0.07em; text-transform: uppercase; }
  .effect.allow { color: var(--allow); }
  .effect.ask { color: var(--ask); }
  .effect.deny { color: var(--deny); }
  .badge { flex: none; padding: 0 5px; border: 1px solid var(--tone); border-radius: 4px; color: var(--tone); font-size: 8.5px; font-weight: 750; letter-spacing: 0.07em; }
  .age { flex: none; color: var(--muted); font-size: 10px; }
  .flags { color: var(--ask); font-size: 10px; overflow-wrap: anywhere; }
  .weaker { flex: none; color: var(--ask); font-size: 10.5px; }
  .empty { margin: 2px 0 8px; color: var(--muted); font-size: 11.5px; }
  .rules { display: flex; flex-direction: column; }
  .rule-row { display: flex; align-items: center; gap: 6px; padding: 4px 0; border-bottom: 1px solid var(--line); min-width: 0; }
  .rule-row:last-child { border-bottom: 0; }
  .rule-row.dim { opacity: 0.45; }
  .idx { flex: none; width: 24px; color: var(--muted); font-size: 9.5px; text-align: right; font-variant-numeric: tabular-nums; }
  .rule-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .revoke { flex: none; color: var(--muted); font-size: 9px; text-decoration: underline dotted; text-underline-offset: 2px; }
  footer { margin-top: 18px; padding-top: 12px; border-top: 1px solid var(--line); color: var(--muted); font-size: 11px; }
  @media (max-width: 620px) {
    .wrap { padding: 14px; }
    header { align-items: flex-start; }
    .stamp { text-align: left; }
    .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .card { padding: 12px 12px 8px; border-radius: 12px; }
    .card h2 .tail { display: none; }
    .path { display: none; }
  }
  @media print {
    body { background: #fff; }
    .wrap { max-width: none; padding: 0; }
    .card, .stat { box-shadow: none; break-inside: avoid; }
    .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <p class="eyebrow">Session Inspector</p>
      <h1>Capabilities</h1>
      <p class="sub"><span class="agent">${esc(view.agentID)}</span> · ${esc(view.agentMode)} · ${esc(view.directory)}</p>
    </div>
    <p class="stamp">Generated ${esc(generated)}<br>${esc(view.surface === "http" ? "read from the server" : view.surface === "synced" ? "read from the app's synced copy" : "saved approvals unavailable")}</p>
  </header>

  <section class="stats" aria-label="Summary">
    ${stat(paths.length, paths.length === 1 ? "path" : "paths")}
    ${stat(commands.length, commands.length === 1 ? "command" : "commands")}
    ${stat(view.rules.length, view.rules.length === 1 ? "rule" : "rules")}
    ${stat(view.saved.length, view.saved.length === 1 ? "approval" : "approvals")}
    ${stat(view.subagents.length, view.subagents.length === 1 ? "subagent" : "subagents")}
  </section>

  <section class="card advice-card">
    <h2>Recommendations <span class="count">${advice.length} ${advice.length === 1 ? "action" : "actions"}</span></h2>
    ${adviceRows(advice)}
  </section>

  ${notes}

  <main class="grid">
    <section class="card" id="paths">
      <h2>Paths <span class="count">${paths.length}</span><span class="tail" title="${esc(view.directory)}">${esc(view.directory)}</span></h2>
      ${verdictRows(paths)}
    </section>

    <section class="card" id="commands">
      <h2>Commands <span class="count">${commands.length}</span></h2>
      ${verdictRows(commands)}
    </section>

    <section class="card" id="rules">
      <h2>Rules <span class="count">${view.rules.length} in order</span><span class="tail">${view.saved.length} saved</span></h2>
      <div class="rules">${ruleRows(view.rules)}</div>
    </section>

    <section class="card" id="saved">
      <h2>Saved approvals <span class="count">${view.saved.length}${broad > 0 ? " · " + broad + " broad" : ""}</span>${view.pending > 0 ? `<span class="tail">${view.pending} pending now</span>` : ""}</h2>
      ${savedRows(view.saved, now)}
    </section>

    <section class="card" id="subagents">
      <h2>Subagents <span class="count">${view.subagents.length}${weaker > 0 ? " · " + weaker + " looser" : ""}</span></h2>
      ${subagentRows(view.subagents)}
    </section>
  </main>

  <footer>
    Read-only snapshot of the routed session. Saved approvals are the only rules the panel can revoke.
    ${view.sessionRuleCount > 0 ? ` ${view.sessionRuleCount} rule${view.sessionRuleCount === 1 ? "" : "s"} came from the session itself.` : ""}
  </footer>
</div>
</body>
</html>`;
}
