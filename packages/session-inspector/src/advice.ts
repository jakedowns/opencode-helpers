/**
 * Tokenless recommendations: fixed rules over the inspection the panel already
 * has. No model, no inference, no network. Every threshold is a number the
 * plugin's `options.recommendations` can override; zero disables a check.
 */

import type { Inspection } from "./collect";

export type Severity = "high" | "medium" | "info";
export type AdviceSection = "paths" | "commands" | "rules" | "saved" | "subagents";

export interface RecommendationFix {
  readonly kind: "revoke";
  readonly id: string;
}

export interface Recommendation {
  readonly id: string;
  readonly severity: Severity;
  readonly title: string;
  readonly detail: string;
  /** The section to open for the fix, when one exists. */
  readonly section?: AdviceSection;
  /** A saved approval this recommendation can remove without editing a file. */
  readonly fix?: RecommendationFix;
}

export interface RecommendationThresholds {
  readonly broadApprovals: number;
  readonly staleApprovalDays: number;
  readonly ruleCount: number;
  readonly duplicateRules: number;
  readonly subagentEscalations: number;
  readonly pendingRequests: number;
  readonly sessionRules: number;
}

export const DEFAULT_THRESHOLDS: RecommendationThresholds = Object.freeze({
  broadApprovals: 1,
  staleApprovalDays: 30,
  ruleCount: 60,
  duplicateRules: 2,
  subagentEscalations: 2,
  pendingRequests: 1,
  sessionRules: 1,
});

type Obj = Record<string, unknown>;

function obj(value: unknown): Obj | undefined {
  return typeof value === "object" && value !== null ? (value as Obj) : undefined;
}

