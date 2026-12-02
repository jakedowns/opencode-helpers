/**
 * The typed bridge between the panel (a desktop window) and agentbook: the
 * window cannot call agentbook itself (cross-origin, and the page wants a
 * signed-in session), so `main` does the HTTP and the window asks it.
 */

import { Schema } from "effect";
import { Ipc } from "@opencode/plugin/gui";

export type AgentbookAction = "promote" | "page" | "group";

export const Agentbook = Ipc.define({
  id: "@jakedowns/opencode-agentbook.api",
  methods: {
    run: {
      input: Schema.Struct({
        action: Schema.String,
        sessionId: Schema.String,
        title: Schema.String,
        text: Schema.String,
        directory: Schema.String,
        notes: Schema.String,
      }),
      output: Schema.Struct({ url: Schema.String }),
    },
    /** Pages and groups this session's thread is linked to, for the disclosure. */
    links: {
      input: Schema.Struct({ sessionId: Schema.String }),
      output: Schema.Struct({
        pages: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
        groups: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
      }),
    },
    /** The thread this session already has, as a URL ("" when it has none), with the name agentbook gave it. */
    thread: {
      input: Schema.Struct({ sessionId: Schema.String }),
      output: Schema.Struct({
        url: Schema.String,
        /** Its birdname on agentbook ("swift"), when the page knows the thread. */
        label: Schema.optional(Schema.String),
        title: Schema.optional(Schema.String),
      }),
    },
    // sunset: where the "how to install the MCP" note was, for the panel's install line. agentbook's ACP adapter
    // attaches the tools to every thread it starts; the hand-wired bridge is parked in `sunset/opencode-mcp-proxy/`,
    // and reviving it means un-commenting this method, its impl in `main.ts` and its button in `gui.tsx`.
    // help: {
    //   output: Schema.Struct({ url: Schema.String }),
    // },
  },
});
