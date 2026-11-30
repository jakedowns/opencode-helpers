// Search across every session's words, through the SQLite full-text index OpenCode
// keeps (`session_search`, the `sqlite_fts` tables), read-only. No server API for
// this yet (session.list only matches titles), so the TUI reads the index itself.
import { execFile } from "node:child_process"
import { homedir } from "node:os"
import path from "node:path"

export type Hit = {
  sessionID: string
  /** The message that matched best in it, for opening the session there. */
  messageID?: string
  title: string
  when: string
  category: string
  snippet: string
  at: number
  rank: number
}

type Row = {
  sid: string
  mid: string | null
  rank: number
  at: number | null
  kind: string | null
  title: string | null
  body: string | null
}

/** How many message hits to pull before grouping them into sessions. */
const HIT_WINDOW = 400
/** How many sessions to offer. */
const MAX_SESSIONS = 40
/** Characters of context on each side of a snippet's match. */
const BEFORE = 70
const AFTER = 130

export function database(): string {
  const explicit = process.env.OPENCODE_DB
  if (explicit && explicit !== ":memory:") return explicit
  const data = process.env.XDG_DATA_HOME || path.join(homedir(), ".local", "share")
  return path.join(data, "opencode", "opencode.db")
}

/**
 * What to give FTS5. Typed syntax (quotes, `prefix*`, AND/OR/NOT) is left alone;
 * plain words become quoted prefixes joined by OR, so any of them finds the
 * session and a partial word still matches.
 */
export function matchFor(input: string): string | null {
  const raw = input.trim()
  if (!raw) return null
  if (/["*]|\b(AND|OR|NOT)\b/.test(raw)) return raw
  const terms = raw
    .split(/\s+/)
    .map((term) => term.replaceAll('"', ""))
    .filter((term) => /[\p{L}\p{N}]/u.test(term))
  if (!terms.length) return null
  return terms.map((term) => `"${term.replaceAll("'", "''")}"*`).join(" OR ")
}

function query(match: string): string {
  return `
WITH hits AS (
  SELECT d.session_id AS sid, d.source_id AS src, bm25(session_search) AS rank
  FROM session_search
  JOIN session_search_document d ON d.id = session_search.rowid
  WHERE session_search MATCH '${match.replaceAll("'", "''")}'
  ORDER BY rank
  LIMIT ${HIT_WINDOW}
)
SELECT
  h.sid AS sid,
  h.src AS mid,
  h.rank AS rank,
  m.time_created AS at,
  m.type AS kind,
  v.title AS title,
  CASE WHEN m.type = 'assistant' THEN (
    SELECT group_concat(json_extract(p.data, '$.text'), ' ')
    FROM session_part p
    WHERE p.message_id = m.id AND p.type = 'text' AND json_valid(p.data)
  ) ELSE coalesce(json_extract(m.data, '$.text'), json_extract(m.data, '$.summary')) END AS body
FROM hits h
LEFT JOIN session_message m ON m.id = h.src
LEFT JOIN session_v2 v ON v.id = h.sid
`
}

function read(match: string): Promise<Row[]> {
  const file = `file:${encodeURI(database())}?mode=ro`
  return new Promise((resolve, reject) => {
    execFile("sqlite3", ["-json", file, query(match)], { maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      if (error) return reject(error)
      const text = stdout.trim()
      if (!text) return resolve([])
      try {
        resolve(JSON.parse(text) as Row[])
      } catch (cause) {
        reject(cause)
      }
    })
  })
}

/** Terms to centre a snippet on: the words the person typed, lowercased. */
function termsOf(input: string): string[] {
  return input
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((term) => term.length > 1)
}

function snippet(text: string, terms: string[]): string {
  const flat = text.replace(/\s+/g, " ").trim()
  if (!flat) return ""
  const lower = flat.toLowerCase()
  const at = terms
    .map((term) => lower.indexOf(term))
    .filter((index) => index >= 0)
    .sort((left, right) => left - right)[0]
  const from = Math.max(0, (at ?? 0) - BEFORE)
  const to = Math.min(flat.length, (at ?? 0) + AFTER)
  return `${from > 0 ? "…" : ""}${flat.slice(from, to)}${to < flat.length ? "…" : ""}`
}

function when(at: number, now: number): string {
  const minutes = Math.round((now - at) / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days}d ago`
  return new Date(at).toLocaleDateString()
}

function category(at: number, now: number): string {
  const days = Math.floor((now - at) / 86_400_000)
  if (days <= 0) return "Today"
  if (days === 1) return "Yesterday"
  if (days < 7) return "This week"
  if (days < 30) return "This month"
  return "Earlier"
}

/** Groups the pickers draw, newest first. Anything unrecognised counts as last. */
const CATEGORY_ORDER = ["Today", "Yesterday", "This week", "This month", "Earlier"] as const

/** Where a category sits in the list: 0 is `Today`, the last index is `Earlier`. */
export function categoryOrder(label: string): number {
  const index = CATEGORY_ORDER.indexOf(label as (typeof CATEGORY_ORDER)[number])
  return index === -1 ? CATEGORY_ORDER.length - 1 : index
}

/**
 * Order results for display: newest group first, best match (`rank`, lower is
 * better) within a group. The pickers group by `category`, so this is what puts
 * `Today` above `Earlier` regardless of how the matches ranked.
 */
export function sortHits<T extends Pick<Hit, "category" | "rank">>(hits: readonly T[]): T[] {
  return [...hits].sort(
    (left, right) => categoryOrder(left.category) - categoryOrder(right.category) || left.rank - right.rank,
  )
}

export async function searchMessages(input: string, now = Date.now()): Promise<Hit[]> {
  const match = matchFor(input)
  if (!match) return []
  const terms = termsOf(input)
  const rows = await read(match)

  const sessions = new Map<string, { title: string; rank: number; at: number; text: string | null; messageID: string | null }>()
  for (const row of rows) {
    const text = row.body?.trim() || null
    const at = row.at ?? 0
    const current = sessions.get(row.sid)
    if (!current) {
      sessions.set(row.sid, { title: row.title || "Untitled", rank: row.rank, at, text, messageID: row.mid })
      continue
    }
    if (row.rank < current.rank) {
      current.rank = row.rank
      current.messageID = row.mid
    }
    if (!current.messageID && row.mid) current.messageID = row.mid
    if (at > current.at) current.at = at
    if (!current.text && text) current.text = text
    if (!current.title && row.title) current.title = row.title
  }

  // Pick the best matches first (rank), then present them newest group first, so
  // the pickers' category headings run Today → Earlier whatever the relevance order.
  const hits = [...sessions.entries()]
    .sort(([, left], [, right]) => left.rank - right.rank)
    .slice(0, MAX_SESSIONS)
    .map(([sessionID, session]) => ({
      sessionID,
      ...(session.messageID ? { messageID: session.messageID } : {}),
      title: session.title,
      when: session.at ? when(session.at, now) : "unknown",
      category: session.at ? category(session.at, now) : "Earlier",
      snippet: session.text ? snippet(session.text, terms) : "",
      at: session.at,
      rank: session.rank,
    }))

  return sortHits(hits)
}
