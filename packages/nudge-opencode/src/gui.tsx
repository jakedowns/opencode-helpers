/**
 * Standalone nudge panel for the desktop app.
 *
 * Owned by @jakedowns/opencode-nudge. It reads the shared adapter state and
 * audit log through its own RPC; no progress-tool imports.
 */

import { MenuItem, Panel, Plugin, Registry } from "@opencode/plugin/gui";
import type { IconName, MountedSession } from "@opencode/plugin/gui";
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { NudgeRpc } from "./rpc.js";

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

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms)
    ),
  ]);
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

interface NudgeFeedRow extends Record<string, unknown> {
  event?: string;
  transitionCount?: number;
  transitionFrom?: string | null;
}

/** Fold repeated status transitions into one row with a count. */
function nudgeFeedRows(
  events: ReadonlyArray<Record<string, unknown>>,
  showTransitions: boolean
): NudgeFeedRow[] {
  const rows: NudgeFeedRow[] = [];
  for (const event of events) {
    if (!showTransitions && event.event === "transition") continue;
    if (event.event !== "transition") {
      rows.push({ ...event });
      continue;
    }
    const previous = rows[rows.length - 1];
    if (previous && previous.event === "transition" && previous.id === event.id) {
      previous.transitionCount = (previous.transitionCount ?? 1) + 1;
      previous.transitionFrom = (event.from as string | null | undefined) ?? null;
      continue;
    }
    rows.push({
      ...event,
      transitionCount: 1,
      transitionFrom: (event.from as string | null | undefined) ?? null,
    });
  }
  return rows;
}


interface NudgeClient {
  nudgeTelemetry(input: { sessionID: string; limit?: number }): Promise<{
    engine: "shared";
    mutedUntil: number;
    standing: { severity: string; source: string; text: string; at: number };
    fires: number;
    lastReminderAt: number;
    lastProgressAt: number;
    gapMs: number;
    graceMs: number;
    capPerSession: number;
    health: {
      bySource: Record<string, number>;
      rejects: Record<string, number>;
      sources: Record<
        string,
        { attempts: number; applied: number; suppressed: Record<string, number> }
      >;
      compliance: { samples: number; medianMs: number; p90Ms: number };
    };
    usage: Array<{
      tool: string;
      nudges: number;
      attempts: number;
      suppressed: Record<string, number>;
      uses?: number;
      producers: Record<string, number>;
    }>;
    graceByType: Record<string, number>;
    graceWindows: Record<string, number>;
    logBytes: number;
    events: Array<Record<string, unknown>>;
    counts: Record<string, number>;
  }>;
  nudgeMute(input: {
    sessionID: string;
    minutes?: number;
  }): Promise<{ ok: boolean; mutedUntil: number }>;
  nudgeTest(input: {
    sessionID: string;
    text?: string;
    severity?: "info" | "warn" | "block";
  }): Promise<{ ok: boolean; reason?: string }>;
  nudgeTruncateLog(input?: Record<string, never>): Promise<{
    ok: boolean;
    bytes: number;
  }>;
  nudgePurge(input: { sessionID: string }): Promise<{ ok: boolean }>;
}

