/**
 * What a native macOS toast shows, and how to ask `osascript` to show it.
 *
 * The formatting and option parsing here are pure so they can be tested without
 * macOS, a running OpenCode server, or a real notification.
 */

import { spawn } from "node:child_process"

export interface MacNotification {
  /** The bold first line. */
  readonly title: string
  /** The smaller line between the title and the body. */
  readonly subtitle: string
  /** The message itself. */
  readonly body: string
  /** A named macOS alert sound, or false for silence. */
  readonly sound: string | false
}

export interface ResolvedOptions {
  readonly enabled: boolean
  readonly title: string
  readonly sound: string | false
  /** How long to wait for the prompt to be answered before showing the toast. */
  readonly delayMs: number
  /** Longest body the toast carries; macOS truncates long ones anyway. */
  readonly bodyLimit: number
  /** Whether permission requests toast. */
  readonly permission: boolean
  /** `form.created` metadata kinds that toast. `question` is the question prompt. */
  readonly formKinds: ReadonlySet<string>
  readonly debug: boolean
}

export interface PermissionInput {
  readonly action: string
  readonly resources?: readonly string[]
  readonly message?: string
  /** The root session's title, when known. */
  readonly sessionTitle?: string
}

export interface QuestionInput {
  readonly title?: string
  readonly metadata?: Record<string, unknown>
  readonly fields?: readonly {
    readonly label?: string
    readonly description?: string
    readonly key?: string
  }[]
  /** The root session's title, when known. */
  readonly sessionTitle?: string
}

/** Alert sounds shipped with macOS. Anything else is ignored. */
const SOUNDS = new Set([
  "default",
  "Basso",
  "Blow",
  "Bottle",
  "Frog",
  "Funk",
  "Glass",
  "Hero",
  "Morse",
  "Ping",
  "Pop",
  "Purr",
  "Sosumi",
  "Submarine",
  "Tink",
])

const DEFAULT_FORM_KINDS = ["question"]

export function resolveOptions(raw: unknown): ResolvedOptions {
  const value = isRecord(raw) ? raw : {}
  return {
    enabled: value.enabled !== false,
    title: text(value.title)?.slice(0, 60) ?? "OpenCode",
    sound: value.sound === false ? false : soundName(value.sound) ?? "Glass",
    delayMs: integer(value.delayMs, 1_200, 0, 10_000),
    bodyLimit: integer(value.bodyLimit, 180, 40, 400),
    permission: value.permission !== false,
    formKinds: new Set(
      (Array.isArray(value.formKinds) ? value.formKinds : DEFAULT_FORM_KINDS)
        .map((kind) => text(kind))
        .filter((kind): kind is string => kind !== undefined),
    ),
    debug: value.debug === true,
  }
}

export function formatPermission(input: PermissionInput, options: ResolvedOptions): MacNotification {
  const action = text(input.action) ?? "permission"
  const resources = (input.resources ?? []).map((resource) => text(resource)).filter(isText)
  const detail =
    text(input.message) ??
    (resources.length > 0 ? `${action}: ${resources.join(", ")}` : `${action} needs your approval.`)

  return {
    title: options.title,
    subtitle: subtitle("Permission required", input.sessionTitle),
    body: clip(detail, options.bodyLimit),
    sound: options.sound,
  }
}

export function formatQuestion(input: QuestionInput, options: ResolvedOptions): MacNotification {
  const field = input.fields?.find((candidate) => text(candidate.label) || text(candidate.description))
  const question =
    text(input.title) ??
    text(field?.label) ??
    text(field?.description) ??
    "OpenCode has a question for you."

  return {
    title: options.title,
    subtitle: subtitle("Question", input.sessionTitle),
    body: clip(question, options.bodyLimit),
    sound: options.sound,
  }
}

/** The `metadata.kind` a form carries, if any. */
export function formKind(metadata: Record<string, unknown> | undefined): string | undefined {
  return text(metadata?.kind)
}

/** Collapses whitespace and shortens to `max` characters, preferring a word boundary. */
export function clip(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim()
  const chars = Array.from(flat)
  if (chars.length <= max) return flat
  const cut = chars.slice(0, Math.max(1, max - 1)).join("")
  const space = cut.lastIndexOf(" ")
  const shortened = (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/, "")
  return `${shortened || cut}…`
}

/** The arguments that show `note` through `/usr/bin/osascript`. */
export function osascriptArgs(note: MacNotification): string[] {
  const sound = typeof note.sound === "string" && SOUNDS.has(note.sound) ? note.sound : undefined
  const script = [
    "on run argv",
    `  display notification (item 1 of argv) with title (item 2 of argv) subtitle (item 3 of argv)${sound ? ` sound name "${sound}"` : ""}`,
    "end run",
  ].join("\n")
  return ["-e", script, note.body, note.title, note.subtitle]
}

/**
 * Shows a toast without waiting for it. Failures are logged at most; a missing
 * notification permission is the user's decision, not the plugin's error.
 */
export function sendMacNotification(note: MacNotification, log: (message: string) => void = () => {}): void {
  if (process.platform !== "darwin") {
    log("not macOS; no toast shown")
    return
  }

  let child: ReturnType<typeof spawn>
  try {
    child = spawn("/usr/bin/osascript", osascriptArgs(note), { stdio: ["ignore", "ignore", "pipe"] })
  } catch (error) {
    log(`could not start osascript: ${messageOf(error)}`)
    return
  }

  let stderr = ""
  child.stderr?.on("data", (chunk) => {
    if (stderr.length < 4_000) stderr += String(chunk)
  })
  const timer = setTimeout(() => child.kill(), 5_000)
  timer.unref?.()
  child.once("error", (error) => {
    clearTimeout(timer)
    log(`osascript failed: ${messageOf(error)}`)
  })
  child.once("close", (code) => {
    clearTimeout(timer)
    if (code !== 0 && stderr.trim()) log(`osascript exited ${code}: ${stderr.trim()}`)
  })
  child.unref()
}

function subtitle(category: string, sessionTitle: string | undefined): string {
  const title = text(sessionTitle)
  return title ? `${category} · ${clip(title, 80)}` : category
}

function soundName(value: unknown): string | undefined {
  const name = text(value)
  return name && SOUNDS.has(name) ? name : undefined
}

function integer(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.floor(value)))
    : fallback
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.replace(/\s+/g, " ").trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function isText(value: string | undefined): value is string {
  return value !== undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
