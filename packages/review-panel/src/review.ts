/**
 * What the Review panel shows: root sessions with activity newer than the last
 * time they were read, and the local marks that decide what stays in the stack.
 *
 * No runtime imports: the app provides Solid and @opencode/plugin/gui, and
 * everything here is plain data handling. The shapes below are the ones
 * @opencode/client's SessionInfo uses, with defensive fallbacks, so a client
 * that wraps the page or reports extra fields still reads correctly.
 */

export interface ReviewSession {
  readonly id: string;
  readonly parentID?: string;
  readonly title?: string;
  readonly agent?: string;
  readonly created: number;
  readonly updated: number;
  readonly viewed?: number;
  readonly archived?: number;
  readonly busy?: number;
  readonly idle?: number;
  readonly directory: string;
}

/** One JSON map in GUI storage, keyed by `<server id>\n<session id>`. */
export interface ReviewState {
  readonly readAt: Record<string, number>;
  readonly keep: Record<string, number>;
}

export const EMPTY_STATE: ReviewState = { readAt: {}, keep: {} };

/** The part of the server a review list needs. Structural, so no client import is needed. */
export interface ReviewSource {
  readonly server: {
    readonly id: string;
    readonly client: {
      readonly session: {
        list(
          input: { limit?: number; order?: "asc" | "desc" },
          options?: { readonly signal?: AbortSignal },
        ): Promise<unknown>;
      };
    };
    /** The app's event-synced sessions, used when the HTTP page is narrower or fails. */
    readonly data: {
      readonly session: {
        list(): readonly unknown[];
      };
    };
  };
}

export interface LoadedReview {
  readonly sessions: readonly ReviewSession[];
  /** How many sessions the HTTP page returned, before filtering or merging. */
  readonly returned: number;
  /** True when the page (and the merged list) held every session it could. */
  readonly complete: boolean;
  readonly source: "client" | "client+synced" | "synced";
}

export interface ReviewRow {
  /** Host key: `<server id>\n<session id>`. */
  readonly key: string;
  readonly id: string;
  readonly title: string;
  readonly agent?: string;
  readonly directory: string;
  readonly updated: number;
  readonly unread: boolean;
  readonly working: boolean;
}

type Obj = Record<string, unknown>;

function obj(value: unknown): Obj | undefined {
  return typeof value === "object" && value !== null ? (value as Obj) : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Accept `{ data, cursor }` and the SDK's wrapped `{ data: { data, cursor } }`, else nothing. */
function pageOf(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) return value;
  const root = obj(value);
  if (!root) return [];
  if (Array.isArray(root.data)) return root.data;
  const inner = obj(root.data);
  if (inner && Array.isArray(inner.data)) return inner.data;
  return [];
}

function normalize(value: unknown): ReviewSession | undefined {
  const raw = obj(value);
  const id = str(raw?.id);
  if (!raw || !id) return undefined;
  const time = obj(raw.time) ?? {};
  const location = obj(raw.location) ?? {};
  const created = num(time.created) ?? num(time.updated) ?? 0;
  const updated = num(time.updated) ?? created;
  const parentID = str(raw.parentID);
  const title = str(raw.title);
  const agent = str(raw.agent);
  const directory = str(location.directory) ?? "";
  const viewed = num(time.viewed);
  const archived = num(time.archived);
  const busy = num(time.busy);
  const idle = num(time.idle);
  return {
    id,
    ...(parentID ? { parentID } : {}),
    ...(title ? { title } : {}),
    ...(agent ? { agent } : {}),
    created,
    updated,
    ...(viewed !== undefined ? { viewed } : {}),
    ...(archived !== undefined ? { archived } : {}),
    ...(busy !== undefined ? { busy } : {}),
    ...(idle !== undefined ? { idle } : {}),
    directory,
  };
}

/**
 * Read the newest sessions, then union the app's event-synced set. The HTTP
 * page can be scoped to one directory; the synced set covers every location the
 * client has seen, so a union is the best available list without inventing an
 * "all locations" flag the generated input does not have.
 */
export async function loadReviewSessions(source: ReviewSource, limit = 100): Promise<LoadedReview> {
  let page: ReviewSession[] = [];
  let returned = 0;
  let failure: unknown;
  let failed = false;

  try {
    const response = await source.server.client.session.list({ limit, order: "desc" });
    const raw = pageOf(response);
    returned = raw.length;
    page = raw.map(normalize).filter((session): session is ReviewSession => session !== undefined);
  } catch (error) {
    failed = true;
    failure = error;
  }

  let synced: ReviewSession[] = [];
  try {
    synced = source.server.data.session
      .list()
      .map(normalize)
      .filter((session): session is ReviewSession => session !== undefined);
  } catch {
    synced = [];
  }

  if (failed && synced.length === 0) throw failure;

  const byID = new Map<string, ReviewSession>();
  for (const session of synced) byID.set(session.id, session);
  // The HTTP page wins: it is the newest read of each session it covers.
  for (const session of page) byID.set(session.id, session);

  const sessions = [...byID.values()].sort((left, right) => right.updated - left.updated).slice(0, limit);
  const sourceKind = page.length === 0 ? "synced" : synced.length === 0 ? "client" : "client+synced";

  return {
    sessions,
    returned,
    complete: returned < limit && sessions.length < limit,
    source: sourceKind,
  };
}

