/**
 * What the Session Inspector reads, and how it asks for it.
 *
 * Everything here goes through the server client the panel already has, so the
 * base URL and its password come from the running app: no port is hardcoded and
 * nothing is read from the database.
 *
 *   GET /api/agent                        -> { location, data: [{ id, mode, permissions }] }
 *   GET /api/config                       -> [{ type: "document", path?, info: { permissions?, policies?, agents? } }]
 *   GET /api/permission/saved?projectID=  -> { data: [{ id, projectID, action, resource, time }] }
 *   GET /api/permission/session?sessionID -> pending requests, which are session-scoped
 *
 * The shapes are @opencode/client's, with defensive fallbacks, and the client is
 * typed structurally so this file needs no runtime import.
 */

import {
  attribute,
  buildProbes,
  decide,
  escalations,
  homeOf,
  riskFlags,
  verdicts,
  type DocRules,
  type Effect,
  type Escalation,
  type Policy,
  type ProbeVerdict,
  type Rule,
  type RuleSet,
  type Verdict,
} from "./rules";

/** The part of the server client this panel calls. Structural, so no @opencode import is needed. */
export interface InspectorClient {
  readonly agent: {
    list(input?: { location?: { directory?: string } }): Promise<unknown>;
  };
  readonly config: {
    get(input?: { location?: { directory?: string } }): Promise<unknown>;
  };
  readonly permission?: {
    readonly saved?: {
      list(input?: { projectID?: string }): Promise<unknown>;
      remove?(input: { id: string }): Promise<unknown>;
    };
    readonly list?: (input: { sessionID: string }) => Promise<unknown>;
  };
  readonly session?: {
    get(input: { sessionID: string }): Promise<unknown>;
  };
}

/** The app's synced copy of the same data, used when the HTTP surface is missing. */
export interface SyncedData {
  readonly project?: {
    readonly permission?: {
      list(projectID: string): readonly unknown[];
      sync(projectID: string): Promise<void>;
    };
  };
}

export interface InspectorSource {
  readonly client: InspectorClient;
  readonly data?: SyncedData;
}

export interface LoadInput {
  readonly sessionID: string;
  readonly directory: string;
  readonly projectID?: string;
}

/** Which surface answered for saved approvals: the constraint this panel documents. */
export type SavedSurface = "http" | "synced" | "unavailable";

export interface SessionRule {
  readonly index: number;
  readonly rule: Rule;
  readonly origin: string;
  readonly path?: string;
  /** Set on the saved approvals appended after the configured rules; the only rows that can be revoked. */
  readonly savedID?: string;
  /** The same rule already appeared earlier in the array, which the merge does produce. */
  readonly duplicate: boolean;
}

export interface SavedRow {
  readonly id: string;
  readonly action: string;
  readonly resource: string;
  readonly created: number;
  readonly updated: number;
  readonly flags: readonly string[];
}

export interface SubagentRow {
  readonly id: string;
  readonly mode: string;
  readonly hidden: boolean;
  readonly ruleCount: number;
  readonly escalations: readonly Escalation[];
}

export interface Inspection {
  readonly directory: string;
  readonly projectID?: string;
  readonly agentID: string;
  readonly agentMode: string;
  /** The session's own rules, when it has any: they append after the agent's. */
  readonly sessionRuleCount: number;
  readonly rules: readonly SessionRule[];
  readonly verdicts: readonly ProbeVerdict[];
  readonly saved: readonly SavedRow[];
  readonly subagents: readonly SubagentRow[];
  /** Pending requests, which are session-scoped while saved approvals are not. */
  readonly pending: number;
  readonly surface: SavedSurface;
  readonly notes: readonly string[];
}

type Obj = Record<string, unknown>;

function obj(value: unknown): Obj | undefined {
  return typeof value === "object" && value !== null ? (value as Obj) : undefined;
}

function arr(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** `{ data: [...] }`, `{ location, data: [...] }`, and a bare array all read the same. */
function listOf(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) return value;
  const root = obj(value);
  if (!root) return [];
  if (Array.isArray(root.data)) return root.data;
  return [];
}

function effect(value: unknown): Effect {
  return value === "allow" || value === "deny" ? value : "ask";
}

function rules(value: unknown): Rule[] {
  const out: Rule[] = [];
  for (const raw of arr(value)) {
    const item = obj(raw);
    const action = str(item?.action);
    const resource = str(item?.resource);
    if (!item || !action || resource === undefined) continue;
    out.push({ action, resource, effect: effect(item.effect) });
  }
  return out;
}

function policyRules(value: unknown): Policy[] {
  const out: Policy[] = [];
  for (const raw of arr(value)) {
    const item = obj(raw);
    const action = str(item?.action);
    const resource = str(item?.resource);
    if (!item || !action || resource === undefined) continue;
    out.push({ action, resource, effect: item.effect === "allow" ? "allow" : "deny", ...(str(item.message) ? { message: str(item.message) } : {}) });
  }
  return out;
}

