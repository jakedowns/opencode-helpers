/**
 * Server half: the panel is the whole feature, and it is read-only.
 *
 * A server plugin cannot read saved permissions on 2.4.2. `ctx.permission`
 * covers pending requests only, `permission.saved.list/update/remove` are
 * HTTP-only, and `PermissionSaved.add/update/remove` publish no bus event, so a
 * copy cannot be kept in sync (#61767). The desktop panel is a window entry, so
 * it reads them through the app's own server client instead: see
 * `src/collect.ts` and the "Where the data comes from" section of the README.
 *
 * This entry gives the plugin a stable id and marks where a hook would go once
 * saved permissions reach server plugins.
 */
import { Plugin } from "@opencode/plugin"

export default Plugin.define({
  id: "jakedowns.session-inspector",
  setup() {},
})
