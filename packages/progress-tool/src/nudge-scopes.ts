/**
 * Persistent nudge scopes: session > workspace > global > default on.
 *
 * The user turns automatic model-facing reminders off when they are not
 * monitoring progress. Every scope is explicit about which value decides:
 * an explicit narrower value wins, so a session "on" overrides a global
 * "off", and an explicit "off" at the narrowest scope wins.
 *
 * Preferences live next to the shared state file, like tasklist-prefs, so a
 * custom PROGRESS_STATE_PATH keeps its nudge metadata together. Writes are
 * atomic (temp+rename) and 0600.
 */

import fs from "node:fs";
import path from "node:path";
import { stateFilePath } from "./state.js";

export interface NudgeScopePrefs {
  /** Global on/off; absence means default on. */
  global?: boolean;
  /** Workspace directory -> on/off. */
  workspaces?: Record<string, boolean>;
  /** Session id -> on/off. */
  sessions?: Record<string, boolean>;
  /** Session id -> workspace directory, so workspace scope survives reloads. */
  sessionDirs?: Record<string, string>;
}

export type NudgeScopeName = "session" | "workspace" | "global" | "default";

export interface NudgeScopeView {
  effective: boolean;
  session: boolean | null;
  workspace: boolean | null;
  global: boolean;
  scope: NudgeScopeName;
  directory?: string;
}

export type NudgeScopeTarget = "session" | "workspace" | "global";

export interface SetNudgeScopeInput {
  sessionID: string;
  directory?: string;
  scope: NudgeScopeTarget;
  /** null clears this scope back to inherit (global: back to default on). */
  value: boolean | null;
}

export function nudgeScopesPath(stateFile = stateFilePath()): string {
  return path.join(path.dirname(stateFile), ".opencode-progress-nudge-scopes.json");
}

