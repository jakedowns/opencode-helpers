// Your own /slash and palette commands, configured in a side panel. A macro is a
// name, a palette title and the text it puts in the composer — "from the user
// side", so it can be read and edited before sending.
import { For, Show, createEffect, createSignal, onCleanup } from "solid-js"
import { Schema } from "effect"
import {
  Command,
  MenuItem,
  Panel,
  Plugin,
  Registry,
  Store,
  usePlugin,
  type IconName,
  type PanelTab,
} from "@opencode/plugin/gui"

const Macro = Schema.Struct({
  id: Schema.String,
  slash: Schema.String,
  title: Schema.String,
  text: Schema.String,
})
type Macro = typeof Macro.Type

const Prefs = Schema.Struct({ macros: Schema.Array(Macro) })
type Prefs = typeof Prefs.Type

/**
 * The Launcher panel's handoff: it reads these tiles and, while its owner row
 * says it owns the New tab view, this package withdraws its own row below. The
 * ids are fixed so neither package imports the other; without the Launcher the
 * row registers as usual.
 */
type LauncherTile = {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly icon: IconName
  readonly order: number
  readonly opened: boolean
  run(): void
}
const LauncherTiles = Registry.define<LauncherTile>("@jakedowns/opencode-launcher-panel.tiles")
const LauncherOwner = Registry.define<{ readonly ownsNewTab: boolean }>(
  "@jakedowns/opencode-launcher-panel.owner",
)

/** The one included example: /grill and "grill me". */
const EXAMPLE: Macro = {
  id: "grill",
  slash: "grill",
  title: "grill me",
  text: "use question tool to walk me through that",
}

const definition = Plugin.define({
  stores: {
    prefs: Store.global(Prefs, { macros: [EXAMPLE] }),
  },
  i18n: {
    en: {
      "panel.title": "Macros",
      "panel.group": "Macros",
      "panel.hint": "Each macro is a /slash and a palette command. Both insert its text into the composer, from your side.",
      "panel.new": "New macro",
      "panel.empty": "No macros yet.",
      "dialog.new": "New macro",
      "dialog.edit": "Edit macro",
      "dialog.slash": "Slash name",
      "dialog.title": "Palette title",
      "dialog.text": "Inserts",
      "dialog.save": "Save",
      "dialog.cancel": "Cancel",
      "error.slash": "A slash name is lowercase letters, digits, - or _.",
      "error.taken": "That slash name is already a macro.",
      "error.text": "Say what it inserts.",
    },
  },
})

