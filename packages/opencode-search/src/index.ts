// The search runs on the server, where the database is: the desktop windows and
// the CLI only ask it, since a window has no Node to read SQLite with.
import { Plugin } from "@opencode/plugin"
import { Search } from "./rpc.ts"
import { searchMessages } from "./search.ts"

export default Plugin.define({
  id: "jakedowns.search",
  async setup(ctx) {
    await ctx.rpc.register(Search, {
      search: async (input) => {
        const { query } = input as { query: string }
        const results = await searchMessages(query)
        return {
          results: results.map(({ sessionID, messageID, title, when, category, snippet, at }) => ({
            sessionID,
            ...(messageID ? { messageID } : {}),
            title,
            when,
            category,
            snippet,
            at,
          })),
        }
      },
    })
  },
})
