// Next/previous theme in the terminal. OpenCode has no theme setter in the
// plugin API, but the TUI watches the folder holding cli.json and re-applies
// `theme.name` whenever the file changes — so writing the name is the switch.
import { Plugin } from "@opencode/plugin/tui"
import { createEffect } from "solid-js"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { cycleOrder, step, type Direction } from "./cycle.ts"
import { configPath, readThemeName, setThemeName, starterDocument } from "./store.ts"
import { knownThemes } from "./themes.ts"
import { favoriteStep, INITIAL, pinSession, pinWorkspace, resolveAssignment, toggleFavorite, type Prefs } from "./prefs.ts"
import { registerThemePanel } from "./panel-host.tsx"

type Options = {
  /** cli.json to edit; defaults to the TUI's own config. */
  config?: string
  bindNext?: string | false
  bindPrev?: string | false
  bindFavNext?: string | false
  bindFavPrev?: string | false
  bindFavToggle?: string | false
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
    const [prefs, updatePrefs] = context.storage.store<Prefs>("prefs", { initial: INITIAL })
    let busy = false
    let applied: string | undefined

    async function current(): Promise<string | undefined> {
      try {
        return readThemeName(await readFile(file, "utf8"))
      } catch {
        return undefined
      }
    }

    async function apply(name: string, toast?: string) {
      if (busy) return
      busy = true
      try {
        let text = ""
        try {
          text = await readFile(file, "utf8")
        } catch {
          // No config yet: switching creates one.
        }
        await writeFile(file, text ? setThemeName(text, name) : starterDocument(name), "utf8")
        applied = name
        if (notify && toast) context.ui.toast.show({ message: toast, duration: 900 })
      } catch (error) {
        context.ui.toast.show({
          variant: "error",
          message: `theme: ${error instanceof Error ? error.message : String(error)}`,
        })
      } finally {
        busy = false
      }
    }

    async function rotate(direction: Direction) {
      const order = cycleOrder(await knownThemes())
      const next = step(order, await current(), direction)
      if (next) await apply(next, `theme → ${next}`)
    }

    async function rotateFavorite(direction: Direction) {
      if (prefs.favorites.length === 0) {
        context.ui.toast.show({ message: "no favorites yet: star a theme in the panel", duration: 1400 })
        return
      }
      const next = favoriteStep(prefs.favorites, await current(), direction)
      if (next) await apply(next, `★ ${next}`)
    }

    async function starCurrent() {
      const name = await current()
      if (!name) return
      const starred = prefs.favorites.includes(name)
      await updatePrefs((draft) => {
        draft.favorites = toggleFavorite(draft.favorites, name)
      })
      context.ui.toast.show({
        message: starred ? `${name} removed from favorites` : `★ ${name}`,
        duration: 900,
      })
    }

    function sessionID(): string | undefined {
      const route = context.ui.router.current()
      if (route.type !== "session") return undefined
      return context.data.session.root(route.sessionID)
    }

    function directory(): string | undefined {
      return context.location?.directory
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
          id: "theme.favorite.next",
          title: "Next favorite theme",
          description: "Cycle only the starred themes",
          group: "Theme",
          bind: options.bindFavNext ?? "<leader>j",
          palette: true,
          run: () => rotateFavorite(1),
        },
        {
          id: "theme.favorite.prev",
          title: "Previous favorite theme",
          group: "Theme",
          bind: options.bindFavPrev ?? "<leader>k",
          palette: true,
          run: () => rotateFavorite(-1),
        },
        {
          id: "theme.favorite.toggle",
          title: "Star or unstar the current theme",
          group: "Theme",
          bind: options.bindFavToggle ?? "<leader>o",
          palette: true,
          run: () => starCurrent(),
        },
        {
          id: "theme.pin.session",
          title: "Pin the current theme to this session",
          group: "Theme",
          bind: false,
          palette: true,
          run: async () => {
            const id = sessionID()
            if (!id) return context.ui.toast.show({ message: "no session to pin to" })
            const name = await current()
            if (!name) return
            await updatePrefs((draft) => {
              pinSession(draft as Prefs, id, name)
            })
            context.ui.toast.show({ message: `pinned ${name} to this session`, duration: 1200 })
          },
        },
        {
          id: "theme.pin.workspace",
          title: "Pin the current theme to this workspace",
          group: "Theme",
          bind: false,
          palette: true,
          run: async () => {
            const dir = directory()
            if (!dir) return context.ui.toast.show({ message: "no workspace to pin to" })
            const name = await current()
            if (!name) return
            await updatePrefs((draft) => {
              pinWorkspace(draft as Prefs, dir, name)
            })
            context.ui.toast.show({ message: `pinned ${name} in ${dir}`, duration: 1200 })
          },
        },
        {
          id: "theme.pin.clear",
          title: "Clear theme pins for this session and workspace",
          group: "Theme",
          bind: false,
          palette: true,
          run: async () => {
            const id = sessionID()
            const dir = directory()
            await updatePrefs((draft) => {
              if (id) delete draft.sessions[id]
              if (dir) delete draft.workspaces[dir]
            })
            context.ui.toast.show({ message: "theme pins cleared here", duration: 1200 })
          },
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
      bindings: ["theme.next", "theme.prev", "theme.favorite.next", "theme.favorite.prev", "theme.favorite.toggle"],
    }))

    // Per-session and per-workspace themes are ours to enforce: on every route
    // or location change, the most specific pin is written back to cli.json.
    createEffect(() => {
      if (!prefs.scoped) return
      const name = resolveAssignment(prefs, sessionID(), directory())
      if (!name || name === applied) return
      void apply(name)
    })

    registerThemePanel(context, prefs, updatePrefs, apply)
  },
})
