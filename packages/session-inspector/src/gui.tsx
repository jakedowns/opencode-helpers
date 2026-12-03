/**
 * Session Inspector: for the routed session, what the agent can actually do.
 *
 * Everything is in one panel, under a count grid and collapsible tree nodes:
 *   - the verdict for representative paths and commands, with the rule that
 *     decided each one and where that rule came from;
 *   - the agent's fully merged, ordered rule array, which is the resolution,
 *     with the project's saved approvals appended and revocable in place;
 *   - the saved approvals on their own, and which subagents end up with more
 *     than the agent that can launch them.
 *
 * It never grants a permission and never asks a model anything. The only writes
 * are removing a saved approval and saving the "View summary" report.
 * Loaded from disk, not npm: see "plugins" in ~/.config/opencode/opencode.jsonc.
 */

import { For, Show, createMemo, createResource, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { MenuItem, Panel, Plugin, Registry, type IconName, type MountedSession, type PanelTab } from "@opencode/plugin/gui";
import { Browser } from "@opencode/plugin/gui/browser";
import {
  loadInspection,
  relativeAge,
  revokeSaved,
  type Inspection,
  type InspectorClient,
  type InspectorSource,
  type SavedRow,
  type SessionRule,
  type SubagentRow,
  type SyncedData,
} from "./collect";
import { renderReport } from "./report";
import { ReportRpc, type ReportFile } from "./rpc";
import {
  readThresholds,
  recommend,
  type AdviceSection,
  type Recommendation,
  type RecommendationThresholds,
  type Severity,
} from "./advice";
import type { Effect, ProbeVerdict } from "./rules";

const TAB = "capabilities";
const POLL_MS = 20_000;
const ICON = "shield" as const;

/**
 * The Launcher panel's handoff: it reads these tiles and, while its owner row
 * says it owns the New tab view, this package withdraws its own row below. The
 * ids are fixed so neither package imports the other; without the Launcher the
 * row registers as usual.
 */
type LauncherTile = {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly icon: IconName;
  readonly order: number;
  readonly opened: boolean;
  run(): void;
};
const LauncherTiles = Registry.define<LauncherTile>("@jakedowns/opencode-launcher-panel.tiles");
const LauncherOwner = Registry.define<{ readonly ownsNewTab: boolean }>(
  "@jakedowns/opencode-launcher-panel.owner",
);
const INITIAL_RULES = 14;

const AUDIT_PROMPT = `Audit this session's capabilities.

Source of truth: the Capabilities panel for this session (paths, commands, rules, saved approvals, subagents) and its Recommendations node.

1. Open Capabilities and read the full rule list. Identify the rules that decide the highest-risk verdicts: ~/.ssh, sudo, rm -rf, git push, and external directories.
2. Classify each finding by origin: agent, config, session, saved approval, built-in, or policy floor.
3. Ask me what to do, one question at a time with the question tool. Start with the highest severity. For each, offer: revoke the saved approval, narrow the rule in the named config file, or leave it.
4. Do not change a permission, edit a config, or run a command until I answer. After each answer, state the exact action and re-check the panel.
5. Stop after the first decision and summarize what changed.`;

type SectionKey = AdviceSection | "recommendations" | "audit";

/** One node of the panel's tree: a header that opens and closes its body. */
function Section(props: {
  id?: string;
  title: string;
  meta?: JSX.Element;
  actions?: JSX.Element;
  open: boolean;
  onToggle(): void;
  children: JSX.Element;
}) {
  return (
    <section class="si-section" id={props.id}>
      <div class="si-section-head">
        <button type="button" class="si-section-toggle" aria-expanded={props.open} onClick={() => props.onToggle()}>
          <span class="si-chevron" classList={{ "si-chevron-open": props.open }} aria-hidden="true">
            ▸
          </span>
          <span class="si-section-title">{props.title}</span>
          <Show when={props.meta}>
            <span class="si-section-meta">{props.meta}</span>
          </Show>
        </button>
        <Show when={props.actions}>{props.actions}</Show>
      </div>
      <Show when={props.open}>
        {/* Only the header toggles; rows inside never bubble a collapse. */}
        <div class="si-section-body" onClick={(event) => event.stopPropagation()}>
          {props.children}
        </div>
      </Show>
    </section>
  );
}

const SEVERITY_COLOR: Record<Severity, string> = {
  high: "rgba(220,80,60,1)",
  medium: "rgba(230,170,70,1)",
  info: "rgba(86,145,255,1)",
};

function AdviceRow(props: {
  item: Recommendation;
  revoking: string | null;
  canFix: boolean;
  onShow(section: AdviceSection): void;
  onFix(id: string): void;
}) {
  return (
    <div class="si-advice">
      <span class="si-advice-head">
        <span class="si-advice-severity" style={{ color: SEVERITY_COLOR[props.item.severity] }}>
          {props.item.severity}
        </span>
        <span class="si-advice-title">{props.item.title}</span>
        <Show when={props.item.fix}>
          {(fix) => (
            <Show when={props.canFix}>
              <ConfirmButton
                id={fix().id}
                busy={props.revoking === fix().id}
                disabled={props.revoking !== null}
                label="Fix"
                confirmLabel="Confirm?"
                title="Revoke the saved approval behind this recommendation"
                confirmTitle="Click again to revoke this saved approval"
                onConfirm={props.onFix}
              />
            </Show>
          )}
        </Show>
        <Show when={props.item.section}>
          {(section) => (
            <button
              type="button"
              style={chipButton}
              onClick={(event) => {
                event.stopPropagation();
                props.onShow(section());
              }}
            >
              Show
            </button>
          )}
        </Show>
      </span>
      <span class="si-advice-detail">{props.item.detail}</span>
    </div>
  );
}

/** A two-step control: the first click arms it, the second acts. */
function ConfirmButton(props: {
  id: string;
  busy: boolean;
  disabled: boolean;
  label?: string;
  confirmLabel?: string;
  title?: string;
  confirmTitle?: string;
  onConfirm(id: string): void;
}) {
  const [armed, setArmed] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));

  const click = () => {
    if (props.busy || props.disabled) return;
    if (!armed()) {
      setArmed(true);
      clearTimeout(timer);
      timer = setTimeout(() => setArmed(false), 4000);
      return;
    }
    clearTimeout(timer);
    setArmed(false);
    props.onConfirm(props.id);
  };

  return (
    <button
      type="button"
      class="si-revoke"
      classList={{ "si-revoke-armed": armed() }}
      disabled={props.busy || props.disabled}
      title={armed() ? (props.confirmTitle ?? "Click again to confirm") : (props.title ?? "Revoke this saved approval")}
      aria-label={armed() ? (props.confirmTitle ?? "Confirm") : (props.title ?? "Revoke saved approval")}
      onClick={(event) => {
        event.stopPropagation();
        click();
      }}
    >
      {props.busy ? "…" : armed() ? (props.confirmLabel ?? "Confirm?") : (props.label ?? "×")}
    </button>
  );
}

