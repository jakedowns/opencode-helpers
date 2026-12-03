/**
 * Shared types for the progress plugin parts.
 *
 * Kept dependency-free so the GUI bundle can import it without pulling in
 * Node built-ins.
 */

export type ProgressStatus = "pending" | "running" | "done" | "error" | "waiting";

export interface ProgressEntry {
  id: string;
  sessionId?: string;
  status: ProgressStatus;
  /** Task label; may contain `\n` line breaks. */
  title: string;
  /** Optional detail; may contain `\n` line breaks. */
  detail?: string | null;
  /** 0..1 fraction, or null when unknown. */
  progress?: number | null;
  parentId?: string | null;
  startedAt?: number;
  createdAt?: number;
  updatedAt?: number;
  /**
   * View-plane metadata: a user dismissed this task, with the rolled-up
   * status at dismiss time. Written by the plugin (atomic + locked, spec
   * §4.3/§4.4), preserved by agent/relay upserts, cleared on lifecycle
   * restart. Revival semantics live in tree.ts `isDismissed`.
   */
  dismissed?: { status: string; at: number } | null;
  /**
   * View-plane tombstone: the user cleared the list while this entry was
   * finished or dismissed. The record stays on disk (and in reports), but
   * views hide it and counts ignore it. Any agent upsert removes the marker,
   * reviving the entry.
   */
  cleared?: { at: number; status?: string } | null;
  /**
   * Origin marker: this entry was created by the out-of-band relay rather
   * than by an agent progress call. The optional task-list mirror uses it to
   * hide successful command runs while keeping agent tasks and relay errors.
   */
  relay?: boolean;
  /** View-plane marker: created by a subagent session. */
  subagent?: boolean;
  /** Subagent type when known (`explore`, `general`, …). */
  subagentAgent?: string | null;
  /** Subagent session title, captured from `session.created`. */
  subagentName?: string | null;
  /**
   * Where the last agent update was reported, for jumping back into the chat.
   * `messageId` is a **user prompt** id: the session timeline can seek to it
   * (and load older history around it), while assistant/tool-call ids are not
   * jump targets. `sessionId` is the author, which stays the child session
   * for subagent work even after the entry is adopted under its parent.
   */
  origin?: ProgressOrigin | null;
}

/** A chat position a progress entry can jump back to. */
export interface ProgressOrigin {
  /** Session that reported the update. */
  sessionId: string;
  /** The user prompt message id to scroll to. */
  messageId: string;
  /** When the origin was captured, in epoch ms. */
  at?: number;
}

export type SayNoteKind = "intent" | "update" | "blocked" | "question";

/** One durable mid-turn narration note; rendered outside the task tree. */
export interface SayNote {
  /** Stable id, unique within the store. */
  id: string;
  /** Session that authored the note (may be a subagent). */
  sessionId: string;
  text: string;
  kind: SayNoteKind;
  eta?: string | null;
  /** Subagent type when the author is a child session. */
  agent?: string | null;
  at: number;
}

export interface ProgressState {
  entries: Record<string, ProgressEntry>;
  /** Newest-first note ring buffer per author session (see state.ts). */
  notes?: Record<string, SayNote[]>;
  version?: number;
}

export interface TreeNode extends ProgressEntry {
  /** Stable key from the state file map (may be session-scoped). */
  key: string;
  children: TreeNode[];
  /**
   * The entry's own stored `updatedAt`, before buildTree projects the latest
   * child update onto `updatedAt`. Dismissal logic uses this to tell "the
   * agent re-reported this task" apart from "a child ticked / a sibling moved".
   */
  reportedAt?: number;
}
