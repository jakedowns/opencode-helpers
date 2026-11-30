// ⌘⌥P or /search-messages <words>: the picker finds a session by what was said in
// it, then opens it. Its own search only matches titles. (⌘P stays the palette.)
import { Command, Plugin } from "@opencode/plugin/gui"
import { Search, type Hit } from "./rpc.ts"

/** The desktop app's own server: the one that runs this plugin and holds the database. */
const SERVER = "sidecar"

export default Plugin.define({
  i18n: {
    en: {
      "command.title": "Search messages in past sessions",
      "command.description": "Find a session by what was said in it",
      "prompt.title": "Search messages",
      "prompt.placeholder": "words you remember",
      "alert.failed": "Couldn't search",
      "alert.empty": "No matches",
    },
  },
  setup(ctx) {
    ctx.add(Command, (): Command => ({
      id: "search.messages",
      title: ctx.t("command.title"),
      description: ctx.t("command.description"),
      keywords: "find grep transcript history recall",
      section: "session",
      bind: "mod+alt+p",
      slash: { name: "search-messages", arguments: true },
      featured: true,
      run: async (input?: string) => {
        const typed = typeof input === "string" ? input.trim() : ""
        const query =
          typed || (await ctx.dialogs.prompt({ title: ctx.t("prompt.title"), placeholder: ctx.t("prompt.placeholder") }))?.trim()
        if (!query) return

        let results: Hit[]
        try {
          const answer = (await ctx.client.rpc(Search).search({ query })) as { results: Hit[] }
          results = answer.results
        } catch (error) {
          await ctx.dialogs.alert({
            title: ctx.t("alert.failed"),
            description: error instanceof Error ? error.message : String(error),
          })
          return
        }

        if (!results.length) {
          await ctx.dialogs.alert({ title: ctx.t("alert.empty"), description: `Nothing for "${query}"` })
          return
        }

        const chosen = await ctx.dialogs.select<string>({
          title: `${results.length} session${results.length === 1 ? "" : "s"} for "${query}"`,
          options: results.map((hit) => ({
            title: hit.title,
            description: [hit.when, hit.snippet].filter(Boolean).join(" · "),
            value: hit.sessionID,
            group: hit.category,
          })),
        })

        if (chosen) ctx.tabs.open({ server: SERVER, id: chosen }, { focus: true })
      },
    }))
  },
})