interface AgentRow {
  readonly id: string;
  readonly mode: string;
  readonly hidden: boolean;
  readonly rules: Rule[];
}

function normalizeAgent(raw: unknown): AgentRow | undefined {
  const item = obj(raw);
  const id = str(item?.id);
  if (!item || !id) return undefined;
  return { id, mode: str(item.mode) ?? "primary", hidden: item.hidden === true, rules: rules(item.permissions) };
}

/** Config documents in load order, with the rules and policies each one contributes. */
function readConfig(raw: unknown): { docs: DocRules[]; policies: Policy[] } {
  const entries = listOf(raw);
  const docs: DocRules[] = [];
  const perDocument: Policy[][] = [];
  for (const entry of entries) {
    const item = obj(entry);
    const info = obj(item?.info);
    if (!item || !info) continue;
    const agents: Record<string, readonly Rule[]> = {};
    const configured = obj(info.agents);
    if (configured) {
      for (const [id, agent] of Object.entries(configured)) {
        agents[id] = rules(obj(agent)?.permissions);
      }
    }
    docs.push({
      ...(str(item.path) ? { path: str(item.path) } : {}),
      shared: rules(info.permissions),
      agents,
    });
    perDocument.push(policyRules(info.policies));
  }
  // The server reverses the documents so the earliest-loaded policy wins a findLast.
  const policies = [...perDocument].reverse().flat();
  return { docs, policies };
}

function timestamp(item: Obj): { created: number; updated: number } {
  const time = obj(item.time);
  const created = num(time?.created) ?? num(item.created) ?? 0;
  return { created, updated: num(time?.updated) ?? created };
}

function savedRows(raw: unknown): SavedRow[] {
  const rows: SavedRow[] = [];
  for (const entry of listOf(raw)) {
    const item = obj(entry);
    const id = str(item?.id);
    const action = str(item?.action);
    if (!item || !id || !action) continue;
    const resource = str(item.resource) ?? "";
    const { created, updated } = timestamp(item);
    rows.push({ id, action, resource, created, updated, flags: riskFlags(action, resource) });
  }
  return rows.sort((left, right) => right.created - left.created);
}

function savedRules(rows: readonly SavedRow[]): Rule[] {
  // Oldest first, which is the order the server appends them in.
  return [...rows].reverse().map((row) => ({ action: row.action, resource: row.resource, effect: "allow" as const }));
}

async function loadSaved(
  source: InspectorSource,
  projectID: string | undefined,
): Promise<{ rows: SavedRow[]; surface: SavedSurface; note?: string }> {
  if (!projectID) {
    return { rows: [], surface: "unavailable", note: "No project id for this session, so saved approvals could not be asked for." };
  }

  const api = source.client.permission?.saved;
  if (api && typeof api.list === "function") {
    try {
      return { rows: savedRows(await api.list({ projectID })), surface: "http" };
    } catch (error) {
      // Fall through to the synced copy, and say so if that fails too.
      const note = "HTTP permission.saved.list failed (" + (error instanceof Error ? error.message : String(error)) + "); fell back to the app's synced copy.";
      const synced = await loadSyncedSaved(source, projectID);
      return synced ? { ...synced, note } : { rows: [], surface: "unavailable", note };
    }
  }

  const synced = await loadSyncedSaved(source, projectID);
  if (synced) {
    return { ...synced, note: "No HTTP saved-permission method on this client; read the app's synced copy instead." };
  }
  return {
    rows: [],
    surface: "unavailable",
    note: "This build exposes neither client.permission.saved.list nor data.project.permission: saved approvals cannot be read from a plugin here.",
  };
}

async function loadSyncedSaved(
  source: InspectorSource,
  projectID: string,
): Promise<{ rows: SavedRow[]; surface: SavedSurface } | undefined> {
  const synced = source.data?.project?.permission;
  if (!synced) return undefined;
  try {
    await synced.sync(projectID);
    return { rows: savedRows(synced.list(projectID)), surface: "synced" };
  } catch {
    return undefined;
  }
}

/** The session's own agent, its own extra rules, and its project. */
async function readSession(
  source: InspectorSource,
  sessionID: string,
): Promise<{ agent?: string; projectID?: string; permissions: Rule[] } | undefined> {
  const get = source.client.session?.get;
  if (!get) return undefined;
  try {
    // The HTTP payload is `{ data: { … } }`; the SDK hands back the inner object. Read both.
    const root = obj(await get({ sessionID }));
    const item = obj(root?.data) ?? root;
    if (!item) return undefined;
    return {
      ...(str(item.agent) ? { agent: str(item.agent) } : {}),
      ...(str(item.projectID) ? { projectID: str(item.projectID) } : {}),
      permissions: rules(item.permissions),
    };
  } catch {
    return undefined;
  }
}

