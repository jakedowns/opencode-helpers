// /search-messages <words> in the terminal: the same query, the same picker,
// then the session opens.
import { Plugin } from "@opencode/plugin/tui"
import { Search, type Hit } from "./rpc.ts"

export default Plugin.define({
  id: "jakedowns.search",
  setup(context) {
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "search.messages",
          title: "Search messages in past sessions",
          group: "Search",
          palette: true,
          slash: { name: "search-messages", arguments: true },
          run: async (input?: string) => {
            const typed = typeof input === "string" ? input.trim() : ""
            const query =
              typed ||
              (
                await context.ui.dialog.prompt({
                  title: "Search messages",
                  placeholder: "words you remember",
                })
              )?.trim()
            if (!query) return

            let results: Hit[]
            try {
              const answer = (await context.client.rpc(Search).search({ query })) as { results: Hit[] }
              results = answer.results
            } catch (error) {
              context.ui.toast.show({
                title: "Search",
                message: `Couldn't search: ${error instanceof Error ? error.message : String(error)}`,
              })
              return
            }

            if (!results.length) {
              context.ui.toast.show({
                title: "Search",
                message: `Nothing for "${query}"`,
              })
              return
            }

            const chosen = await context.ui.dialog.select({
              title: `${results.length} session${results.length === 1 ? "" : "s"} for "${query}"`,
              options: results.map((hit) => ({
                title: hit.title,
                value: hit.sessionID,
                description: [hit.when, hit.snippet].filter(Boolean).join(" · "),
                category: hit.category,
              })),
            })

            if (chosen) context.ui.router.navigate({ type: "session", sessionID: chosen })
          },
        },
      ],
      bindings: ["search.messages"],
    }))
  },
})
