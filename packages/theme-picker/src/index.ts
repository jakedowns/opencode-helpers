// The server half exists only so the package can be declared as an OpenCode
// plugin; every command lives in the TUI entry (`./tui`).
import { Plugin } from "@opencode/plugin"

export default Plugin.define({
  id: "jakedowns.theme-picker",
  setup() {},
})
