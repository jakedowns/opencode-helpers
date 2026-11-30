// cli.json is JSONC and hand-edited, so the theme is patched in place rather
// than re-serialized: comments, key order and the rest of the file survive.
import path from "node:path"
import { homedir } from "node:os"

export function configDirectory(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME?.trim()
  return path.join(xdg || path.join(homedir(), ".config"), "opencode")
}

/** The file the TUI watches for `theme` and keybind changes. */
export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.OPENCODE_CONFIG?.trim()
  return explicit ? path.resolve(explicit) : path.join(configDirectory(env), "cli.json")
}

export function starterDocument(name: string): string {
  return [
    "{",
    '  "$schema": "https://opencode.ai/v2/cli.json",',
    '  "theme": { "name": ' + quote(name) + " }",
    "}",
    "",
  ].join("\n")
}

export function readThemeName(text: string): string | undefined {
  const body = stripBom(text)
  const object = rootObject(body)
  if (object === undefined) return undefined
  const theme = findMember(body, object, "theme")
  if (!theme || body[theme.start] !== "{") return undefined
  const name = findMember(body, theme.start, "name")
  if (!name || body[name.start] !== '"') return undefined
  try {
    return JSON.parse(body.slice(name.start, name.end)) as string
  } catch {
    return undefined
  }
}

/** Returns the document with `theme.name` set, adding `theme` if it is missing. */
export function setThemeName(text: string, name: string): string {
  const body = text.trim() ? stripBom(text) : ""
  const object = body ? rootObject(body) : undefined
  if (object === undefined) return starterDocument(name)

  const theme = findMember(body, object, "theme")
  if (!theme) return insertMember(body, object, "theme", '{ "name": ' + quote(name) + " }")

  if (body[theme.start] !== "{") {
    return body.slice(0, theme.start) + '{ "name": ' + quote(name) + " }" + body.slice(theme.end)
  }

  const current = findMember(body, theme.start, "name")
  if (current) return body.slice(0, current.start) + quote(name) + body.slice(current.end)

  const at = skipTrivia(body, theme.start + 1)
  if (body[at] === "}") return body.slice(0, at) + '"name": ' + quote(name) + body.slice(at)
  return body.slice(0, at) + '"name": ' + quote(name) + "," + body.slice(at)
}

const SAFE_NAME = /^[a-z0-9][a-z0-9._-]*$/i

function quote(name: string): string {
  return SAFE_NAME.test(name) ? '"' + name + '"' : JSON.stringify(name)
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

function skipTrivia(text: string, index: number): number {
  let i = index
  while (i < text.length) {
    const char = text[i]
    if (char === " " || char === "\t" || char === "\n" || char === "\r") {
      i++
      continue
    }
    if (char === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++
      continue
    }
    if (char === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2)
      i = end === -1 ? text.length : end + 2
      continue
    }
    break
  }
  return i
}

function skipString(text: string, index: number): number {
  let i = index + 1
  while (i < text.length) {
    const char = text[i]
    if (char === "\\") {
      i += 2
      continue
    }
    if (char === '"') return i + 1
    i++
  }
  return text.length
}

/** Index of the document's top-level object, or undefined when there is none. */
function rootObject(text: string): number | undefined {
  const at = skipTrivia(text, 0)
  return text[at] === "{" ? at : undefined
}

/** End (exclusive) of the value starting at `index`. */
function valueEnd(text: string, index: number): number {
  const char = text[index]
  if (char === '"') return skipString(text, index)
  if (char === "{" || char === "[") {
    let depth = 0
    let i = index
    while (i < text.length) {
      const current = text[i]
      if (current === '"') {
        i = skipString(text, i)
        continue
      }
      if (current === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) {
        i = skipTrivia(text, i)
        continue
      }
      if (current === "{" || current === "[") depth++
      else if (current === "}" || current === "]") {
        depth--
        if (depth === 0) return i + 1
      }
      i++
    }
    return -1
  }
  let i = index
  while (i < text.length) {
    const current = text[i]
    if (current === "," || current === "}" || current === "]") break
    if (current === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) break
    i++
  }
  return i
}

type Span = { start: number; end: number }

/** Locate `key` directly inside the object starting at `object`. */
function findMember(text: string, object: number, key: string): Span | undefined {
  let i = skipTrivia(text, object + 1)
  while (i < text.length) {
    if (text[i] === "}") return undefined
    if (text[i] !== '"') return undefined
    const keyEnd = skipString(text, i)
    let parsed: string
    try {
      parsed = JSON.parse(text.slice(i, keyEnd)) as string
    } catch {
      return undefined
    }
    i = skipTrivia(text, keyEnd)
    if (text[i] !== ":") return undefined
    const start = skipTrivia(text, i + 1)
    const end = valueEnd(text, start)
    if (end < 0) return undefined
    if (parsed === key) return { start, end }
    i = skipTrivia(text, end)
    if (text[i] === ",") i = skipTrivia(text, i + 1)
  }
  return undefined
}

function insertMember(text: string, object: number, key: string, value: string): string {
  const entry = '"' + key + '": ' + value
  const close = valueEnd(text, object) - 1
  if (close < 0) return text
  const empty = text[skipTrivia(text, object + 1)] === "}"
  if (empty) return text.slice(0, object + 1) + "\n  " + entry + "\n" + text.slice(close)
  return text.slice(0, close) + ", " + entry + "\n" + text.slice(close)
}
