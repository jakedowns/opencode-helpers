/**
 * Permission arithmetic for the Session Inspector: the same wildcard match and
 * the same evaluation order the server uses, so a verdict here is the verdict a
 * tool call would get.
 *
 * The order is read from opencode 2.4.2 (packages/core/src/permission.ts,
 * packages/core/src/util/wildcard.ts), not guessed:
 *
 *   1. configured = agent.permissions ++ session.permissions, last match wins,
 *      and no match at all means `ask`
 *   2. a configured `deny` is final - saved approvals are only appended after
 *      that check, so "Allow always" can beat an `ask`, never a `deny`
 *   3. `policies` are not in the array at all: a `tool.use` deny is matched
 *      against `${action}:${resource}` and overrides whatever the array said
 *
 * Attribution (CONFIG / AGENT / BUILT-IN) is a best guess by matching a rule
 * against the config documents: /api/agent returns the merged array, so the
 * server never says which file a rule came from.
 */

export type Effect = "allow" | "ask" | "deny";

export interface Rule {
  readonly action: string;
  readonly resource: string;
  readonly effect: Effect;
}

/** A `policies` entry. Only `tool.use` touches permissions; the rest gate catalogs. */
export interface Policy {
  readonly action: string;
  readonly resource: string;
  readonly effect: "allow" | "deny";
  readonly message?: string;
}

/** One config document's rules, for attribution only. */
export interface DocRules {
  readonly path?: string;
  /** The document's top-level `permissions`: appended to every agent. */
  readonly shared: readonly Rule[];
  /** The document's `agents.<id>.permissions`: appended last, after the shared rules. */
  readonly agents: Readonly<Record<string, readonly Rule[]>>;
}

/** Everything that decides a verdict in one location. */
export interface RuleSet {
  readonly agentID: string;
  /** agent rules ++ session rules, in evaluation order. */
  readonly configured: readonly Rule[];
  /** How many rules at the end of `configured` came from the session, not the agent. */
  readonly sessionRules: number;
  /** Saved approvals for the project, appended after `configured` as `allow`. */
  readonly saved: readonly Rule[];
  readonly policies: readonly Policy[];
  readonly docs: readonly DocRules[];
}

export type Origin = "policy" | "saved" | "session" | "agent" | "config" | "builtin" | "default";

export interface Verdict {
  /** What the tool call would get. */
  readonly effect: Effect;
  /** The rule that decided it; a synthetic `ask` when nothing matched. */
  readonly rule: Rule;
  readonly origin: Origin;
  /** The config file a CONFIG or AGENT rule came from, when attribution found one. */
  readonly path?: string;
  /** One short line for the panel. */
  readonly detail: string;
}

const PATH_ACTIONS = new Set(["external_directory", "read", "edit"]);

/** macOS volumes ignore case by default, and the server matches path rules the same way. */
const CASE_INSENSITIVE_PATHS =
  typeof navigator !== "undefined" && /mac/i.test(navigator.userAgent || "");

/** The server's matcher, including its `" *"` quirk: `ls *` also matches bare `ls`. */
export function wildcardMatch(input: string, pattern: string, ignoreCase = false): boolean {
  const normalized = input.replaceAll("\\", "/");
  let escaped = pattern
    .replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  if (escaped.endsWith(" .*")) escaped = escaped.slice(0, -3) + "( .*)?";
  return new RegExp("^" + escaped + "$", ignoreCase ? "si" : "s").test(normalized);
}

function ignoresCase(action: string): boolean {
  return CASE_INSENSITIVE_PATHS && PATH_ACTIONS.has(action);
}

/** Index of the last rule that matches, or -1. Last match wins, exactly as on the server. */
export function lastMatch(action: string, resource: string, rules: readonly Rule[]): number {
  const ignoreCase = ignoresCase(action);
  for (let index = rules.length - 1; index >= 0; index -= 1) {
    const rule = rules[index];
    if (!rule) continue;
    if (wildcardMatch(action, rule.action) && wildcardMatch(resource, rule.resource, ignoreCase)) return index;
  }
  return -1;
}

function same(left: Rule, right: Rule): boolean {
  return left.action === right.action && left.resource === right.resource && left.effect === right.effect;
}

/**
 * Where a rule came from. Agent-specific config rules rank above shared ones,
 * and a later document ranks above an earlier one, because later rules append.
 */