export default Plugin.define({
  setup(ctx) {
    const rpcFor = (session: MountedSession) =>
      session.server.client.rpc(NudgeRpc) as unknown as NudgeClient;

    const [nudgeAttention, setNudgeAttention] = createSignal(0);
    let nudgeSeenAt = Date.now();

    const sidebarHeaderButtonStyle = {
      flex: "0 0 auto",
      border: "1px solid rgba(127,127,127,0.35)",
      background: "transparent",
      color: "inherit",
      opacity: "0.7",
      "border-radius": "999px",
      padding: "1px 8px",
      cursor: "pointer",
      "font-size": "11px",
      "white-space": "nowrap",
    };

    const NUDGE_PANEL_TAB_ID = "nudges";
    const nudgesTab = {
      id: NUDGE_PANEL_TAB_ID,
      title: "Nudges",
      closable: "compact" as const,
      label: (state: { active: boolean }) => (
        <span style={{ display: "inline-flex", "align-items": "center", gap: "4px" }}>
          Nudges
          <Show when={nudgeAttention() > 0 && !state.active}>
            <span
              title={`${nudgeAttention()} new warn/block nudge${nudgeAttention() === 1 ? "" : "s"}`}
              style={{
                width: "6px",
                height: "6px",
                "border-radius": "50%",
                background: "#fbbf24",
                display: "inline-block",
              }}
            />
          </Show>
        </span>
      ),
    };

    type NudgeTelemetry = Awaited<ReturnType<NudgeClient["nudgeTelemetry"]>>;

    const nudgeSeverityColor = (severity: unknown) =>
      severity === "block" ? "#f87171" : severity === "warn" ? "#fbbf24" : "#60a5fa";

    const nudgeAge = (ts: unknown) => {
      const at = typeof ts === "string" ? Date.parse(ts) : NaN;
      if (!Number.isFinite(at)) return "";
      const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
      if (seconds < 60) return `${seconds}s`;
      if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
      return `${Math.round(seconds / 3600)}h`;
    };

    /** Agent → plugin signals vs reminders injected toward the agent. */
    const NUDGE_INBOUND = new Set([
      "transition",
      "compliance",
      "nudge-touch",
      "nudge-clear",
      "nudge-reset",
      "nudge-mute",
      "nudge-unmute",
      "subagent",
    ]);
    const NUDGE_OUTBOUND = new Set([
      "nudge",
      "reminder",
      "strict",
      "wall-clock",
      "idle-reminder",
      "relay-hint",
      "say-nudge",
      "unhinged",
      "custom-nudge",
    ]);
    const nudgeDirection = (event: Record<string, unknown>) => {
      const name = String(event.event ?? "");
      if (NUDGE_INBOUND.has(name)) return "in";
      if (NUDGE_OUTBOUND.has(name)) return "out";
      return "";
    };

    /** A subagent name when the event came from a child session or entry. */
    const nudgeSubagent = (event: Record<string, unknown>) => {
      if (typeof event.subagent === "string" && event.subagent) return event.subagent;
      const id = typeof event.id === "string" ? event.id : "";
      const stripped = id.includes(":") ? id.slice(id.lastIndexOf(":") + 1) : id;
      return stripped.startsWith("subagent-") ? "subagent" : "";
    };

    const nudgeEventSummary = (event: Record<string, unknown>) => {
      const parts: string[] = [];
      const producer =
        typeof event.producer === "string"
          ? event.producer
          : typeof event.source === "string"
            ? event.source
            : "";
      if (producer) parts.push(producer);
      if (typeof event.id === "string" && event.id) {
        const raw = event.id.includes(":")
          ? event.id.slice(event.id.lastIndexOf(":") + 1)
          : event.id;
        parts.push(raw.length > 28 ? `${raw.slice(0, 27)}…` : raw);
      }
      if (typeof event.to === "string" && event.to) {
        const rawFrom =
          event.transitionFrom !== undefined ? event.transitionFrom : event.from;
        const from = typeof rawFrom === "string" && rawFrom ? rawFrom : "new";
        const count =
          typeof event.transitionCount === "number" && event.transitionCount > 1
            ? ` ×${event.transitionCount}`
            : "";
        parts.push(`${from} → ${event.to}${count}`);
      }
      if (typeof event.action === "string" && event.action) parts.push(event.action);
      if (typeof event.count === "number") parts.push(`#${event.count}`);
      if (typeof event.severity === "string" && event.severity) parts.push(event.severity);
      if (typeof event.delivery === "string" && event.delivery) parts.push(event.delivery);
      if (typeof event.reason === "string" && event.reason) parts.push(event.reason);
      if (typeof event.suppressed === "string") parts.push(`suppressed: ${event.suppressed}`);
      if (event.deduped === true) parts.push("deduped");
      if (typeof event.minutes === "number") parts.push(`${event.minutes}m`);
      if (typeof event.agent === "string" && event.agent) parts.push(event.agent);
      if (typeof event.tool === "string" && event.tool) parts.push(event.tool);
      if (typeof event.description === "string" && event.description) {
        parts.push(
          event.description.length > 80
            ? `${event.description.slice(0, 80)}…`
            : event.description
        );
      }
      return parts.join(" · ");
    };

    const nudgeEventText = (event: Record<string, unknown>) => {
      if (typeof event.text !== "string" || !event.text) return "";
      return event.text.length > 240 ? `${event.text.slice(0, 240)}…` : event.text;
    };

    const NudgePanel = (props: {
      session: () => MountedSession;
      sessionID: () => string;
    }) => {
      const [telemetry, setTelemetry] = createSignal<NudgeTelemetry>();
      const [error, setError] = createSignal("");
      const [delayed, setDelayed] = createSignal(false);
      const [busy, setBusy] = createSignal(false);
      let currentSession = "";
      let refreshing = false;

      const refresh = async () => {
        if (refreshing) return;
        refreshing = true;
        const requested = props.sessionID();
        try {
          const next = await withTimeout(
            rpcFor(props.session()).nudgeTelemetry({
              sessionID: requested,
              limit: 60,
            }),
            8000
          );
          if (requested !== currentSession) return;
          setTelemetry(next);
          setError("");
          setDelayed(false);
        } catch (failure) {
          if (requested !== currentSession) return;
          // A slow RPC is a transient stall, not a broken panel: keep the last
          // snapshot and retry on the next tick instead of painting red.
          if (/timeout/i.test(String(failure))) setDelayed(true);
          else setError(String(failure));
        } finally {
          refreshing = false;
        }
      };

      createEffect(() => {
        const id = props.sessionID();
        if (!id || id === currentSession) return;
        currentSession = id;
        void refresh();
      });

      onMount(() => {
        const timer = setInterval(() => void refresh(), 5000);
        onCleanup(() => clearInterval(timer));
      });

      const mutedMs = () => {
        const until = telemetry()?.mutedUntil ?? 0;
        return until > Date.now() ? until - Date.now() : 0;
      };

      const mutedLabel = () => {
        const ms = mutedMs();
        if (ms <= 0) return "";
        const minutes = Math.ceil(ms / 60_000);
        return minutes >= 60 ? `${Math.ceil(minutes / 60)}h` : `${minutes}m`;
      };

      const shortDuration = (ms: number) => {
        const seconds = Math.max(0, Math.ceil(ms / 1000));
        if (seconds < 60) return `${seconds}s`;
        const minutes = Math.ceil(seconds / 60);
        if (minutes < 60) return `${minutes}m`;
        const hours = Math.floor(minutes / 60);
        const rest = minutes % 60;
        return rest > 0 ? `${hours}h ${rest}m` : `${hours}h`;
      };

      /** Real gate state from the shared adapter's session record. */
      const sessionState = () => {
        const view = telemetry();
        if (!view) return [];
        const now = Date.now();
        const chips: Array<{ label: string; color: string; title: string }> = [];
        if (view.mutedUntil > now) {
          chips.push({
            label: `muted • ${shortDuration(view.mutedUntil - now)} remaining`,
            color: "#fbbf24",
            title: "Non-block reminders are muted; block reminders still fire",
          });
        }
        if (view.standing?.at) {
          chips.push({
            label: `nudged • ${shortDuration(now - view.standing.at)} ago`,
            color: nudgeSeverityColor(view.standing.severity),
            title: `Standing ${view.standing.severity} reminder from ${view.standing.source}`,
          });
        }
        if (view.graceMs > 0) {
          const counts = (view.graceByType ?? {}) as Record<string, number>;
          const windows = (view.graceWindows ?? {}) as Record<string, number>;
          const types = new Set(["say", "progress.tree", "progress.stale"]);
          for (const [type, count] of Object.entries(counts)) {
            if (count > 0) types.add(type);
          }
          for (const type of types) {
            const at = windows[type] ?? 0;
            if (!at) continue;
            const elapsed = now - at;
            if (elapsed < 0 || elapsed >= view.graceMs) continue;
            const left = shortDuration(view.graceMs - elapsed);
            const skipped = counts[type] ?? 0;
            chips.push({
              label: `grace ${type} • ${left} left`,
              color: "#34d399",
              title: `${skipped} nudge${skipped === 1 ? "" : "s"} skipped for ${type} during this grace window`,
            });
          }
        }
        if (view.gapMs > 0 && view.lastReminderAt > 0) {
          const elapsed = now - view.lastReminderAt;
          if (elapsed >= 0 && elapsed < view.gapMs) {
            chips.push({
              label: `gap • ${shortDuration(view.gapMs - elapsed)} left`,
              color: "#38bdf8",
              title: "Global gap since the last reminder; non-block reminders wait",
            });
          }
        }
        if (view.capPerSession > 0 && view.fires >= view.capPerSession) {
          chips.push({
            label: `capped • ${view.fires}/${view.capPerSession}`,
            color: "#f87171",
            title: "Per-stretch fire cap reached until the next progress write",
          });
        }
        if (chips.length === 0) {
          chips.push({
            label: "listening",
            color: "#34d399",
            title: "No mute, standing nudge, grace, gap, or cap",
          });
        }
        return chips;
      };

      const toggleMute = async () => {
        if (busy()) return;
        setBusy(true);
        try {
          const result = await withTimeout(
            rpcFor(props.session()).nudgeMute({
              sessionID: props.sessionID(),
              minutes: mutedMs() > 0 ? 0 : 30,
            }),
            8000
          );
          if (!result.ok) {
            ctx.toast.show({
              title: "Nudges are legacy-managed",
              description: "The shared adapter is not attached for this session.",
              variant: "default",
            });
          }
          await refresh();
        } catch (failure) {
          setError(String(failure));
        } finally {
          setBusy(false);
        }
      };

      const purge = async () => {
        if (busy()) return;
        const confirmed = await ctx.dialogs.confirm({
          title: "Purge nudge state?",
          description:
            "Clears this session's mute, standing reminder, gap clock, and fire count. " +
            "The telemetry log is kept. Progress and task state are untouched.",
          confirm: "Purge",
          danger: true,
        });
        if (!confirmed) return;
        setBusy(true);
        try {
          const result = await withTimeout(
            rpcFor(props.session()).nudgePurge({ sessionID: props.sessionID() }),
            8000
          );
          ctx.toast.show({
            title: result.ok ? "Nudge state purged" : "Nudges are legacy-managed",
            description: result.ok
              ? "Mute, standing reminder, gap, and cap reset."
              : "The shared adapter is not attached for this session.",
            variant: result.ok ? "success" : "default",
          });
          await refresh();
        } catch (failure) {
          setError(String(failure));
        } finally {
          setBusy(false);
        }
      };

      const testNudge = async () => {
        if (busy()) return;
        const text = await ctx.dialogs.prompt({
          title: "Test nudge text",
          description:
            "Submits through the real gate as producer panel.test. Context delivery only; no synthetic turn.",
          placeholder: "Panel test nudge",
          value: "Panel test nudge",
          submit: "Next",
        });
        if (text === undefined) return;
        const severity = await ctx.dialogs.select<"info" | "warn" | "block">({
          title: "Test nudge severity",
          options: [
            { title: "Info", value: "info", description: "Lowest priority; still subject to mute/gap" },
            { title: "Warn", value: "warn", description: "Replaces an info reminder" },
            { title: "Block", value: "block", description: "Bypasses mute/gap; context only" },
          ],
        });
        if (!severity) return;
        setBusy(true);
        try {
          const result = await withTimeout(
            rpcFor(props.session()).nudgeTest({
              sessionID: props.sessionID(),
              text,
              severity,
            }),
            8000
          );
          ctx.toast.show({
            title: result.ok ? `Test ${severity} nudge applied` : "Test nudge rejected",
            description: result.ok
              ? `"${text.trim() || "Panel test nudge"}" is now standing.`
              : `Gate reason: ${result.reason ?? "unknown"}`,
            variant: result.ok ? "success" : "default",
          });
          await refresh();
        } catch (failure) {
          setError(String(failure));
        } finally {
          setBusy(false);
        }
      };

      const truncateLog = async () => {
        if (busy()) return;
        const bytes = telemetry()?.logBytes ?? 0;
        const confirmed = await ctx.dialogs.confirm({
          title: "Clear nudge telemetry log?",
          description: `${formatBytes(bytes)} of JSONL history will be deleted. Nudge state and progress are untouched.`,
          confirm: "Clear log",
          danger: true,
        });
        if (!confirmed) return;
        setBusy(true);
        try {
          const result = await withTimeout(
            rpcFor(props.session()).nudgeTruncateLog({}),
            8000
          );
          ctx.toast.show({
            title: result.ok ? "Nudge log cleared" : "Could not clear the log",
            description: result.ok ? `${formatBytes(result.bytes)} freed.` : "The log file could not be truncated.",
            variant: result.ok ? "success" : "error",
          });
          await refresh();
        } catch (failure) {
          setError(String(failure));
        } finally {
          setBusy(false);
        }
      };

      const [showTransitions, setShowTransitions] = createSignal(false);
      const events = () => telemetry()?.events ?? [];
      const feedRows = createMemo(() => nudgeFeedRows(events(), showTransitions()));
      const counts = () => telemetry()?.counts ?? {};

      const topCounts = (map: Record<string, number> | undefined) =>
        Object.entries(map ?? {})
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5);

      const shortMs = (ms: number) => {
        if (!Number.isFinite(ms) || ms <= 0) return "—";
        return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
      };

      const health = () => telemetry()?.health;
      const usage = () => telemetry()?.usage ?? [];
      const standing = () => telemetry()?.standing;
      const standingActive = () => {
        const value = standing();
        return Boolean(value && value.at > 0 && value.text);
      };

      return (
        <div
          style={{
            height: "100%",
            "overflow-y": "auto",
            "overflow-x": "hidden",
            "box-sizing": "border-box",
          }}
        >
          <div
            style={{
              display: "flex",
              "flex-direction": "column",
              "min-height": "100%",
              "box-sizing": "border-box",
              gap: "6px",
            }}
          >
          <div
            style={{
              display: "flex",
              "align-items": "center",
              gap: "8px",
              "padding-bottom": "6px",
              "border-bottom": "1px solid rgba(127,127,127,0.2)",
              "flex": "0 0 auto",
            }}
          >
            <span style={{ "font-size": "12px", opacity: "0.65" }}>
              {telemetry()?.engine ?? "loading"}
            </span>
            <span
              title={`${telemetry()?.fires ?? 0} adapter fires this process`}
              style={{
                "font-size": "11px",
                opacity: "0.55",
                flex: "1 1 auto",
                "white-space": "nowrap",
                overflow: "hidden",
                "text-overflow": "ellipsis",
              }}
            >
              {telemetry()
                ? `${telemetry()!.fires} fires · ${counts().nudge ?? 0} logged${delayed() ? " · delayed" : ""}`
                : "reading telemetry"}
            </span>
            <button
              type="button"
              class="progress-pill-button"
              disabled={busy()}
              title={
                mutedMs() > 0
                  ? "Resume reminders for this session"
                  : "Mute reminders for this session for 30 minutes"
              }
              onClick={() => void toggleMute()}
              style={sidebarHeaderButtonStyle}
            >
              {mutedMs() > 0 ? `Unmute ${mutedLabel()}` : "Mute 30m"}
            </button>
            <button
              type="button"
              class="progress-pill-button"
              disabled={busy()}
              title="Clear this session's mute, standing reminder, gap clock, and fire count"
              onClick={() => void purge()}
              style={sidebarHeaderButtonStyle}
            >
              Purge
            </button>
          </div>

          <div
            style={{
              display: "flex",
              "flex-wrap": "wrap",
              gap: "4px",
              "flex": "0 0 auto",
            }}
          >
            <For each={sessionState()}>
              {(chip) => (
                <span
                  title={chip.title}
                  style={{
                    "font-size": "11px",
                    color: chip.color,
                    border: "1px solid currentColor",
                    "border-radius": "4px",
                    padding: "1px 5px",
                    opacity: "0.9",
                    "white-space": "nowrap",
                  }}
                >
                  [{chip.label}]
                </span>
              )}
            </For>
          </div>

          <Show when={health()}>
            <div
              style={{
                display: "flex",
                "flex-direction": "column",
                gap: "2px",
                "font-size": "11px",
                opacity: "0.62",
                "flex": "0 0 auto",
              }}
            >
              <div
                title="Applied reminders by producer in the current log window"
                style={{
                  "white-space": "nowrap",
                  overflow: "hidden",
                  "text-overflow": "ellipsis",
                }}
              >
                fires{" "}
                {topCounts(health()?.bySource)
                  .map(([key, value]) => `${key} ${value}`)
                  .join(" · ") || "—"}
              </div>
              <div
                title="Suppressed attempts by reason"
                style={{
                  "white-space": "nowrap",
                  overflow: "hidden",
                  "text-overflow": "ellipsis",
                }}
              >
                rejects{" "}
                {topCounts(health()?.rejects)
                  .map(([key, value]) => `${key} ${value}`)
                  .join(" · ") || "—"}
                {health()!.compliance.samples > 0
                  ? ` · compliance ${shortMs(health()!.compliance.medianMs)} median`
                  : ""}
              </div>
            </div>
          </Show>

          <Show when={usage().length > 0}>
            <div
              style={{
                display: "flex",
                "flex-direction": "column",
                gap: "2px",
                "font-size": "11px",
                "flex": "0 0 auto",
              }}
            >
              <div style={{ opacity: "0.45" }}>nudges → agent usage</div>
              <For each={usage()}>
                {(row) => {
                  const skipped = Math.max(0, row.attempts - row.nudges);
                  const reasons = topCounts(
                    row.suppressed as Record<string, number>
                  )
                    .map(([key, value]) => `${key} ${value}`)
                    .join(" · ");
                  const usageLabel =
                    row.tool === "say"
                      ? "notes"
                      : row.tool === "progress"
                        ? "updates"
                        : row.tool === "relay"
                          ? "runs"
                          : "uses";
                  return (
                    <div
                      title={`${row.attempts} attempts · ${row.nudges} applied${
                        reasons ? ` · skipped ${reasons}` : ""
                      }`}
                      style={{
                        display: "flex",
                        gap: "6px",
                        "white-space": "nowrap",
                      }}
                    >
                      <span
                        style={{
                          width: "10ch",
                          "flex": "0 0 auto",
                          opacity: "0.72",
                          overflow: "hidden",
                          "text-overflow": "ellipsis",
                        }}
                      >
                        {row.tool}
                      </span>
                      <span
                        style={{
                          flex: "1 1 auto",
                          overflow: "hidden",
                          "text-overflow": "ellipsis",
                        }}
                      >
                        {row.nudges} → {row.uses !== undefined ? `${row.uses} ${usageLabel}` : "—"}
                        {skipped > 0 ? ` · ${skipped} skipped` : ""}
                      </span>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>

          <div
            style={{
              display: "flex",
              gap: "4px",
              "flex-wrap": "wrap",
              "flex": "0 0 auto",
            }}
          >
            <button
              type="button"
              class="progress-pill-button"
              aria-pressed={showTransitions()}
              title={
                showTransitions()
                  ? "Hide transition rows"
                  : "Show transition rows (hidden by default)"
              }
              onClick={() => setShowTransitions((value) => !value)}
              style={sidebarHeaderButtonStyle}
            >
              {showTransitions() ? "Hide transitions" : "Show transitions"}
            </button>
            <button
              type="button"
              class="progress-pill-button"
              disabled={busy()}
              title="Fire a test nudge through the real gate"
              onClick={() => void testNudge()}
              style={sidebarHeaderButtonStyle}
            >
              Test nudge
            </button>
            <button
              type="button"
              class="progress-pill-button"
              disabled={busy()}
              title="Delete the JSONL telemetry log (nudge state is kept)"
              onClick={() => void truncateLog()}
              style={sidebarHeaderButtonStyle}
            >
              Clear log
            </button>
          </div>

          <Show when={error()}>
            <div style={{ "font-size": "11px", color: "#f87171" }}>{error()}</div>
          </Show>

          <Show when={standingActive()}>
            <div
              style={{
                display: "flex",
                "flex-direction": "column",
                gap: "3px",
                padding: "6px 8px",
                "border-radius": "6px",
                background: "rgba(127,127,127,0.1)",
                "border-left": `3px solid ${nudgeSeverityColor(standing()?.severity)}`,
                "flex": "0 0 auto",
              }}
            >
              <div style={{ display: "flex", gap: "6px", "font-size": "11px" }}>
                <span style={{ color: nudgeSeverityColor(standing()?.severity), "font-weight": "600" }}>
                  {standing()?.severity || "reminder"}
                </span>
                <span style={{ opacity: "0.55", flex: "1 1 auto" }}>{standing()?.source}</span>
                <span style={{ opacity: "0.4" }}>
                  {standing()?.at ? nudgeAge(new Date(standing()!.at).toISOString()) : ""}
                </span>
              </div>
              <div style={{ "font-size": "12px", "white-space": "pre-wrap" }}>
                {standing()?.text}
              </div>
            </div>
          </Show>

          <div
            style={{
              "font-size": "11px",
              opacity: "0.5",
              "flex": "0 0 auto",
            }}
          >
            {"Shared adapter · recent gate decisions"}
          </div>

          <div
            style={{
              display: "flex",
              "flex-direction": "column",
              "padding-right": "2px",
            }}
          >
            <Show
              when={events().length > 0}
              fallback={
                <div style={{ opacity: "0.6", "font-size": "13px", padding: "8px 2px" }}>
                  No nudge events for this session yet
                </div>
              }
            >
              <For each={feedRows()}>
                {(event) => (
                  <div
                    style={{
                      display: "flex",
                      "flex-direction": "column",
                      gap: "2px",
                      padding: "5px 0",
                      "border-bottom": "1px solid rgba(127,127,127,0.12)",
                    }}
                  >
                    <div style={{ display: "flex", gap: "6px", "font-size": "11px" }}>
                      <Show when={nudgeSubagent(event)}>
                        <span
                          title={`Subagent: ${nudgeSubagent(event)}`}
                          style={{ color: "#c084fc", "font-weight": "700" }}
                        >
                          {nudgeSubagent(event) === "subagent"
                            ? "[sub]"
                            : `[sub ${
                                nudgeSubagent(event).length > 14
                                  ? `${nudgeSubagent(event).slice(0, 13)}…`
                                  : nudgeSubagent(event)
                              }]`}
                        </span>
                      </Show>
                      <Show when={nudgeDirection(event)}>
                        <span
                          title={
                            nudgeDirection(event) === "in"
                              ? "Inbound: an agent wrote progress or used the nudge tool"
                              : "Outbound: a reminder or gate decision aimed at the agent"
                          }
                          style={{
                            color: nudgeDirection(event) === "in" ? "#60a5fa" : "#fbbf24",
                            "font-weight": "700",
                          }}
                        >
                          [{nudgeDirection(event)}]
                        </span>
                      </Show>
                      <span
                        style={{
                          color:
                            typeof event.severity === "string" && event.severity
                              ? nudgeSeverityColor(event.severity)
                              : "inherit",
                          "font-weight": "600",
                        }}
                      >
                        {String(event.event ?? "event")}
                      </span>
                      <span
                        title={
                          typeof event.id === "string" && event.id
                            ? `${event.id}\n${nudgeEventSummary(event)}`
                            : nudgeEventSummary(event)
                        }
                        style={{
                          flex: "1 1 auto",
                          opacity: "0.6",
                          "white-space": "nowrap",
                          overflow: "hidden",
                          "text-overflow": "ellipsis",
                        }}
                      >
                        {nudgeEventSummary(event)}
                      </span>
                      <span style={{ opacity: "0.4" }}>{nudgeAge(event.ts)}</span>
                    </div>
                    <Show when={nudgeEventText(event)}>
                      <div
                        title={nudgeEventText(event)}
                        style={{
                          "font-size": "11px",
                          opacity: "0.78",
                          "white-space": "pre-wrap",
                        }}
                      >
                        {nudgeEventText(event)}
                      </div>
                    </Show>
                  </div>
                )}
              </For>
            </Show>
          </div>
          </div>
        </div>
      );
    };

    const nudgeBadgeTimer = setInterval(() => {
      const session = ctx.sessions.current();
      if (!session) return;
      void rpcFor(session)
        .nudgeTelemetry({ sessionID: session.id, limit: 20 })
        .then((view) => {
          let newest = 0;
          let fresh = 0;
          for (const event of view.events ?? []) {
            const ts = typeof event.ts === "string" ? Date.parse(event.ts) : NaN;
            const severity = String(event.severity ?? "");
            if (!Number.isFinite(ts) || ts <= nudgeSeenAt) continue;
            if (severity !== "warn" && severity !== "block") continue;
            if (typeof event.delivery !== "string") continue;
            fresh += 1;
            if (ts > newest) newest = ts;
          }
          if (fresh > 0) {
            nudgeSeenAt = Math.max(nudgeSeenAt, newest);
            setNudgeAttention((value) => Math.min(99, value + fresh));
          }
        })
        .catch(() => {
          // A missed poll is harmless; the next one retries.
        });
    }, 15_000);

    ctx.add(Panel, {
      id: "nudges",
      region: "side",
      focus: (input) => {
        if (input.tab.id === NUDGE_PANEL_TAB_ID) {
          nudgeSeenAt = Date.now();
          setNudgeAttention(0);
        }
      },
      mobile: {
        title: "Nudges",
        order: 140,
        kind: "menu",
        icon: "notifications",
      },
      list: () => [nudgesTab],
      render: (input) => (
        <NudgePanel session={() => input.session} sessionID={() => input.session.id} />
      ),
    });

    const openPanel = () => {
      const current = ctx.sessions.current();
      if (!current) return;
      ctx.layout.open(`${ctx.id}:${NUDGE_PANEL_TAB_ID}`, current, { tab: "select" });
    };
    const panelOpened = () => {
      const current = ctx.sessions.current();
      return !!current && ctx.layout.state(`${ctx.id}:${NUDGE_PANEL_TAB_ID}`, current) !== "closed";
    };

    ctx.add(LauncherTiles, (): LauncherTile => ({
      id: NUDGE_PANEL_TAB_ID,
      title: "Nudges",
      icon: "notifications",
      order: 140,
      description: "Nudge fires, gate decisions, and mute state",
      opened: panelOpened(),
      run: openPanel,
    }));

    ctx.add(MenuItem, (): MenuItem | undefined => {
      if (ctx.list(LauncherOwner).some((owner) => owner.ownsNewTab)) return undefined;
      return {
        menu: "session.panel",
        id: "nudge-telemetry-launcher",
        title: "Nudges",
        icon: "notifications",
        order: 140,
        description: "Nudge fires, gate decisions, and mute state",
        opened: false,
        run: openPanel,
      };
    });

    return () => clearInterval(nudgeBadgeTimer);
  },
});
