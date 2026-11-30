// @ts-nocheck
// Remove the ts-nocheck once @opentui/core and @opentui/solid are installed in
// this workspace: the JSX intrinsics come from there, and OpenCode supplies
// them at runtime.
/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import { Show } from "solid-js"
import type { Prefs } from "./prefs.ts"
import { ThemePanel } from "./panel.tsx"

type Context = Plugin.Context

export const PANEL = "themes"

export function registerThemePanel(
  context: Context,
  prefs: any,
  update: (mutation: (draft: Prefs) => void) => Promise<void>,
  apply: (name: string) => Promise<void>,
) {
  const options = context.options as { bindPanel?: string | false }

  context.ui.slot({
    append: "session.panel",
    render: (panel) => (
      <Show when={panel.name === PANEL}>
        <ThemePanel context={context} panel={panel} prefs={prefs} update={update} apply={apply} />
      </Show>
    ),
  })

  context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "theme.panel",
        title: "Theme grid",
        description: "Every built-in theme as a grid: hover to preview, click to keep",
        group: "Theme",
        bind: options.bindPanel ?? "<leader>p",
        palette: true,
        slash: { name: "theme-grid" },
        run: () => {
          const opened = context.ui.panel.open(PANEL, { presentation: "panel" })
          if (!opened) context.ui.toast.show({ variant: "warning", message: "open a session first: the theme grid docks beside it" })
        },
      },
    ],
    bindings: ["theme.panel"],
  }))
}