const muted = { color: "rgba(127,127,127,1)", opacity: "0.9" } as const;

const ellipsis = {
  overflow: "hidden",
  "text-overflow": "ellipsis",
  "white-space": "nowrap",
} as const;

const errorStyle = {
  margin: "10px 6px",
  color: "rgba(220,80,60,1)",
  "font-size": "12.5px",
  "white-space": "pre-wrap",
} as const;

const noteStyle = {
  margin: "0 0 8px",
  padding: "6px 8px",
  border: "1px solid rgba(230,170,70,0.35)",
  "border-radius": "7px",
  color: "rgba(230,170,70,1)",
  "font-size": "11.5px",
  "line-height": "1.4",
} as const;

const chipButton = {
  padding: "1px 7px",
  border: "1px solid rgba(127,127,127,0.32)",
  "border-radius": "999px",
  background: "transparent",
  color: "inherit",
  font: "inherit",
  "font-size": "10.5px",
  cursor: "pointer",
} as const;

const iconButton = {
  width: "24px",
  height: "24px",
  display: "inline-flex",
  "align-items": "center",
  "justify-content": "center",
  border: "1px solid rgba(127,127,127,0.28)",
  "border-radius": "7px",
  background: "transparent",
  color: "inherit",
  cursor: "pointer",
  "font-size": "13px",
  "line-height": "1",
} as const;

const EFFECT_COLOR: Record<Effect, string> = {
  allow: "rgba(96,180,120,1)",
  ask: "rgba(230,170,70,1)",
  deny: "rgba(220,80,60,1)",
};

