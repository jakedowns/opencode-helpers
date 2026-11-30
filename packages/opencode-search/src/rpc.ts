import { Rpc } from "@opencode/plugin/rpc"

/** One session a query matched, as the picker shows it. */
export type Hit = {
  sessionID: string
  /** The message that matched best in it, when the index knows one. */
  messageID?: string
  title: string
  when: string
  category: string
  snippet: string
  at: number
}

export const Hit = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    messageID: { type: "string" },
    title: { type: "string" },
    when: { type: "string" },
    category: { type: "string" },
    snippet: { type: "string" },
    at: { type: "number" },
  },
  required: ["sessionID", "title", "when", "category", "snippet", "at"],
  additionalProperties: false,
} as const

export const Search = Rpc.define({
  id: "jakedowns.search",
  methods: {
    search: {
      input: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { results: { type: "array", items: Hit } },
        required: ["results"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})