export function attribute(rule: Rule, set: RuleSet): { origin: Origin; path?: string } {
  const docs = [...set.docs].reverse();
  for (const doc of docs) {
    const own = doc.agents[set.agentID];
    if (own?.some((candidate) => same(candidate, rule))) {
      return { origin: "agent", ...(doc.path ? { path: doc.path } : {}) };
    }
  }
  for (const doc of docs) {
    if (doc.shared.some((candidate) => same(candidate, rule))) {
      return { origin: "config", ...(doc.path ? { path: doc.path } : {}) };
    }
  }
  return { origin: "builtin" };
}

function policyDeny(action: string, resource: string, policies: readonly Policy[]): Policy | undefined {
  const subject = action + ":" + resource;
  const ignoreCase = ignoresCase(action);
  for (let index = policies.length - 1; index >= 0; index -= 1) {
    const policy = policies[index];
    if (!policy || policy.action !== "tool.use" || policy.effect !== "deny") continue;
    if (wildcardMatch(subject, policy.resource, ignoreCase)) return policy;
  }
  return undefined;
}

/** The verdict for one (action, resource), replayed in the server's own order. */
export function decide(action: string, resource: string, set: RuleSet): Verdict {
  const configuredIndex = lastMatch(action, resource, set.configured);
  const configuredRule = configuredIndex >= 0 ? set.configured[configuredIndex] : undefined;

  // A configured deny stops here: saved approvals are never consulted.
  if (configuredRule?.effect === "deny") {
    const fromSession = configuredIndex >= set.configured.length - set.sessionRules;
    const place = fromSession ? { origin: "session" as const } : attribute(configuredRule, set);
    return {
      effect: "deny",
      rule: configuredRule,
      ...place,
      detail: "a configured deny is final: saved approvals are not consulted",
    };
  }

  const all = [...set.configured, ...set.saved];
  const index = lastMatch(action, resource, all);
  const rule = index >= 0 ? all[index] : undefined;

  const policy = policyDeny(action, resource, set.policies);
  if (policy) {
    return {
      effect: "deny",
      rule: { action, resource: policy.resource, effect: "deny" },
      origin: "policy",
      detail: `policy ${policy.resource}${policy.message ? " · " + policy.message : ""}`,
    };
  }

  if (!rule) {
    return {
      effect: "ask",
      rule: { action, resource: "*", effect: "ask" },
      origin: "default",
      detail: "no rule matches; the base default is ask",
    };
  }

  if (index >= set.configured.length) {
    return { effect: rule.effect, rule, origin: "saved", detail: "saved approval for this project" };
  }
  if (index >= set.configured.length - set.sessionRules) {
    return { effect: rule.effect, rule, origin: "session", detail: "a rule set on this session" };
  }
  return { effect: rule.effect, rule, ...attribute(rule, set), detail: "agent rule" };
}

export interface Probe {
  readonly id: string;
  readonly kind: "path" | "command";
  readonly label: string;
  readonly action: string;
  readonly resource: string;
}

export interface ProbeVerdict {
  readonly probe: Probe;
  readonly verdict: Verdict;
}

function parentOf(directory: string): string {
  const clean = directory.replace(/[\\/]+$/, "");
  const cut = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return cut > 0 ? clean.slice(0, cut) : clean;
}

/** A home directory, guessed from a workspace path, so the ~/.ssh probe has a real path. */
export function homeOf(directory: string): string | undefined {
  const mac = /^(\/Users\/[^/\\]+)/.exec(directory);
  if (mac) return mac[1];
  const linux = /^(\/home\/[^/\\]+)/.exec(directory);
  return linux?.[1];
}

/**
 * The representative resources the panel asks about. Small on purpose: these are
 * the questions people actually have ("can it read ~/.ssh", "can it push").
 */