function Macros() {
  const ctx = usePlugin<typeof definition>()
  const macros = () => ctx.stores.prefs.value.macros

  const save = (next: Macro[]) =>
    ctx.stores.prefs.update((draft) => {
      draft.macros = next
    })

  const put = (macro: Macro) => {
    const current = macros()
    const at = current.findIndex((item) => item.id === macro.id)
    save(at >= 0 ? current.map((item) => (item.id === macro.id ? macro : item)) : [...current, macro])
  }

  const remove = (macro: Macro) => save(macros().filter((item) => item.id !== macro.id))

  const edit = (macro?: Macro) => {
    const [slash, setSlash] = createSignal(macro?.slash ?? "")
    const [title, setTitle] = createSignal(macro?.title ?? "")
    const [text, setText] = createSignal(macro?.text ?? "")
    const [error, setError] = createSignal("")

    const commit = () => {
      const name = slash()
        .trim()
        .replace(/^\//, "")
        .toLowerCase()
      if (!/^[a-z0-9][a-z0-9-_]*$/.test(name)) return setError(ctx.t("error.slash"))
      const body = text().trim()
      if (!body) return setError(ctx.t("error.text"))
      const id = macro?.id ?? crypto.randomUUID()
      if (macros().some((item) => item.id !== id && item.slash === name)) return setError(ctx.t("error.taken"))
      put({ id, slash: name, title: title().trim() || name, text: body })
      dialog.close()
    }

    const dialog = ctx.dialogs.open(() => (
      <ctx.ui.Dialog
        title={macro ? ctx.t("dialog.edit") : ctx.t("dialog.new")}
        size="fit"
        footer={
          <>
            <ctx.ui.Button variant="ghost" onClick={() => dialog.close()}>
              {ctx.t("dialog.cancel")}
            </ctx.ui.Button>
            <ctx.ui.Button variant="contrast" onClick={commit}>
              {ctx.t("dialog.save")}
            </ctx.ui.Button>
          </>
        }
      >
        <ctx.ui.TextInput
          label={ctx.t("dialog.slash")}
          value={slash()}
          placeholder="grill"
          onInput={setSlash}
          autofocus
        />
        <ctx.ui.TextInput
          label={ctx.t("dialog.title")}
          value={title()}
          placeholder="grill me"
          onInput={setTitle}
        />
        <ctx.ui.TextInput
          label={ctx.t("dialog.text")}
          value={text()}
          placeholder={EXAMPLE.text}
          onInput={setText}
        />
        <Show when={error()}>
          <div style={{ color: "var(--color-danger, #c33)", "font-size": "12px" }}>{error()}</div>
        </Show>
      </ctx.ui.Dialog>
    ))
  }

  return (
    <div style={{ display: "flex", "flex-direction": "column", gap: "10px", padding: "12px", "min-width": "0" }}>
      <div style={{ opacity: 0.7, "font-size": "12px", "line-height": "1.4" }}>{ctx.t("panel.hint")}</div>
      <Show when={macros().length === 0}>
        <div style={{ opacity: 0.6, "font-size": "13px" }}>{ctx.t("panel.empty")}</div>
      </Show>
      <For each={macros()}>
        {(macro) => (
          <div
            style={{
              display: "flex",
              "align-items": "center",
              gap: "6px",
              "border-bottom": "1px solid var(--color-border-weak, rgba(128,128,128,0.25))",
              "padding-bottom": "8px",
            }}
          >
            <div style={{ flex: "1", "min-width": "0" }}>
              <div style={{ "font-size": "13px", "font-weight": "600" }}>/{macro.slash}</div>
              <div
                style={{
                  opacity: 0.65,
                  "font-size": "12px",
                  overflow: "hidden",
                  "text-overflow": "ellipsis",
                  "white-space": "nowrap",
                }}
                title={macro.text}
              >
                {macro.title}
              </div>
            </div>
            <ctx.ui.Button size="small" variant="ghost" onClick={() => edit(macro)}>
              Edit
            </ctx.ui.Button>
            <ctx.ui.Button size="small" variant="ghost-muted" onClick={() => remove(macro)}>
              Delete
            </ctx.ui.Button>
          </div>
        )}
      </For>
      <ctx.ui.Button variant="neutral" icon="console" onClick={() => edit()}>
        {ctx.t("panel.new")}
      </ctx.ui.Button>
    </div>
  )
}

const tab: PanelTab = {
  id: "macros",
  get title() {
    return "Macros"
  },
  closable: "compact",
  fallback: true,
}

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  // A command per macro, re-registered when the list changes: /grill and "grill me".
  createEffect(() => {
    const macros = ctx.stores.prefs.value.macros
    const withdraw = macros.map((macro) =>
      ctx.add(Command, (): Command => ({
        id: `macro.${macro.id}`,
        title: macro.title || macro.slash,
        description: macro.text,
        keywords: `macro slash ${macro.slash}`,
        group: ctx.t("panel.group"),
        section: "prompt",
        slash: { name: macro.slash },
        run: () => {
          const composer = ctx.screen.current()?.composer
          if (!composer) return
          composer.insert(macro.text)
          composer.focus()
        },
      })),
    )
    onCleanup(() => withdraw.forEach((done) => done()))
  })

  const open = () => {
    const session = ctx.sessions.current()
    if (session) ctx.layout.open(`${ctx.id}:macros`, session)
  }

  ctx.add(Command, (): Command => ({
    id: "configure",
    title: "Macros: configure",
    description: "Your /slash and palette macros",
    keywords: "macro macros slash prompt snippet",
    group: ctx.t("panel.group"),
    section: "prompt",
    featured: true,
    run: open,
  }))

  const macrosOpened = () => {
    const session = ctx.sessions.current()
    return !!session && ctx.layout.state(`${ctx.id}:macros`, session) !== "closed"
  }

  ctx.add(LauncherTiles, (): LauncherTile => ({
    id: "macros",
    title: ctx.t("panel.title"),
    icon: "console",
    order: 150,
    opened: macrosOpened(),
    run: open,
  }))

  ctx.add(MenuItem, (): MenuItem | undefined => {
    if (ctx.list(LauncherOwner).some((owner) => owner.ownsNewTab)) return undefined
    return {
      menu: "session.panel",
      id: "macros",
      title: ctx.t("panel.title"),
      icon: "console",
      order: 150,
      opened: macrosOpened(),
      run: open,
    }
  })

  ctx.add(Panel, {
    id: "macros",
    region: "side",
    width: "narrow",
    mobile: {
      get title() {
        return ctx.t("panel.title")
      },
      order: 150,
      kind: "menu",
      icon: "console",
    },
    list: (input) => (input.open.includes("macros") ? [tab] : []),
    render: () => <Macros />,
  })
}

export default Plugin.define({ ...definition, setup })