/** A session counts as unread when it moved after the newer of its viewed stamp and our read mark. */
export function unreadBaseline(session: ReviewSession, state: ReviewState, key: string): number {
  return Math.max(session.viewed ?? 0, state.readAt[key] ?? 0);
}

export function isWorking(session: ReviewSession): boolean {
  return session.busy !== undefined && (session.idle === undefined || session.busy > session.idle);
}

/**
 * The inbox: root, non-archived sessions that are unread by `unreadBaseline`
 * or were explicitly kept. Newest activity first.
 */
export function buildRows(
  sessions: readonly ReviewSession[],
  state: ReviewState,
  serverID: string,
): ReviewRow[] {
  const rows: ReviewRow[] = [];
  for (const session of sessions) {
    if (session.parentID || session.archived) continue;
    const key = serverID + "\n" + session.id;
    const kept = state.keep[key] !== undefined;
    const unread = session.updated > unreadBaseline(session, state, key);
    if (!kept && !unread) continue;
    const agent = session.agent?.trim();
    rows.push({
      key,
      id: session.id,
      title: session.title?.trim() || "Untitled",
      ...(agent ? { agent } : {}),
      directory: directoryName(session.directory),
      updated: session.updated,
      unread,
      working: isWorking(session),
    });
  }
  return rows.sort((left, right) => right.updated - left.updated);
}

export function filterRows(rows: readonly ReviewRow[], query: string): ReviewRow[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...rows];
  return rows.filter((row) =>
    [row.title, row.agent ?? "", row.directory].some((value) => value.toLowerCase().includes(needle)),
  );
}

function directoryName(directory: string): string {
  const clean = directory.replace(/[\\/]+$/, "");
  const cut = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  const name = cut >= 0 ? clean.slice(cut + 1) : clean;
  return name || directory || "unknown";
}

/** `2m`, `3h`, `2d` for recent activity; a short date after a week. */
export function relativeAge(at: number, now = Date.now()): string {
  if (!at) return "";
  const elapsed = Math.max(0, now - at);
  if (elapsed < 45_000) return "now";
  if (elapsed < 3_600_000) return Math.max(1, Math.floor(elapsed / 60_000)) + "m";
  if (elapsed < 86_400_000) return Math.floor(elapsed / 3_600_000) + "h";
  if (elapsed < 604_800_000) return Math.floor(elapsed / 86_400_000) + "d";
  const date = new Date(at);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(undefined, sameYear ? { month: "short", day: "numeric" } : { month: "short", year: "numeric" });
}

export const MAX_READ = 1_000;
export const MAX_KEEP = 500;
const KEEP_TTL = 180 * 24 * 60 * 60 * 1000;

/**
 * Drop marks for sessions a complete list no longer has (a deleted session),
 * expire very old keeps, and cap both maps. Only entries for this server are
 * touched; other servers' marks survive a session switch.
 */
export function needsPrune(
  state: ReviewState,
  present: ReadonlySet<string>,
  serverID: string,
  complete: boolean,
  now = Date.now(),
): boolean {
  const prefix = serverID + "\n";
  const readKeys = Object.keys(state.readAt);
  const keepKeys = Object.keys(state.keep);
  if (readKeys.length > MAX_READ || keepKeys.length > MAX_KEEP) return true;
  for (const key of readKeys) {
    if (key.startsWith(prefix) && complete && !present.has(key)) return true;
  }
  for (const key of keepKeys) {
    if (!key.startsWith(prefix)) continue;
    if (complete && !present.has(key)) return true;
    if (now - state.keep[key] > KEEP_TTL) return true;
  }
  return false;
}

export function pruneState(
  draft: { readAt: Record<string, number>; keep: Record<string, number> },
  present: ReadonlySet<string>,
  serverID: string,
  complete: boolean,
  now = Date.now(),
): void {
  const prefix = serverID + "\n";
  for (const key of Object.keys(draft.readAt)) {
    if (!key.startsWith(prefix)) continue;
    if (complete && !present.has(key)) delete draft.readAt[key];
  }
  for (const key of Object.keys(draft.keep)) {
    if (!key.startsWith(prefix)) continue;
    if (complete && !present.has(key)) {
      delete draft.keep[key];
      continue;
    }
    if (now - draft.keep[key] > KEEP_TTL) delete draft.keep[key];
  }
  trim(draft.readAt, MAX_READ);
  trim(draft.keep, MAX_KEEP);
}

function trim(map: Record<string, number>, max: number): void {
  const keys = Object.keys(map);
  if (keys.length <= max) return;
  keys.sort((left, right) => map[left] - map[right]);
  for (const key of keys.slice(0, keys.length - max)) delete map[key];
}
