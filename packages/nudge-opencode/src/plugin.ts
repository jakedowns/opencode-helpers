/**
 * Standalone nudge plugin.
 *
 * Owns the shared adapter, the `nudge` tool registration, the audit log, and
 * the RPC surface the desktop panel reads. Producers in other plugins
 * (progress, say, voice) submit candidates through the same adapter.
 */

import { readFileSync, statSync, writeFileSync } from "node:fs";
import { Plugin } from "@opencode/plugin";
import { attachNudge } from "./host.js";
import { logNudge, nudgeLogPath, readNudgeTail } from "./log.js";
import { readNudgeConfig, resolveNudgeConfigPaths } from "./config.js";
import { NudgeRpc } from "./rpc.js";
import type { NudgePluginContext } from "./host.js";

interface SharedSession {
  lastReminderAt?: number;
  lastProgressAt?: number;
  fires?: number;
  activity?: Record<string, number>;
}

function readSharedSession(statePath: string, sessionID: string): SharedSession {
  try {
    const parsed = JSON.parse(readFileSync(statePath, "utf8")) as {
      sessions?: Record<string, SharedSession>;
    };
    return parsed?.sessions?.[sessionID] ?? {};
  } catch {
    return {};
  }
}

function toolFor(source: string): string {
  const name = source.toLowerCase();
  if (name === "say" || name.startsWith("say.")) return "say";
  if (
    name === "strict" ||
    name === "wall" ||
    name === "wall-clock" ||
    name === "idle" ||
    name === "idle-reminder" ||
    name.startsWith("progress")
  ) {
    return "progress";
  }
  if (name === "relay" || name === "relay-hint" || name.startsWith("relay.")) {
    return "relay";
  }
  if (name.startsWith("custom")) return "custom";
  if (name.startsWith("panel.test")) return "test";
  return name.split(".")[0] || "other";
}

function numberOption(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

export default Plugin.define({
  id: "opencode-nudge",
  async setup(ctx) {
    const host = await attachNudge(ctx as unknown as NudgePluginContext, {
      registerTool: true,
    });
    const adapter = host.adapter;
    const directory = (ctx as unknown as { location?: { directory?: string } }).location
      ?.directory;

    const config = () => readNudgeConfig(resolveNudgeConfigPaths({ directory }));
    const defaults = () => config().config.defaults ?? {};

    await ctx.rpc.register(NudgeRpc as any, {
      nudgeTelemetry: async (input: { sessionID: string; limit?: number }) => {
        const { sessionID, limit } = input;
        const tail = readNudgeTail(sessionID, Math.min(200, Math.max(10, limit ?? 60)));
        const status = adapter.status(sessionID);
        const state = readSharedSession(host.statePath, sessionID);
        const lastProgressAt = status.lastProgressAt ?? state.lastProgressAt ?? 0;
        const activity = status.activity ?? state.activity;
        const loaded = config();
        const fallback = loaded.config.defaults ?? {};

        const graceWindows: Record<string, number> = {};
        for (const group of ["say", "progress.tree", "progress.stale"]) {
          const at = activity
            ? activity[group] ?? (group === "say" ? 0 : lastProgressAt)
            : lastProgressAt;
          if (at > 0) graceWindows[group] = at;
        }

        const graceTypeFor = (producer: string) => {
          for (const prefix of ["say", "progress.tree", "progress.stale"]) {
            if (producer === prefix || producer.startsWith(`${prefix}.`)) return prefix;
          }
          return producer.split(".")[0] || "other";
        };
        const graceByType: Record<string, number> = {};
        for (const reject of tail.graceRejects) {
          const type = graceTypeFor(reject.producer);
          const start = graceWindows[type] ?? 0;
          const at = Date.parse(reject.ts);
          if (!Number.isFinite(at) || at < start) continue;
          graceByType[type] = (graceByType[type] ?? 0) + 1;
        }

        const usageByTool = new Map<
          string,
          {
            tool: string;
            nudges: number;
            attempts: number;
            suppressed: Record<string, number>;
            producers: Record<string, number>;
          }
        >();
        for (const [source, stats] of Object.entries(tail.health.sources)) {
          const tool = toolFor(source);
          const row =
            usageByTool.get(tool) ?? {
              tool,
              nudges: 0,
              attempts: 0,
              suppressed: {} as Record<string, number>,
              producers: {} as Record<string, number>,
            };
          row.nudges += stats.applied;
          row.attempts += stats.attempts;
          for (const [reason, count] of Object.entries(stats.suppressed)) {
            row.suppressed[reason] = (row.suppressed[reason] ?? 0) + count;
          }
          row.producers[source] = (row.producers[source] ?? 0) + stats.applied;
          usageByTool.set(tool, row);
        }

        let logBytes = 0;
        try {
          logBytes = statSync(nudgeLogPath()).size;
        } catch {
          // Missing log reads as empty.
        }

        return {
          engine: "shared" as const,
          mutedUntil: status.mutedUntil ?? 0,
          standing: status.standing
            ? {
                severity: status.standing.severity,
                source: status.standing.source,
                text: status.standing.text,
                at: status.standing.at,
              }
            : { severity: "", source: "", text: "", at: 0 },
          fires: status.fires ?? state.fires ?? 0,
          lastReminderAt: state.lastReminderAt ?? 0,
          lastProgressAt,
          gapMs: numberOption(fallback.gapMs) ?? 60_000,
          graceMs: numberOption(fallback.graceMs) ?? 10 * 60_000,
          capPerSession: numberOption(fallback.capPerSession) ?? 2,
          health: tail.health,
          usage: [...usageByTool.values()].sort((a, b) => b.nudges - a.nudges),
          graceByType,
          graceWindows,
          logBytes,
          events: tail.events,
          counts: tail.counts,
        };
      },
      nudgeMute: async (input: { sessionID: string; minutes?: number }) => {
        const { sessionID, minutes } = input;
        const value = typeof minutes === "number" && Number.isFinite(minutes) ? minutes : 0;
        if (value > 0) await adapter.mute(sessionID, value);
        else await adapter.unmute(sessionID);
        return { ok: true, mutedUntil: adapter.status(sessionID).mutedUntil ?? 0 };
      },
      nudgeTest: async (input: {
        sessionID: string;
        text?: string;
        severity?: "info" | "warn" | "block";
      }) => {
        const { sessionID, text, severity } = input;
        const body = typeof text === "string" && text.trim() ? text.trim() : "Panel test nudge";
        const result = await adapter.submit({
          sessionId: sessionID,
          producer: "panel.test",
          ruleId: "panel.test",
          severity: severity ?? "info",
          text: body,
          channel: "context",
          at: Date.now(),
        });
        return result.applied ? { ok: true } : { ok: false, reason: result.reason };
      },
      nudgeTruncateLog: async () => {
        const file = nudgeLogPath();
        try {
          const before = statSync(file).size;
          writeFileSync(file, "");
          return { ok: true, bytes: before };
        } catch {
          return { ok: false, bytes: 0 };
        }
      },
      nudgePurge: async (input: { sessionID: string }) => {
        const { sessionID } = input;
        await adapter.clear(sessionID);
        await adapter.reset(sessionID);
        await adapter.unmute(sessionID);
        return { ok: true };
      },
    } as any);

    logNudge({ event: "plugin", plugin: "opencode-nudge", configFiles: host.configFiles });
  },
});
