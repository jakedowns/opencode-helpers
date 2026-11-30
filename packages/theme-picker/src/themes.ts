import { readdir } from "node:fs/promises"
import path from "node:path"
import { configDirectory } from "./store.ts"

/** Built-in TUI themes in v2.4.x. "system" is appended by cycleOrder. */
export const BUILTIN_THEMES = [
  "aura",
  "ayu",
  "carbonfox",
  "catppuccin",
  "catppuccin-frappe",
  "catppuccin-macchiato",
  "cobalt2",
  "cursor",
  "dracula",
  "everforest",
  "flexoki",
  "github",
  "gruvbox",
  "kanagawa",
  "lucent-orng",
  "material",
  "matrix",
  "mercury",
  "monokai",
  "nightowl",
  "nord",
  "one-dark",
  "opencode",
  "opencode-classic",
  "orng",
  "osaka-jade",
  "palenight",
  "rosepine",
  "solarized",
  "synthwave84",
  "tokyonight",
  "vercel",
  "vesper",
  "zenburn",
] as const

/** Theme files are discovered by name: `~/.config/opencode/themes/<name>.json`. */
export async function customThemes(directory: string): Promise<string[]> {
  try {
    const entries = await readdir(directory, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isFile() && /\.jsonc?$/i.test(entry.name))
      .map((entry) => entry.name.replace(/\.jsonc?$/i, ""))
  } catch {
    return []
  }
}

export async function knownThemes(options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<string[]> {
  const cwd = options.cwd ?? process.cwd()
  const env = options.env ?? process.env
  const custom = [
    ...(await customThemes(path.join(configDirectory(env), "themes"))),
    ...(await customThemes(path.join(cwd, ".opencode", "themes"))),
  ]
  return [...BUILTIN_THEMES, ...custom]
}