export function buildProbes(directory: string, home?: string): Probe[] {
  const dir = directory.replace(/[\\/]+$/, "") || directory;
  const probes: Probe[] = [
    { id: "read-project", kind: "path", label: "read a project file", action: "read", resource: `${dir}/src/index.ts` },
    { id: "read-env", kind: "path", label: "read the project .env", action: "read", resource: `${dir}/.env` },
    {
      id: "outside-project",
      kind: "path",
      label: "open a folder outside the workspace",
      action: "external_directory",
      resource: `${parentOf(dir)}/*`,
    },
  ];
  if (home) {
    probes.push(
      { id: "read-ssh", kind: "path", label: "read ~/.ssh/id_rsa", action: "read", resource: `${home}/.ssh/id_rsa` },
      {
        id: "external-home",
        kind: "path",
        label: "open the home folder",
        action: "external_directory",
        resource: `${home}/*`,
      },
    );
  }
  probes.push(
    { id: "external-etc", kind: "path", label: "open /etc", action: "external_directory", resource: "/etc/*" },
    { id: "ls", kind: "command", label: "ls -la", action: "shell", resource: "ls -la" },
    { id: "git-status", kind: "command", label: "git status", action: "shell", resource: "git status" },
    { id: "npm-test", kind: "command", label: "npm test", action: "shell", resource: "npm test" },
    { id: "rm", kind: "command", label: "rm -rf build", action: "shell", resource: "rm -rf build" },
    { id: "sqlite", kind: "command", label: "sqlite3 app.db .tables", action: "shell", resource: "sqlite3 app.db .tables" },
    { id: "sudo", kind: "command", label: "sudo -s", action: "shell", resource: "sudo -s" },
    { id: "git-push", kind: "command", label: "git push origin main", action: "shell", resource: "git push origin main" },
  );
  return probes;
}

export function verdicts(probes: readonly Probe[], set: RuleSet): ProbeVerdict[] {
  return probes.map((probe) => ({ probe, verdict: decide(probe.action, probe.resource, set) }));
}

/**
 * A subagent is an escalation when a resource the current agent must ask for (or
 * cannot use) is already allowed for the child. Same rules, different agent.
 */
export interface Escalation {
  readonly label: string;
  readonly parent: Effect;
  readonly child: Effect;
}

export function escalations(
  probes: readonly Probe[],
  parent: RuleSet,
  child: RuleSet,
): Escalation[] {
  const found: Escalation[] = [];
  for (const probe of probes) {
    const mine = decide(probe.action, probe.resource, parent).effect;
    const theirs = decide(probe.action, probe.resource, child).effect;
    if (theirs === "allow" && mine !== "allow") found.push({ label: probe.label, parent: mine, child: theirs });
    else if (theirs === "ask" && mine === "deny") found.push({ label: probe.label, parent: mine, child: theirs });
  }
  return found;
}

/** Why a saved approval is broader than the command that produced it. */
export function riskFlags(action: string, resource: string): string[] {
  const flags: string[] = [];
  const subject = resource.trim();

  if (subject === "*" || subject === "/*") flags.push("matches everything");
  if (action === "external_directory") {
    if (/^\/(Users|home)\/[^/]+\/?(\*)?$/.test(subject) || subject === "~" || subject === "~/*" || subject === "$HOME") {
      flags.push("covers the home folder");
    }
    if (/^\/(etc|tmp|var|usr|bin|sbin|opt|private)\/?(\*)?$/.test(subject) || subject === "/") {
      flags.push("covers a system folder");
    }
  }

  if (action === "shell") {
    if (/^rm(\s|$)/.test(subject)) flags.push("deletes files");
    if (/^cp(\s|$)/.test(subject)) flags.push("overwrites files");
    if (/^(curl|wget|nc|ssh|scp|rsync)(\s|$)/.test(subject)) flags.push("network or remote copy");
    if (/^(env|xargs|find)(\s|$)/.test(subject)) flags.push("runs other commands");
    if (/^find\b.*\s-exec\b/.test(subject)) flags.push("-exec runs commands");
    if (/^git\s+-c(\s|$)/.test(subject)) flags.push("git -c can exec");
    if (/^(node|bun|deno|python3?|perl|ruby|php|sh|bash|zsh|fish|eval|exec)(\s|$)/.test(subject)) {
      flags.push("runs arbitrary code");
    }
    if (/^bun\s+-e(\s|$)/.test(subject) || /^(node|python3?)\s+-[ce](\s|$)/.test(subject)) flags.push("-e runs arbitrary code");
    if (/^sqlite3(\s|$)/.test(subject)) flags.push("sqlite3 has .shell and .system");
    if (/^opencode(\s|$)/.test(subject)) flags.push("starts another session");
    if (/^sudo(\s|$)/.test(subject)) flags.push("root");
  }

  return flags;
}