/** Normalize a workspace directory for use as a stable map key. */
export function normalizeNudgeDirectory(directory: unknown): string | undefined {
  if (typeof directory !== "string") return undefined;
  const trimmed = directory.trim();
  if (!trimmed) return undefined;
  const resolved = path.resolve(trimmed);
  const root = path.parse(resolved).root;
  return resolved.length > root.length ? resolved.replace(/[\\/]+$/, "") : resolved;
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function booleanRecord(raw: unknown): Record<string, boolean> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || typeof value !== "boolean") continue;
    out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function stringRecord(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const dir = normalizeNudgeDirectory(value);
    if (!key || !dir) continue;
    out[key] = dir;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function readNudgeScopePrefs(stateFile = stateFilePath()): NudgeScopePrefs {
  const parsed = readJson(nudgeScopesPath(stateFile));
  if (!parsed || typeof parsed !== "object") return {};
  const raw = parsed as Record<string, unknown>;
  const prefs: NudgeScopePrefs = {};
  if (typeof raw.global === "boolean") prefs.global = raw.global;
  const workspaces = booleanRecord(raw.workspaces);
  if (workspaces) prefs.workspaces = workspaces;
  const sessions = booleanRecord(raw.sessions);
  if (sessions) prefs.sessions = sessions;
  const sessionDirs = stringRecord(raw.sessionDirs);
  if (sessionDirs) prefs.sessionDirs = sessionDirs;
  return prefs;
}

export function writeNudgeScopePrefs(
  prefs: NudgeScopePrefs,
  stateFile = stateFilePath()
): boolean {
  const file = nudgeScopesPath(stateFile);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const clean: NudgeScopePrefs = {};
    if (typeof prefs.global === "boolean") clean.global = prefs.global;
    if (prefs.workspaces && Object.keys(prefs.workspaces).length > 0) {
      clean.workspaces = { ...prefs.workspaces };
    }
    if (prefs.sessions && Object.keys(prefs.sessions).length > 0) {
      clean.sessions = { ...prefs.sessions };
    }
    if (prefs.sessionDirs && Object.keys(prefs.sessionDirs).length > 0) {
      clean.sessionDirs = { ...prefs.sessionDirs };
    }
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(clean, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

function sessionDirectory(
  prefs: NudgeScopePrefs,
  sessionID: string,
  directory?: string
): string | undefined {
  return (
    normalizeNudgeDirectory(prefs.sessionDirs?.[sessionID]) ??
    normalizeNudgeDirectory(directory)
  );
}

/**
 * Resolve the effective scope without touching disk. Narrower explicit values
 * win; an explicit global value reports "global", otherwise "default".
 */
export function resolveNudgeScope(
  prefs: NudgeScopePrefs,
  sessionID: string,
  directory?: string
): NudgeScopeView {
  const dir = sessionDirectory(prefs, sessionID, directory);
  const session =
    typeof prefs.sessions?.[sessionID] === "boolean" ? prefs.sessions[sessionID] : null;
  const workspace =
    dir && typeof prefs.workspaces?.[dir] === "boolean"
      ? prefs.workspaces[dir]
      : null;
  const global = prefs.global !== false;
  let effective = global;
  let scope: NudgeScopeName = typeof prefs.global === "boolean" ? "global" : "default";
  if (workspace !== null) {
    effective = workspace;
    scope = "workspace";
  }
  if (session !== null) {
    effective = session;
    scope = "session";
  }
  return {
    effective,
    session,
    workspace,
    global,
    scope,
    ...(dir ? { directory: dir } : {}),
  };
}

/** Read the file and resolve this session's effective scope. */
export function effectiveNudgeScope(
  sessionID: string,
  directory?: string,
  stateFile = stateFilePath()
): NudgeScopeView {
  return resolveNudgeScope(readNudgeScopePrefs(stateFile), sessionID, directory);
}

/**
 * The single gate for automatic nudges. Manual actions (the Nudges panel's
 * test button, the agent-facing nudge tool, progress writes) never call this.
 */
export function nudgesEnabled(
  sessionID: string,
  directory?: string,
  stateFile = stateFilePath()
): boolean {
  return effectiveNudgeScope(sessionID, directory, stateFile).effective;
}

/**
 * Remember a session's workspace directory. Returns true when the store
 * changed, so the 5s panel poll can record it without rewriting every tick.
 */
export function recordSessionDirectory(
  sessionID: string,
  directory?: string,
  stateFile = stateFilePath()
): boolean {
  if (!sessionID) return false;
  const dir = normalizeNudgeDirectory(directory);
  if (!dir) return false;
  const prefs = readNudgeScopePrefs(stateFile);
  if (prefs.sessionDirs?.[sessionID] === dir) return false;
  prefs.sessionDirs = { ...(prefs.sessionDirs ?? {}), [sessionID]: dir };
  return writeNudgeScopePrefs(prefs, stateFile);
}

/** Set or clear one scope, then return the resolved view. */
export function setNudgeScope(
  input: SetNudgeScopeInput,
  stateFile = stateFilePath()
): NudgeScopeView {
  const prefs = readNudgeScopePrefs(stateFile);
  const sessionID = input.sessionID;
  const dir = normalizeNudgeDirectory(input.directory);
  if (sessionID && dir) {
    prefs.sessionDirs = { ...(prefs.sessionDirs ?? {}), [sessionID]: dir };
  }

  if (input.scope === "session") {
    if (input.value === null) {
      if (prefs.sessions) delete prefs.sessions[sessionID];
    } else {
      prefs.sessions = { ...(prefs.sessions ?? {}), [sessionID]: input.value };
    }
  } else if (input.scope === "workspace") {
    const workspaceDir = sessionDirectory(prefs, sessionID, dir);
    if (workspaceDir) {
      if (input.value === null) {
        if (prefs.workspaces) delete prefs.workspaces[workspaceDir];
      } else {
        prefs.workspaces = { ...(prefs.workspaces ?? {}), [workspaceDir]: input.value };
      }
    }
  } else if (input.value === null) {
    delete prefs.global;
  } else {
    prefs.global = input.value;
  }

  writeNudgeScopePrefs(prefs, stateFile);
  return resolveNudgeScope(prefs, sessionID, dir);
}

/** Drop a deleted session's scope prefs. */
export function forgetSessionNudgeScopes(
  sessionID: string,
  stateFile = stateFilePath()
): void {
  if (!sessionID) return;
  const prefs = readNudgeScopePrefs(stateFile);
  let changed = false;
  if (prefs.sessions?.[sessionID] !== undefined) {
    delete prefs.sessions[sessionID];
    changed = true;
  }
  if (prefs.sessionDirs?.[sessionID] !== undefined) {
    delete prefs.sessionDirs[sessionID];
    changed = true;
  }
  if (changed) writeNudgeScopePrefs(prefs, stateFile);
}

/** Drop every session-scoped pref (hard delete all); keep global/workspaces. */
export function forgetAllSessionNudgeScopes(stateFile = stateFilePath()): void {
  const prefs = readNudgeScopePrefs(stateFile);
  if (!prefs.sessions && !prefs.sessionDirs) return;
  delete prefs.sessions;
  delete prefs.sessionDirs;
  writeNudgeScopePrefs(prefs, stateFile);
}
