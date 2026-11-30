// Favorites and per-scope assignments. Pure so the rules stay testable; the
// plugin supplies the storage store and the cli.json write.
import { step, type Direction } from "./cycle.ts"

export type Prefs = {
  /** Themes on the fast ring, in the order they were starred. */
  favorites: string[]
  /** session root id → theme */
  sessions: Record<string, string>
  /** workspace directory → theme */
  workspaces: Record<string, string>
  /** Apply assignments when a session or workspace is focused. */
  scoped: boolean
}

export const INITIAL: Prefs = { favorites: [], sessions: {}, workspaces: {}, scoped: true }

export function toggleFavorite(list: readonly string[], name: string): string[] {
  return list.includes(name) ? list.filter((item) => item !== name) : [...list, name]
}

/** Next/previous on the favorites ring; an unknown current starts at either end. */
export function favoriteStep(list: readonly string[], current: string | undefined, direction: Direction = 1): string | undefined {
  if (list.length === 0) return undefined
  if (current && !list.includes(current)) return direction === 1 ? list[0] : list[list.length - 1]
  return step(list, current, direction)
}

/** The session an assignment should key on: the root, so children inherit it. */
export function sessionKey(root: string | undefined): string | undefined {
  return root || undefined
}

/** Explicit session assignment wins over the workspace one. */
export function resolveAssignment(
  prefs: Pick<Prefs, "sessions" | "workspaces">,
  sessionID: string | undefined,
  directory: string | undefined,
): string | undefined {
  if (sessionID && prefs.sessions[sessionID]) return prefs.sessions[sessionID]
  if (directory && prefs.workspaces[directory]) return prefs.workspaces[directory]
  return undefined
}

export function pinSession(prefs: Prefs, sessionID: string, name: string): void {
  prefs.sessions[sessionID] = name
}

export function unpinSession(prefs: Prefs, sessionID: string): void {
  delete prefs.sessions[sessionID]
}

export function pinWorkspace(prefs: Prefs, directory: string, name: string): void {
  prefs.workspaces[directory] = name
}

export function unpinWorkspace(prefs: Prefs, directory: string): void {
  delete prefs.workspaces[directory]
}
