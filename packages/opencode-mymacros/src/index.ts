// The macros are the window's (stored by the desktop app), so the server part only
// gives the plugin a clean id. Everything else is in src/gui.tsx.
import { Plugin } from "@opencode/plugin"

export default Plugin.define({
  id: "jakedowns.mymacros",
  setup() {},
})
