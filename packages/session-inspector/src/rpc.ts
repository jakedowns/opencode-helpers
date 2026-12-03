/**
 * The one write this panel needs: the server half saves the standalone report,
 * and hands the GUI both paths to open it. Shared by `src/index.ts` and the
 * `gui-experimental` bundle.
 */

import { Rpc } from "@opencode/plugin/rpc";

export interface ReportFile {
  /** What `desktop.launch` needs. */
  readonly absolute: string;
  /** What the browser pane opens, relative to the session's workspace. */
  readonly relative: string;
}

export const ReportRpc = Rpc.define({
  id: "opencode-session-inspector",
  methods: {
    write: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          directory: { type: "string" },
          html: { type: "string" },
        },
        required: ["sessionID", "directory", "html"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          absolute: { type: "string" },
          relative: { type: "string" },
        },
        required: ["absolute", "relative"],
        additionalProperties: false,
      },
    },
  },
  events: {},
});
