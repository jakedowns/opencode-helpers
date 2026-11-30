// A built-in palette is flattened into the V1 theme document OpenCode still
// reads from ~/.config/opencode/themes/<name>.json (it migrates V1 on load).
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"

export type Palette = { name: string; mode: "dark" | "light"; c: Record<string, string> }

/** The colors the editor exposes, in the order the panel lists them. */
export const THEME_FIELDS = [
  { key: "bg", label: "background", token: "background" },
  { key: "panel", label: "panel", token: "backgroundPanel" },
  { key: "panelHigh", label: "element", token: "backgroundElement" },
  { key: "border", label: "border", token: "border" },
  { key: "text", label: "text", token: "text" },
  { key: "muted", label: "muted text", token: "textMuted" },
  { key: "link", label: "accent / link", token: "primary" },
  { key: "heading", label: "heading", token: "accent" },
  { key: "kw", label: "keyword", token: "syntaxKeyword" },
  { key: "str", label: "string", token: "syntaxString" },
  { key: "fn", label: "function", token: "syntaxFunction" },
  { key: "com", label: "comment", token: "syntaxComment" },
  { key: "err", label: "error", token: "error" },
  { key: "warn", label: "warning", token: "warning" },
  { key: "ok", label: "success", token: "success" },
  { key: "diffAdd", label: "diff added bg", token: "diffAddedBg" },
  { key: "diffRem", label: "diff removed bg", token: "diffRemovedBg" },
] as const

export function isHex(value: string): boolean {
  return /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value.trim())
}

export function toThemeDocument(palette: Palette) {
  const color = (key: string) => {
    const value = palette.c[key] ?? palette.c.text ?? "#ffffff"
    return { dark: value, light: value }
  }
  return {
    $schema: "https://opencode.ai/theme.json",
    theme: {
      primary: color("link"),
      secondary: color("muted"),
      accent: color("heading"),
      error: color("err"),
      warning: color("warn"),
      success: color("ok"),
      info: color("info"),
      text: color("text"),
      textMuted: color("muted"),
      background: color("bg"),
      backgroundPanel: color("panel"),
      backgroundElement: color("panelHigh"),
      border: color("border"),
      borderActive: color("link"),
      borderSubtle: color("panelHigh"),
      diffAdded: color("addText"),
      diffRemoved: color("remText"),
      diffContext: color("muted"),
      diffAddedBg: color("diffAdd"),
      diffRemovedBg: color("diffRem"),
      diffContextBg: color("panel"),
      diffHunkHeader: color("muted"),
      diffHighlightAdded: color("addText"),
      diffHighlightRemoved: color("remText"),
      diffLineNumber: color("faint"),
      diffAddedLineNumberBg: color("diffAdd"),
      diffRemovedLineNumberBg: color("diffRem"),
      markdownText: color("text"),
      markdownHeading: color("heading"),
      markdownLink: color("link"),
      markdownLinkText: color("link"),
      markdownCode: color("code"),
      markdownBlockQuote: color("muted"),
      markdownEmph: color("heading"),
      markdownStrong: color("text"),
      markdownHorizontalRule: color("border"),
      markdownListItem: color("link"),
      markdownListEnumeration: color("muted"),
      markdownImage: color("link"),
      markdownImageText: color("muted"),
      markdownCodeBlock: color("code"),
      syntaxComment: color("com"),
      syntaxKeyword: color("kw"),
      syntaxFunction: color("fn"),
      syntaxVariable: color("text"),
      syntaxString: color("str"),
      syntaxNumber: color("num"),
      syntaxType: color("typ"),
      syntaxOperator: color("pun"),
      syntaxPunctuation: color("pun"),
    },
  }
}

/** Writes `<name>.json` into the themes directory and returns its path. */
export async function writeThemeFile(directory: string, name: string, palette: Palette): Promise<string> {
  await mkdir(directory, { recursive: true })
  const file = path.join(directory, name + ".json")
  await writeFile(file, JSON.stringify(toThemeDocument(palette), null, 2) + "\n", "utf8")
  return file
}