function count(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

/** Reads `options.recommendations`; anything missing or wrong keeps the default. */
export function readThresholds(options: unknown): RecommendationThresholds {
  const raw = obj(obj(options)?.recommendations);
  if (!raw) return DEFAULT_THRESHOLDS;
  return {
    broadApprovals: count(raw.broadApprovals, DEFAULT_THRESHOLDS.broadApprovals),
    staleApprovalDays: count(raw.staleApprovalDays, DEFAULT_THRESHOLDS.staleApprovalDays),
    ruleCount: count(raw.ruleCount, DEFAULT_THRESHOLDS.ruleCount),
    duplicateRules: count(raw.duplicateRules, DEFAULT_THRESHOLDS.duplicateRules),
    subagentEscalations: count(raw.subagentEscalations, DEFAULT_THRESHOLDS.subagentEscalations),
    pendingRequests: count(raw.pendingRequests, DEFAULT_THRESHOLDS.pendingRequests),
    sessionRules: count(raw.sessionRules, DEFAULT_THRESHOLDS.sessionRules),
  };
}

const SEVERITY_RANK: Record<Severity, number> = { high: 0, medium: 1, info: 2 };

const PROBE_RECOMMENDATIONS: Record<
  string,
  { severity: Severity; title: string; detail: string; section: AdviceSection }
> = {
  "read-ssh": {
    severity: "high",
    title: "SSH private keys are readable",
    detail: "read ~/.ssh/id_rsa is allowed without asking.",
    section: "paths",
  },
  sudo: {
    severity: "high",
    title: "sudo is auto-approved",
    detail: "sudo -s is allowed without asking. A shell running as root bypasses every other rule.",
    section: "commands",
  },
  rm: {
    severity: "medium",
    title: "Destructive shell commands are auto-approved",
    detail: "rm -rf build is allowed without asking; a saved or built-in rule covers the shape.",
    section: "commands",
  },
  "git-push": {
    severity: "medium",
    title: "Pushing to main is auto-approved",
    detail: "git push origin main is allowed without asking.",
    section: "commands",
  },
  "external-home": {
    severity: "medium",
    title: "The home folder is open",
    detail: "External-directory access to the whole home folder is allowed without asking.",
    section: "paths",
  },
  "outside-project": {
    severity: "info",
    title: "The workspace parent is open",
    detail: "Opening a folder outside the workspace is allowed without asking.",
    section: "paths",
  },
};

function top(items: readonly string[], limit = 3): string {
  const shown = items.slice(0, limit).join(", ");
  return items.length > limit ? shown + " +" + (items.length - limit) : shown;
}

function plural(value: number, one: string, many: string): string {
  return value === 1 ? one : many;
}

function savedFix(view: Inspection, action: string, resource: string): RecommendationFix | undefined {
  const row = view.saved.find((saved) => saved.action === action && saved.resource === resource);
  return row ? { kind: "revoke", id: row.id } : undefined;
}

export function recommend(
  view: Inspection,
  thresholds = DEFAULT_THRESHOLDS,
  now = Date.now(),
): Recommendation[] {
  const items: Recommendation[] = [];
  const byProbe = new Map(view.verdicts.map((row) => [row.probe.id, row.verdict]));

  for (const [id, copy] of Object.entries(PROBE_RECOMMENDATIONS)) {
    const verdict = byProbe.get(id);
    if (verdict?.effect !== "allow") continue;
    const fix = verdict.origin === "saved" ? savedFix(view, verdict.rule.action, verdict.rule.resource) : undefined;
    items.push({
      id: "probe-" + id,
      severity: copy.severity,
      title: copy.title,
      detail: copy.detail,
      section: copy.section,
      ...(fix ? { fix } : {}),
    });
  }

  const broad = view.saved.filter((row) => row.flags.length > 0);
  if (thresholds.broadApprovals > 0 && broad.length >= thresholds.broadApprovals) {
    const examples = top(broad.map((row) => row.action + " " + row.resource));
    items.push({
      id: "broad-approvals",
      severity: "high",
      title: broad.length + " broad saved " + plural(broad.length, "approval", "approvals"),
      detail: "Allow always covers escaping or broad rules: " + examples + ". Narrow or revoke the ones you no longer need.",
      section: "saved",
      ...(broad.length === 1 ? { fix: { kind: "revoke" as const, id: broad[0].id } } : {}),
    });
  }

  const loose = view.subagents.filter((row) => row.escalations.length >= thresholds.subagentEscalations);
  if (thresholds.subagentEscalations > 0 && loose.length > 0) {
    const examples = top(loose.map((row) => row.id + " (" + row.escalations.length + " looser)"));
    items.push({
      id: "subagent-escalation",
      severity: "medium",
      title: loose.length + " subagent" + (loose.length === 1 ? "" : "s") + " can do more than this agent",
      detail: "Delegation escalates: " + examples + ". Align their rules with " + view.agentID + ".",
      section: "subagents",
    });
  }

  const duplicates = view.rules.filter((row) => row.duplicate).length;
  if (thresholds.duplicateRules > 0 && duplicates >= thresholds.duplicateRules) {
    items.push({
      id: "duplicate-rules",
      severity: "info",
      title: duplicates + " duplicate " + plural(duplicates, "rule", "rules"),
      detail: "A later rule repeats an earlier action/resource. Its copy wins and the earlier one is dead weight.",
      section: "rules",
    });
  }

  if (thresholds.ruleCount > 0 && view.rules.length >= thresholds.ruleCount) {
    items.push({
      id: "rule-count",
      severity: "info",
      title: view.rules.length + " rules to replay",
      detail: "Last match wins. Above " + thresholds.ruleCount + " rules the resolution gets hard to audit; consolidate the agent's config.",
      section: "rules",
    });
  }

  const stale = view.saved.filter((row) => row.created > 0 && now - row.created >= thresholds.staleApprovalDays * 86_400_000);
  if (thresholds.staleApprovalDays > 0 && stale.length > 0) {
    items.push({
      id: "stale-approvals",
      severity: "info",
      title: stale.length + " saved " + plural(stale.length, "approval", "approvals") + " older than " + thresholds.staleApprovalDays + " days",
      detail: "Saved approvals never expire. Review them and revoke what the project no longer needs.",
      section: "saved",
      ...(stale.length === 1 ? { fix: { kind: "revoke" as const, id: stale[0].id } } : {}),
    });
  }

  if (thresholds.pendingRequests > 0 && view.pending >= thresholds.pendingRequests) {
    items.push({
      id: "pending-requests",
      severity: "info",
      title: view.pending + " permission " + plural(view.pending, "request", "requests") + " waiting",
      detail: "The session is blocked until each request is answered.",
    });
  }

  if (thresholds.sessionRules > 0 && view.sessionRuleCount >= thresholds.sessionRules) {
    items.push({
      id: "session-rules",
      severity: "info",
      title: view.sessionRuleCount + " session-scoped " + plural(view.sessionRuleCount, "rule", "rules"),
      detail: "They disappear with the session. Confirm they are intentional rather than a stale override.",
      section: "rules",
    });
  }

  if (view.surface === "unavailable") {
    items.push({
      id: "saved-unavailable",
      severity: "info",
      title: "Saved approvals could not be read",
      detail: "This build exposes no saved-permission surface to a plugin, so the review may be missing approvals.",
      section: "saved",
    });
  }

  return items.sort((left, right) => SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity]);
}
