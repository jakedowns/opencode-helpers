// Next/previous theme in the terminal. OpenCode has no theme setter in the
// plugin API, but the TUI watches the folder holding cli.json and re-applies
// `theme.name` whenever the file changes — so writing the name is the switch.
import { Plugin } from "@opencode/plugin/tui"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { cycleOrder, step, type Direction } from "./cycle.ts"
import { configPath, readThemeName, setThemeName, starterDocument } from "./store.ts"
import { knownThemes } from "./themes.ts"
import { registerThemePanel } from "./panel-host.tsx"

type Options = {
  /** cli.json to edit; defaults to the TUI's own config. */
  config?: string
  bindNext?: string | false
  bindPrev?: string | false
  bindPanel?: string | false
  /** Toast after every switch. */
  notify?: boolean
}

export default Plugin.define({
  id: "jakedowns.theme-picker",
  setup(context) {
    const options = context.options as Options
    const file = options.config ? path.resolve(options.config) : configPath()
    const notify = options.notify !== false
    let busy = false

    async function rotate(direction: Direction) {
      if (busy) return
      busy = true
      try {
        let text = ""
        try {
          text = await readFile(file, "utf8")
        } catch {
          // No config yet: cycling creates one.
        }
        const current = text ? readThemeName(text) : undefined
        const next = step(cycleOrder(await knownThemes()), current, direction)
        if (!next || next === current) return
        await writeFile(file, text ? setThemeName(text, next) : starterDocument(next), "utf8")
        if (notify) context.ui.toast.show({ message: `theme → ${next}`, duration: 900 })
      } catch (error) {
        context.ui.toast.show({
          variant: "error",
          message: `theme: ${error instanceof Error ? error.message : String(error)}`,
        })
      } finally {
        busy = false
      }
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "theme.next",
          title: "Next theme",
          description: "Switch to the next theme and remember it in cli.json",
          group: "Theme",
          bind: options.bindNext ?? "<leader>]",
          palette: true,
          slash: { name: "theme-next" },
          run: () => rotate(1),
        },
        {
          id: "theme.prev",
          title: "Previous theme",
          description: "Switch to the previous theme and remember it in cli.json",
          group: "Theme",
          bind: options.bindPrev ?? "<leader>[",
          palette: true,
          slash: { name: "theme-prev" },
          run: () => rotate(-1),
        },
        {
          id: "theme.pick.from_grid",
          title: "Theme list",
          description: "Open the built-in theme list (live preview)",
          group: "Theme",
          bind: false,
          palette: true,
          slash: { name: "theme-picker" },
          run: () => context.keymap.dispatch("theme.switch"),
        },
      ],
      bindings: ["theme.next", "theme.prev"],
    }))

    registerThemePanel(context)
  },
})