async function readPending(source: InspectorSource, sessionID: string): Promise<number> {
  const list = source.client.permission?.list;
  if (!list) return 0;
  try {
    return listOf(await list({ sessionID })).length;
  } catch {
    return 0;
  }
}

function duplicateFlags(rules: readonly Rule[]): boolean[] {
  const seen = new Set<string>();
  return rules.map((rule) => {
    const key = rule.action + "\n" + rule.resource + "\n" + rule.effect;
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  });
}

function ruleRows(set: RuleSet, saved: readonly SavedRow[]): SessionRule[] {
  const configured = set.configured.map((rule, index) => {
    const fromSession = index >= set.configured.length - set.sessionRules;
    const place = fromSession ? { origin: "session" as const } : attribute(rule, set);
    return {
      rule,
      origin: place.origin,
      ...(place.path ? { path: place.path } : {}),
    };
  });
  // Saved approvals are appended after the configured rules, oldest first, which
  // is the order the server replays them in. They are the rows a revoke button
  // can act on; everything before them comes from config, policy or the session.
  const approved = [...saved].reverse().map((row) => ({
    rule: { action: row.action, resource: row.resource, effect: "allow" as const },
    origin: "saved",
    savedID: row.id,
  }));
  const rows = [...configured, ...approved];
  const duplicates = duplicateFlags(rows.map((row) => row.rule));
  return rows.map((row, index) => ({ index, ...row, duplicate: duplicates[index] === true }));
}

export async function loadInspection(source: InspectorSource, input: LoadInput): Promise<Inspection> {
  const notes: string[] = [];
  const directory = input.directory;

  const [agentList, configRaw, session] = await Promise.all([
    source.client.agent.list({ location: { directory } }),
    source.client.config.get({ location: { directory } }).catch(() => []),
    readSession(source, input.sessionID),
  ]);

  const agents = listOf(agentList).map(normalizeAgent).filter((agent): agent is AgentRow => agent !== undefined);
  const { docs, policies } = readConfig(configRaw);

  const preferred = session?.agent;
  const current = agents.find((agent) => agent.id === preferred) ?? agents[0];
  const agentID = current?.id ?? preferred ?? "build";

  const projectID = input.projectID ?? session?.projectID;
  const saved = await loadSaved(source, projectID);
  if (saved.note) notes.push(saved.note);

  const sessionRules = session?.permissions ?? [];
  // The server's own fallback for an agent it cannot resolve is deny-everything.
  const configured: Rule[] = [
    ...(current ? current.rules : [{ action: "*", resource: "*", effect: "deny" as const }]),
    ...sessionRules,
  ];
  const set: RuleSet = {
    agentID,
    configured,
    sessionRules: sessionRules.length,
    saved: savedRules(saved.rows),
    policies,
    docs,
  };

  const probes = buildProbes(directory, homeOf(directory));
  const mine = verdicts(probes, set);

  const subagents: SubagentRow[] = agents
    .filter((agent) => agent.id !== agentID && (agent.mode === "subagent" || agent.mode === "all"))
    .map((agent) => {
      const child: RuleSet = { ...set, agentID: agent.id, configured: [...agent.rules, ...sessionRules] };
      return {
        id: agent.id,
        mode: agent.mode,
        hidden: agent.hidden,
        ruleCount: agent.rules.length,
        escalations: escalations(probes, set, child),
      };
    })
    .sort((left, right) => right.escalations.length - left.escalations.length || left.id.localeCompare(right.id));

  if (!current) notes.push("The server listed no agents for this location, so the rule list is empty.");

  return {
    directory,
    ...(projectID ? { projectID } : {}),
    agentID,
    agentMode: current?.mode ?? "unknown",
    sessionRuleCount: sessionRules.length,
    rules: ruleRows(set, saved.rows),
    verdicts: mine,
    saved: saved.rows,
    subagents,
    pending: await readPending(source, input.sessionID),
    surface: saved.surface,
    notes,
  };
}

/** Removes one saved approval. Agent, config, policy and session rules have no remove route. */
export async function revokeSaved(source: InspectorSource, id: string): Promise<void> {
  const remove = source.client.permission?.saved?.remove;
  if (!remove) throw new Error("This build exposes saved approvals read-only.");
  await remove({ id });
}

/** `2m`, `3h`, `2d`: the same compact age the Review panel uses. */
export function relativeAge(at: number, now = Date.now()): string {
  if (!at) return "unknown";
  const elapsed = Math.max(0, now - at);
  if (elapsed < 45_000) return "just now";
  if (elapsed < 3_600_000) return Math.max(1, Math.floor(elapsed / 60_000)) + "m ago";
  if (elapsed < 86_400_000) return Math.floor(elapsed / 3_600_000) + "h ago";
  if (elapsed < 604_800_000) return Math.floor(elapsed / 86_400_000) + "d ago";
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export type { Verdict, ProbeVerdict };
