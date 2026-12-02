/**
 * Session Inspector: for the routed session, what the agent can actually do.
 *
 * Three answers, one panel:
 *   - the verdict for representative paths and commands, with the rule that
 *     decided each one and where that rule came from;
 *   - the agent's fully merged, ordered rule array, which is the resolution;
 *   - the project's saved approvals, and which subagents end up with more than
 *     the agent that can launch them.
 *
 * Read-only: it never writes a permission, and never asks a model anything.
 * Loaded from disk, not npm: see "plugins" in ~/.config/opencode/opencode.jsonc.
 */

import { For, Show, createMemo, createResource, createSignal, onCleanup, onMount } from "solid-js";
import { MenuItem, Panel, Plugin, Registry, type IconName, type MountedSession, type PanelTab } from "@opencode/plugin/gui";
import {
  loadInspection,
  relativeAge,
  type Inspection,
  type InspectorClient,
  type InspectorSource,
  type SavedRow,
  type SessionRule,
  type SubagentRow,
  type SyncedData,
} from "./collect";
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

const sectionTitle = {
  display: "flex",
  "align-items": "baseline",
  gap: "6px",
  padding: "14px 2px 4px",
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

function RuleRow(props: { row: SessionRule }) {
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
    </div>
  );
}

function SavedLine(props: { row: SavedRow }) {
  return (
    <div class="si-saved">
      <span class="si-row-top">
        <span class="si-label" title={props.row.resource}>
          {props.row.action} · {props.row.resource}
        </span>
        <span class="si-age">{relativeAge(props.row.created)}</span>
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

function Inspector(props: { session: () => MountedSession }) {
  const [showAllRules, setShowAllRules] = createSignal(false);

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
      `}</style>

      <div
        style={{
          display: "flex",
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
              <For each={view().notes}>{(note) => <p style={noteStyle}>{note}</p>}</For>

              <div style={sectionTitle}>
                <span style={{ "font-weight": "600" }}>Paths</span>
                <span style={{ ...muted, "font-size": "11px" }}>{view().directory}</span>
              </div>
              <For each={paths()}>{(row) => <VerdictRow row={row} />}</For>

              <div style={sectionTitle}>
                <span style={{ "font-weight": "600" }}>Commands</span>
              </div>
              <For each={commands()}>{(row) => <VerdictRow row={row} />}</For>

              <div style={sectionTitle}>
                <span style={{ "font-weight": "600" }}>Session rules</span>
                <span style={{ ...muted, "font-size": "11px" }}>{rules().length} in order</span>
                <span style={{ flex: "1" }} />
                <Show when={rules().length > INITIAL_RULES}>
                  <button type="button" style={chipButton} onClick={() => setShowAllRules(!showAllRules())}>
                    {showAllRules() ? "Less" : "All " + rules().length}
                  </button>
                </Show>
              </div>
              <For each={shownRules()}>{(row) => <RuleRow row={row} />}</For>

              <div style={sectionTitle}>
                <span style={{ "font-weight": "600" }}>Saved approvals</span>
                <span style={{ ...muted, "font-size": "11px" }}>
                  {view().saved.length} for this project
                  <Show when={savedFlags() > 0}> · {savedFlags()} broad</Show>
                </span>
                <span style={{ flex: "1" }} />
                <Show when={view().pending > 0}>
                  <span style={{ ...muted, "font-size": "10.5px" }}>{view().pending} pending now</span>
                </Show>
              </div>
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
                <For each={view().saved}>{(row) => <SavedLine row={row} />}</For>
              </Show>

              <div style={sectionTitle}>
                <span style={{ "font-weight": "600" }}>Subagents</span>
                <span style={{ ...muted, "font-size": "11px" }}>
                  {view().subagents.length}
                  <Show when={weaker() > 0}> · {weaker()} with more than this agent</Show>
                </span>
              </div>
              <Show
                when={view().subagents.length > 0}
                fallback={<p class="si-empty">This agent can launch no subagents.</p>}
              >
                <For each={view().subagents}>{(row) => <SubagentLine row={row} />}</For>
              </Show>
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
      render: (input) => <Inspector session={() => input.session} />,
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
