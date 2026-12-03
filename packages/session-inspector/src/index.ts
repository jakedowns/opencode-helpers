/**
 * Server half: the panel is the feature, and the only write is the report file.
 *
 * A server plugin cannot read saved permissions on 2.4.2. `ctx.permission`
 * covers pending requests only, `permission.saved.list/update/remove` are
 * HTTP-only, and `PermissionSaved.add/update/remove` publish no bus event, so a
 * copy cannot be kept in sync (#61767). The desktop panel is a window entry, so
 * it reads them through the app's own server client instead: see
 * `src/collect.ts` and the "Where the data comes from" section of the README.
 *
 * The GUI has no filesystem access, so this half saves the standalone HTML
 * report under the session's `.opencode/reports` and returns both the absolute
 * path and the workspace-relative one the browser pane needs.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Plugin } from "@opencode/plugin";
import { ReportRpc } from "./rpc.js";

export default Plugin.define({
  id: "jakedowns.session-inspector",
  async setup(ctx) {
    await ctx.rpc.register(ReportRpc, {
      write: async (input) => {
        const { sessionID, directory, html } = input as {
          sessionID: string;
          directory: string;
          html: string;
        };
        const safe = sessionID.replace(/[^A-Za-z0-9_-]/g, "_");
        const relative = path.join(".opencode", "reports", `capabilities-${safe}.html`);
        const absolute = path.resolve(directory, relative);
        await mkdir(path.dirname(absolute), { recursive: true });
        await writeFile(absolute, html, "utf8");
        return { absolute, relative: relative.split(path.sep).join("/") };
      },
    });
  },
});