const BADGE: Record<string, { label: string; color: string }> = {
  policy: { label: "FLOOR", color: "rgba(220,80,60,1)" },
  saved: { label: "SAVED", color: "rgba(86,145,255,1)" },
  session: { label: "SESSION", color: "rgba(180,120,220,1)" },
  agent: { label: "AGENT", color: "rgba(230,170,70,1)" },
  config: { label: "CONFIG", color: "rgba(127,127,127,1)" },
  builtin: { label: "BUILT-IN", color: "rgba(127,127,127,1)" },
  default: { label: "DEFAULT", color: "rgba(127,127,127,1)" },
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function tail(value: string): string {
  const clean = value.replace(/[\\/]+$/, "");
  const cut = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return cut >= 0 ? clean.slice(cut + 1) || clean : clean;
}

function Badge(props: { origin: string }) {
  const badge = () => BADGE[props.origin] ?? { label: props.origin.toUpperCase(), color: "rgba(127,127,127,1)" };
  return (
    <span class="si-badge" style={{ color: badge().color, "border-color": badge().color }}>
      {badge().label}
    </span>
  );
}

function VerdictRow(props: { row: ProbeVerdict }) {
  const rule = () => props.row.verdict.rule;
  return (
    <div class="si-row">
      <span class="si-row-top">
        <span class="si-label">{props.row.probe.label}</span>
        <span class="si-effect" style={{ color: EFFECT_COLOR[props.row.verdict.effect] }}>
          {props.row.verdict.effect}
        </span>
      </span>
      <span class="si-row-bottom" title={props.row.verdict.detail + " · " + rule().action + ": " + rule().resource}>
        <Badge origin={props.row.verdict.origin} />
        <span class="si-rule">
          {rule().action} · {rule().resource}
        </span>
        <Show when={props.row.verdict.path}>
          {(path) => <span class="si-path">{tail(path())}</span>}
        </Show>
      </span>
    </div>
  );
}

function RuleRow(props: {
  row: SessionRule;
  revoking: string | null;
  canRevoke: boolean;
  onRevoke(id: string): void;
}) {
  return (
    <div class="si-rule-row" classList={{ "si-dim": props.row.duplicate }}>
      <span class="si-index">{props.row.index}</span>
      <span class="si-rule" title={props.row.rule.action + ": " + props.row.rule.resource}>
        {props.row.rule.action}
        <span class="si-sep"> · </span>
        {props.row.rule.resource}
      </span>
      <span class="si-effect" style={{ color: EFFECT_COLOR[props.row.rule.effect] }}>
        {props.row.rule.effect}
      </span>
      <Badge origin={props.row.origin} />
      <Show when={props.row.savedID}>
        {(id) => (
          <Show when={props.canRevoke}>
            <ConfirmButton
              id={id()}
              busy={props.revoking === id()}
              disabled={props.revoking !== null}
              onConfirm={props.onRevoke}
            />
          </Show>
        )}
      </Show>
    </div>
  );
}

function SavedLine(props: {
  row: SavedRow;
  revoking: string | null;
  canRevoke: boolean;
  onRevoke(id: string): void;
}) {
  return (
    <div class="si-saved">
      <span class="si-row-top">
        <span class="si-label" title={props.row.resource}>
          {props.row.action} · {props.row.resource}
        </span>
        <span class="si-saved-right">
          <span class="si-age">{relativeAge(props.row.created)}</span>
          <Show when={props.canRevoke}>
            <ConfirmButton
              id={props.row.id}
              busy={props.revoking === props.row.id}
              disabled={props.revoking !== null}
              onConfirm={props.onRevoke}
            />
          </Show>
        </span>
      </span>
      <Show when={props.row.flags.length > 0}>
        <span class="si-flags">{props.row.flags.join(" · ")}</span>
      </Show>
    </div>
  );
}

function SubagentLine(props: { row: SubagentRow }) {
  const weakest = () => props.row.escalations.slice(0, 3).map((item) => item.label).join(", ");
  return (
    <div class="si-subagent">
      <span class="si-row-top">
        <span class="si-label">
          {props.row.id}
          <Show when={props.row.mode !== "subagent"}>
            <span class="si-sep"> · </span>
            <span class="si-dim">{props.row.mode}</span>
          </Show>
        </span>
        <Show
          when={props.row.escalations.length > 0}
          fallback={<span class="si-age">same or stricter</span>}
        >
          <span class="si-weaker">{props.row.escalations.length} looser</span>
        </Show>
      </span>
      <Show when={props.row.escalations.length > 0}>
        <span class="si-flags" title={props.row.escalations.map((item) => item.label).join(", ")}>
          {weakest()}
          {props.row.escalations.length > 3 ? " +" + (props.row.escalations.length - 3) : ""}
        </span>
      </Show>
    </div>
  );
}

function Inspector(props: {
  session: () => MountedSession;
  thresholds: RecommendationThresholds;
  onOpenReport(view: Inspection, session: MountedSession, external: boolean): Promise<void>;
  onCopyPrompt(text: string): Promise<void>;
}) {
  const [showAllRules, setShowAllRules] = createSignal(false);
  const [openSection, setOpenSection] = createSignal<SectionKey | null>(null);
  const [revoking, setRevoking] = createSignal<string | null>(null);
  const [revokeError, setRevokeError] = createSignal<string | null>(null);
  const [reportBusy, setReportBusy] = createSignal(false);
  const [reportError, setReportError] = createSignal<string | null>(null);
  const [auditPrompt, setAuditPrompt] = createSignal(AUDIT_PROMPT);
  const [copying, setCopying] = createSignal(false);
  const [copyError, setCopyError] = createSignal<string | null>(null);

  const source = (): InspectorSource => {
    const current = props.session();
    return {
      client: current.server.client as unknown as InspectorClient,
      data: current.server.data as unknown as SyncedData,
    };
  };

  const [data, { refetch }] = createResource(
    () => props.session().key,
    async () => {
      const current = props.session();
      return loadInspection(source(), {
        sessionID: current.id,
        directory: current.directory,
        ...(current.project?.id ? { projectID: current.project.id } : {}),
      });
    },
  );

  const inspection = (): Inspection | undefined => data();
  const paths = createMemo(() => (data()?.verdicts ?? []).filter((row) => row.probe.kind === "path"));
  const commands = createMemo(() => (data()?.verdicts ?? []).filter((row) => row.probe.kind === "command"));
  const rules = createMemo(() => data()?.rules ?? []);
  const shownRules = createMemo(() => (showAllRules() ? rules() : rules().slice(0, INITIAL_RULES)));
  const savedFlags = createMemo(() => (data()?.saved ?? []).filter((row) => row.flags.length > 0).length);
  const weaker = createMemo(() => (data()?.subagents ?? []).filter((row) => row.escalations.length > 0).length);
  const canRevoke = () => typeof source().client.permission?.saved?.remove === "function";
  const advice = createMemo(() => {
    const view = data();
    return view ? recommend(view, props.thresholds) : [];
  });

  const stats = createMemo(() => {
    const view = data();
    const pathCount = paths().length;
    const commandCount = commands().length;
    const ruleCount = rules().length;
    const approvalCount = view?.saved.length ?? 0;
    const subagentCount = view?.subagents.length ?? 0;
    return [
      { key: "paths", value: pathCount, label: pathCount === 1 ? "path" : "paths" },
      { key: "commands", value: commandCount, label: commandCount === 1 ? "command" : "commands" },
      { key: "rules", value: ruleCount, label: ruleCount === 1 ? "rule" : "rules" },
      { key: "saved", value: approvalCount, label: approvalCount === 1 ? "approval" : "approvals" },
      { key: "subagents", value: subagentCount, label: subagentCount === 1 ? "subagent" : "subagents" },
    ];
  });

  // Accordion: every section starts closed, and opening one closes the last.
  const isOpen = (key: SectionKey) => openSection() === key;
  const toggle = (key: SectionKey) =>
    setOpenSection((current) => (current === key ? null : key));
  const showSection = (key: AdviceSection) => {
    setOpenSection(key);
    requestAnimationFrame(() => {
      document.getElementById("si-section-" + key)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const revoke = (id: string) => {
    if (revoking()) return;
    setRevoking(id);
    setRevokeError(null);
    void (async () => {
      try {
        await revokeSaved(source(), id);
        await refetch();
      } catch (error) {
        setRevokeError(errorText(error));
      } finally {
        setRevoking(null);
      }
    })();
  };

  const viewSummary = (external: boolean) => {
    const view = inspection();
    if (!view || reportBusy()) return;
    const current = props.session();
    setReportBusy(true);
    setReportError(null);
    void (async () => {
      try {
        await props.onOpenReport(view, current, external);
      } catch (error) {
        setReportError(errorText(error));
      } finally {
        setReportBusy(false);
      }
    })();
  };

  const copyAudit = () => {
    if (copying()) return;
    setCopying(true);
    setCopyError(null);
    void (async () => {
      try {
        await props.onCopyPrompt(auditPrompt());
      } catch (error) {
        setCopyError(errorText(error));
      } finally {
        setCopying(false);
      }
    })();
  };

  onMount(() => {
    const timer = setInterval(() => void refetch(), POLL_MS);
    onCleanup(() => clearInterval(timer));
  });

  return (
    <div
      style={{
        display: "flex",
        "flex-direction": "column",
        height: "100%",
        "min-height": "0",
        "font-size": "12.5px",
        "line-height": "1.45",
      }}
    >
      <style>{`
        .si-row, .si-saved, .si-subagent {
          display: grid;
          gap: 2px;
          padding: 6px 4px;
          border-bottom: 1px solid rgba(127, 127, 127, 0.14);
        }
        .si-row-top {
          display: flex;
          align-items: baseline;
          gap: 8px;
          min-width: 0;
        }
        .si-row-bottom {
          display: flex;
          align-items: center;
          gap: 6px;
          min-width: 0;
          color: rgba(127, 127, 127, 1);
          font-size: 11px;
        }
        .si-label {
          flex: 1;
          min-width: 0;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .si-effect {
          flex: none;
          font-size: 10.5px;
          font-weight: 650;
          letter-spacing: 0.06em;
          text-transform: uppercase;
        }
        .si-badge {
          flex: none;
          padding: 0 5px;
          border: 1px solid currentColor;
          border-radius: 4px;
          font-size: 9px;
          font-weight: 650;
          letter-spacing: 0.06em;
          opacity: 0.85;
        }
        .si-rule {
          min-width: 0;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          font-family: ui-monospace, SFMono-Regular, monospace;
          font-size: 10.5px;
        }
        .si-path {
          flex: none;
          font-size: 10.5px;
          opacity: 0.75;
        }
        .si-rule-row {
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 3px 4px;
          border-bottom: 1px solid rgba(127, 127, 127, 0.08);
        }
        .si-rule-row .si-rule { flex: 1; }
        .si-index {
          flex: none;
          width: 22px;
          text-align: right;
          color: rgba(127, 127, 127, 1);
          font-size: 10px;
          font-variant-numeric: tabular-nums;
        }
        .si-dim { opacity: 0.45; }
        .si-sep { opacity: 0.5; }
        .si-age {
          flex: none;
          color: rgba(127, 127, 127, 1);
          font-size: 10.5px;
        }
        .si-saved-right {
          display: flex;
          align-items: center;
          gap: 6px;
          flex: none;
        }
        .si-flags {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          color: rgba(230, 170, 70, 1);
          font-size: 10.5px;
        }
        .si-weaker {
          flex: none;
          color: rgba(230, 170, 70, 1);
          font-size: 10.5px;
        }
        .si-empty { padding: 4px; color: rgba(127, 127, 127, 1); font-size: 11.5px; }

        .si-advice {
          display: grid;
          gap: 3px;
          padding: 7px 4px;
          border-bottom: 1px solid rgba(127, 127, 127, 0.12);
        }
        .si-advice:last-child { border-bottom: 0; }
        .si-advice-head {
          display: flex;
          align-items: baseline;
          gap: 6px;
          min-width: 0;
        }
        .si-advice-severity {
          flex: none;
          font-size: 9px;
          font-weight: 750;
          letter-spacing: 0.07em;
          text-transform: uppercase;
        }
        .si-advice-title {
          flex: 1;
          min-width: 0;
          font-weight: 600;
        }
        .si-advice-detail {
          color: rgba(127, 127, 127, 1);
          font-size: 11px;
        }

        .si-audit-bar {
          display: flex;
          align-items: flex-start;
          gap: 8px;
          padding: 2px 4px 6px;
        }
        .si-audit-hint {
          flex: 1;
          min-width: 0;
          color: rgba(127, 127, 127, 1);
          font-size: 10.5px;
        }
        .si-audit {
          display: block;
          box-sizing: border-box;
          width: 100%;
          min-height: 130px;
          padding: 8px;
          border: 1px solid rgba(127, 127, 127, 0.24);
          border-radius: 8px;
          background: rgba(127, 127, 127, 0.05);
          color: inherit;
          font-family: ui-monospace, SFMono-Regular, monospace;
          font-size: 10.5px;
          line-height: 1.45;
          resize: vertical;
        }

        .si-summary {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(58px, 1fr));
          gap: 6px;
          padding: 6px 0 10px;
        }
        .si-stat {
          min-width: 0;
          padding: 6px 8px;
          border: 1px solid rgba(127, 127, 127, 0.2);
          border-radius: 8px;
          background: rgba(127, 127, 127, 0.05);
        }
        .si-stat-value {
          display: block;
          font-size: 16px;
          font-weight: 650;
          line-height: 1.1;
          font-variant-numeric: tabular-nums;
        }
        .si-stat-label {
          display: block;
          overflow: hidden;
          color: rgba(127, 127, 127, 1);
          font-size: 9.5px;
          font-weight: 600;
          letter-spacing: 0.05em;
          text-overflow: ellipsis;
          text-transform: uppercase;
          white-space: nowrap;
        }

        .si-section { border-bottom: 1px solid rgba(127, 127, 127, 0.14); }
        .si-section:last-child { border-bottom: 0; }
        .si-section-head {
          display: flex;
          align-items: center;
          gap: 6px;
          min-width: 0;
          padding: 8px 2px 5px;
        }
        .si-section-toggle {
          display: flex;
          flex: 1;
          align-items: baseline;
          gap: 6px;
          min-width: 0;
          padding: 0;
          border: 0;
          background: transparent;
          color: inherit;
          font: inherit;
          text-align: left;
          cursor: pointer;
        }
        .si-chevron {
          flex: none;
          display: inline-block;
          width: 10px;
          color: rgba(127, 127, 127, 1);
          font-size: 10px;
          transition: transform 120ms ease;
        }
        .si-chevron-open { transform: rotate(90deg); }
        .si-section-title { flex: none; font-weight: 600; }
        .si-section-meta {
          flex: 1;
          min-width: 0;
          overflow: hidden;
          color: rgba(127, 127, 127, 1);
          font-size: 11px;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .si-section-body {
          margin-left: 5px;
          padding: 2px 0 6px 12px;
          border-left: 1px solid rgba(127, 127, 127, 0.18);
        }
        .si-revoke {
          flex: none;
          min-width: 20px;
          height: 20px;
          padding: 0 5px;
          border: 1px solid rgba(127, 127, 127, 0.28);
          border-radius: 5px;
          background: transparent;
          color: rgba(127, 127, 127, 1);
          font: inherit;
          font-size: 12px;
          line-height: 1;
          cursor: pointer;
        }
        .si-revoke:hover:not(:disabled) {
          border-color: rgba(220, 80, 60, 0.5);
          color: rgba(220, 80, 60, 1);
        }
        .si-revoke-armed {
          border-color: rgba(220, 80, 60, 0.6);
          color: rgba(220, 80, 60, 1);
          font-size: 10.5px;
        }
        .si-revoke:disabled { cursor: default; opacity: 0.55; }
      `}</style>

      <div
        style={{
          display: "flex",
          "flex-wrap": "wrap",
          "align-items": "center",
          gap: "6px",
          padding: "9px 10px",
          "border-bottom": "1px solid rgba(127,127,127,0.22)",
        }}
      >
        <span style={{ "font-weight": "600" }}>Capabilities</span>
        <Show when={inspection()}>
          {(view) => (
            <>
              <span style={{ ...muted, "font-size": "11.5px" }}>{view().agentID}</span>
              <Show when={view().sessionRuleCount > 0}>
                <span style={{ ...muted, "font-size": "11.5px" }}>+{view().sessionRuleCount} session</span>
              </Show>
            </>
          )}
        </Show>
        <span style={{ flex: "1" }} />
        <button
          type="button"
          style={chipButton}
          disabled={!inspection() || reportBusy()}
          onClick={(event) => viewSummary(event.shiftKey)}
          title="View a responsive summary report in the OpenCode browser. Shift-click to open it in your default browser."
        >
          {reportBusy() ? "Opening…" : "View summary"}
        </button>
        <button type="button" onClick={() => void refetch()} title="Re-read permissions" aria-label="Refresh" style={iconButton}>
          ↻
        </button>
      </div>

      <div style={{ flex: "1", "min-height": "0", "overflow-y": "auto", padding: "4px 10px 16px" }}>
        <Show when={data.error}>
          <p style={errorStyle}>Couldn't read permissions. {errorText(data.error)}</p>
        </Show>

        <Show when={!data.error && !data()}>
          <p class="si-empty">Reading permissions…</p>
        </Show>

        <Show when={inspection()}>
          {(view) => (
            <>
              <section class="si-summary" aria-label="Summary">
                <For each={stats()}>
                  {(item) => (
                    <div class="si-stat">
                      <span class="si-stat-value">{item.value}</span>
                      <span class="si-stat-label">{item.label}</span>
                    </div>
                  )}
                </For>
              </section>

              <Show when={reportError()}>
                <p style={errorStyle}>Couldn't open the summary. {errorText(reportError())}</p>
              </Show>

              <Show when={revokeError()}>
                <p style={errorStyle}>Couldn't revoke that approval. {errorText(revokeError())}</p>
              </Show>

              <Section
                id="si-section-recommendations"
                title="Recommendations"
                meta={
                  <>
                    {advice().length} {advice().length === 1 ? "action" : "actions"}
                  </>
                }
                open={isOpen("recommendations")}
                onToggle={() => toggle("recommendations")}
              >
                <Show
                  when={advice().length > 0}
                  fallback={<p class="si-empty">No issues at the current thresholds.</p>}
                >
                  <For each={advice()}>
                    {(item) => (
                      <AdviceRow
                        item={item}
                        revoking={revoking()}
                        canFix={canRevoke()}
                        onShow={showSection}
                        onFix={revoke}
                      />
                    )}
                  </For>
                </Show>
              </Section>

              <For each={view().notes}>{(note) => <p style={noteStyle}>{note}</p>}</For>

              <Section
                id="si-section-paths"
                title="Paths"
                meta={<span title={view().directory}>{view().directory}</span>}
                open={isOpen("paths")}
                onToggle={() => toggle("paths")}
              >
                <For each={paths()}>{(row) => <VerdictRow row={row} />}</For>
              </Section>

              <Section
                id="si-section-commands"
                title="Commands"
                meta={<>{commands().length} probed</>}
                open={isOpen("commands")}
                onToggle={() => toggle("commands")}
              >
                <For each={commands()}>{(row) => <VerdictRow row={row} />}</For>
              </Section>

              <Section
                id="si-section-rules"
                title="Rules"
                meta={
                  <>
                    {rules().length} in order
                    <Show when={view().saved.length > 0}> · {view().saved.length} saved</Show>
                  </>
                }
                actions={
                  <Show when={rules().length > INITIAL_RULES}>
                    <button type="button" style={chipButton} onClick={() => setShowAllRules(!showAllRules())}>
                      {showAllRules() ? "Less" : "All " + rules().length}
                    </button>
                  </Show>
                }
                open={isOpen("rules")}
                onToggle={() => toggle("rules")}
              >
                <Show
                  when={rules().length > 0}
                  fallback={<p class="si-empty">No rules: the base default ask applies.</p>}
                >
                  <For each={shownRules()}>
                    {(row) => (
                      <RuleRow
                        row={row}
                        revoking={revoking()}
                        canRevoke={canRevoke()}
                        onRevoke={revoke}
                      />
                    )}
                  </For>
                </Show>
              </Section>

              <Section
                id="si-section-saved"
                title="Saved approvals"
                meta={
                  <>
                    {view().saved.length} for this project
                    <Show when={savedFlags() > 0}> · {savedFlags()} broad</Show>
                  </>
                }
                actions={
                  <Show when={view().pending > 0}>
                    <span style={{ ...muted, "font-size": "10.5px" }}>{view().pending} pending now</span>
                  </Show>
                }
                open={isOpen("saved")}
                onToggle={() => toggle("saved")}
              >
                <Show
                  when={view().saved.length > 0}
                  fallback={
                    <p class="si-empty">
                      {view().surface === "unavailable"
                        ? "Not readable from this plugin on this build."
                        : "None: nothing is pre-approved for this project yet."}
                    </p>
                  }
                >
                  <For each={view().saved}>
                    {(row) => (
                      <SavedLine
                        row={row}
                        revoking={revoking()}
                        canRevoke={canRevoke()}
                        onRevoke={revoke}
                      />
                    )}
                  </For>
                </Show>
              </Section>

              <Section
                id="si-section-subagents"
                title="Subagents"
                meta={
                  <>
                    {view().subagents.length}
                    <Show when={weaker() > 0}> · {weaker()} with more than this agent</Show>
                  </>
                }
                open={isOpen("subagents")}
                onToggle={() => toggle("subagents")}
              >
                <Show
                  when={view().subagents.length > 0}
                  fallback={<p class="si-empty">This agent can launch no subagents.</p>}
                >
                  <For each={view().subagents}>{(row) => <SubagentLine row={row} />}</For>
                </Show>
              </Section>

              <Section
                id="si-section-audit"
                title="Audit"
                meta={<>prompt for a session</>}
                open={isOpen("audit")}
                onToggle={() => toggle("audit")}
              >
                <div class="si-audit-bar">
                  <span class="si-audit-hint">
                    Copy this into a session to run the audit. It uses the question tool for one decision at a time.
                  </span>
                  <button type="button" style={chipButton} disabled={copying()} onClick={copyAudit}>
                    {copying() ? "Copying…" : "Copy prompt"}
                  </button>
                </div>
                <Show when={copyError()}>
                  <p style={errorStyle}>Couldn't copy the prompt. {errorText(copyError())}</p>
                </Show>
                <textarea
                  class="si-audit"
                  value={auditPrompt()}
                  onInput={(event) => setAuditPrompt(event.currentTarget.value)}
                  rows={9}
                  spellcheck={false}
                  aria-label="Audit prompt"
                />
              </Section>
            </>
          )}
        </Show>
      </div>
    </div>
  );
}

export default Plugin.define({
  i18n: {
    en: {
      title: "Capabilities",
      description: "What this session can read, write, and run",
    },
  },
  setup(ctx) {
    const browser = ctx.use(Browser);
    const thresholds = readThresholds(ctx.options);

    const copyPrompt = async (text: string) => {
      await ctx.system.copy(text);
      ctx.toast.show({
        title: "Audit prompt copied",
        description: "Paste it into a session to start the audit.",
        variant: "success",
        duration: 2500,
      });
    };

    // The pane is the default (a real file:// tab beside the session). A
    // shift-click skips it for the system browser; without a pane, fall back.
    const openReport = async (view: Inspection, session: MountedSession, external: boolean) => {
      const file = (await ctx.client.rpc(ReportRpc).write({
        sessionID: session.id,
        directory: session.directory,
        html: renderReport(view, thresholds),
      })) as ReportFile;
      if (external && ctx.desktop) {
        await ctx.desktop.launch(file.absolute);
        return;
      }
      const live = browser();
      if (live.status === "active" && live.value.canOpen(session, file.relative)) {
        live.value.openFile(session, file.relative);
        return;
      }
      if (ctx.desktop) {
        await ctx.desktop.launch(file.absolute);
        return;
      }
      throw new Error("This window has neither a browser pane nor a desktop launcher.");
    };

    const tab: PanelTab = {
      id: TAB,
      get title() {
        return ctx.t("title");
      },
      closable: "compact",
      fallback: true,
    };

    ctx.add(Panel, {
      id: TAB,
      region: "side",
      width: "narrow",
      mobile: {
        get title() {
          return ctx.t("title");
        },
        order: 36,
        kind: "menu",
        icon: ICON,
      },
      list: (input) => (input.open.includes(TAB) ? [tab] : []),
      render: (input) => (
        <Inspector
          session={() => input.session}
          thresholds={thresholds}
          onOpenReport={openReport}
          onCopyPrompt={copyPrompt}
        />
      ),
    });

    const openPanel = () => {
      const current = ctx.sessions.current();
      if (!current) return;
      ctx.layout.open(ctx.id + ":" + TAB, current, { tab: "select" });
    };
    const panelOpened = () => {
      const current = ctx.sessions.current();
      return !!current && ctx.layout.state(`${ctx.id}:${TAB}`, current) !== "closed";
    };

    ctx.add(LauncherTiles, (): LauncherTile => ({
      id: TAB,
      title: ctx.t("title"),
      description: ctx.t("description"),
      icon: ICON,
      order: 36,
      opened: panelOpened(),
      run: openPanel,
    }));

    ctx.add(MenuItem, (): MenuItem | undefined => {
      if (ctx.list(LauncherOwner).some((owner) => owner.ownsNewTab)) return undefined;
      return {
        menu: "session.panel",
        id: "open",
        title: ctx.t("title"),
        description: ctx.t("description"),
        icon: ICON,
        order: 36,
        run: openPanel,
      };
    });
  },
});
