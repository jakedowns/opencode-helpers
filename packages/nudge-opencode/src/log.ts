/**
 * Nudge audit log: one JSON object per line.
 *
 * The host adapter always logs gate decisions here so the GUI can show what
 * fired, what was suppressed, and why. Producers may also pass their own log
 * callback; this file is the shared source the panel reads.
 */

import { appendFileSync, closeSync, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function nudgeLogPath(): string {
  const env = process.env.NUDGE_LOG || process.env.PROGRESS_NUDGE_LOG;
  if (env && env !== "1") return env;
  const home = process.env.HOME || process.env.USERPROFILE || homedir();
  return join(home, ".opencode-progress-nudges.log");
}

export function logNudge(event: Record<string, unknown>): void {
  try {
    appendFileSync(
      nudgeLogPath(),
      `${JSON.stringify({ ts: new Date().toISOString(), ...event })}\n`
    );
  } catch {
    // Telemetry must never break a session.
  }
}

export interface NudgeSourceStats {
  attempts: number;
  applied: number;
  suppressed: Record<string, number>;
}

export interface NudgeHealth {
  bySource: Record<string, number>;
  rejects: Record<string, number>;
  sources: Record<string, NudgeSourceStats>;
  compliance: { samples: number; medianMs: number; p90Ms: number };
}

const percentile = (sorted: ReadonlyArray<number>, p: number) => {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
};

/** Summarize a chronological event window; unknown events are ignored. */
export function summarizeNudgeEvents(
  events: ReadonlyArray<Record<string, unknown>>
): NudgeHealth {
  const bySource: Record<string, number> = {};
  const rejects: Record<string, number> = {};
  const sources: Record<string, NudgeSourceStats> = {};
  const latencies: number[] = [];
  let lastAppliedAt = 0;

  const bump = (map: Record<string, number>, key: string) => {
    if (!key) return;
    map[key] = (map[key] ?? 0) + 1;
  };
  const statsFor = (source: string) =>
    (sources[source] ??= { attempts: 0, applied: 0, suppressed: {} });
  const time = (value: unknown) => {
    const parsed = typeof value === "string" ? Date.parse(value) : NaN;
    return Number.isFinite(parsed) ? parsed : 0;
  };

  for (const event of events) {
    const name = String(event.event ?? "");
    if (name === "nudge") {
      const producer = String(event.producer ?? "unknown");
      const stats = statsFor(producer);
      stats.attempts += 1;
      if (typeof event.delivery === "string") {
        stats.applied += 1;
        bump(bySource, producer);
        lastAppliedAt = time(event.ts);
      } else if (typeof event.reason === "string") {
        bump(stats.suppressed, event.reason);
        bump(rejects, event.reason);
      }
    } else if (name === "custom-nudge") {
      const source = `custom:${String(event.ruleId ?? "rule")}`;
      const stats = statsFor(source);
      stats.attempts += 1;
      if (typeof event.severity === "string" && typeof event.text === "string") {
        stats.applied += 1;
        bump(bySource, source);
        lastAppliedAt = time(event.ts);
      } else if (typeof event.reason === "string") {
        bump(stats.suppressed, event.reason);
      }
    } else if (
      name === "compliance" &&
      typeof event.afterMs === "number" &&
      Number.isFinite(event.afterMs)
    ) {
      latencies.push(Math.max(0, event.afterMs));
    } else if (name === "nudge-touch" && lastAppliedAt > 0) {
      const at = time(event.ts);
      if (at > lastAppliedAt) latencies.push(at - lastAppliedAt);
      lastAppliedAt = 0;
    }
  }

  const sorted = [...latencies].sort((a, b) => a - b);
  return {
    bySource,
    rejects,
    sources,
    compliance: {
      samples: sorted.length,
      medianMs: percentile(sorted, 50),
      p90Ms: percentile(sorted, 90),
    },
  };
}

export interface NudgeTail {
  events: Array<Record<string, unknown>>;
  counts: Record<string, number>;
  health: NudgeHealth;
  windowStart: number;
  graceRejects: Array<{ producer: string; ts: string }>;
}

/** Read the last `limit` events for one session (newest first). */
export function readNudgeTail(sessionID: string, limit: number): NudgeTail {
  const file = nudgeLogPath();
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const size = fstatSync(fd).size;
    const bytes = Math.min(size, 512 * 1024);
    const buffer = Buffer.alloc(bytes);
    readSync(fd, buffer, 0, bytes, Math.max(0, size - bytes));
    const events: Array<Record<string, unknown>> = [];
    const counts: Record<string, number> = {};
    for (const line of buffer.toString("utf8").split("\n")) {
      if (!line.trim()) continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (String(parsed.sessionID ?? "") !== sessionID) continue;
      const eventName = String(parsed.event ?? "unknown");
      counts[eventName] = (counts[eventName] ?? 0) + 1;
      events.push(parsed);
    }
    return {
      events: events.slice(-limit).reverse(),
      counts,
      health: summarizeNudgeEvents(events),
      windowStart: events.length > 0 ? Date.parse(String(events[0].ts)) : 0,
      graceRejects: events
        .filter(
          (event) => event.reason === "grace" || event.suppressed === "grace"
        )
        .map((event) => ({
          producer: String(event.producer ?? event.source ?? ""),
          ts: String(event.ts ?? ""),
        })),
    };
  } catch {
    return {
      events: [],
      counts: {},
      health: summarizeNudgeEvents([]),
      windowStart: 0,
      graceRejects: [],
    };
  } finally {
    if (fd != null) {
      try {
        closeSync(fd);
      } catch {
        // Already closed.
      }
    }
  }
}
