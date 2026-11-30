// @ts-nocheck
// Remove the ts-nocheck once @opentui/core and @opentui/solid are installed in
// this workspace: the JSX intrinsics come from there, and OpenCode supplies
// them at runtime.
/** @jsxImportSource @opentui/solid */
// The theme panel: a grid of built-ins (hover previews, click keeps it), a
// favorites ring, per-session/workspace pins, and an editor for a new theme.
import type { Plugin } from "@opencode/plugin/tui"
import type { PanelInput } from "@opencode/plugin/tui/context"
import { For, Show, createMemo, createSignal, onCleanup } from "solid-js"
import { readFile, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { PALETTES } from "./palettes.ts"
import { configDirectory, configPath, readThemeName, setThemeName, starterDocument } from "./store.ts"
import { THEME_FIELDS, isHex, writeThemeFile, type Palette } from "./theme-file.ts"
import { favoriteStep, pinSession, pinWorkspace, toggleFavorite, type Prefs } from "./prefs.ts"

type Context = Plugin.Context
type Props = {
  context: Context
  panel: PanelInput
  prefs: Prefs
  update: (mutation: (draft: Prefs) => void) => Promise<void>
  apply: (name: string) => Promise<void>
}

const ALL = PALETTES
const DRAFT = "_theme-picker-draft"
const SWATCHES = ["kw", "str", "fn", "num", "typ", "ok", "err", "diffAdd", "diffRem"]

export function ThemePanel(props: Props) {
  const file = () => (props.context.options.config ? path.resolve(String(props.context.options.config)) : configPath())
  const themesDir = () => path.join(configDirectory(), "themes")

  const [view, setView] = createSignal<"grid" | "editor">("grid")
  const [hover, setHover] = createSignal<string | undefined>(undefined)
  const [committed, setCommitted] = createSignal<string | undefined>(undefined)
  const [draft, setDraft] = createSignal<Palette | undefined>(undefined)
  const [draftLive, setDraftLive] = createSignal(false)
  const [row, setRow] = createSignal(0)

  void readFile(file(), "utf8")
    .then((text) => setCommitted(readThemeName(text)))
    .catch(() => setCommitted("opencode"))

  const sessionID = () => {
    const route = props.context.ui.router.current()
    return route.type === "session" ? props.context.data.session.root(route.sessionID) : undefined
  }
  const directory = () => props.context.location?.directory

  let timer: ReturnType<typeof setTimeout> | undefined

  async function writeName(name: string) {
    let text = ""
    try {
      text = await readFile(file(), "utf8")
    } catch {
      // first write creates the file
    }
    await writeFile(file(), text ? setThemeName(text, name) : starterDocument(name), "utf8")
  }

  function preview(name: string) {
    if (name === hover()) return
    setHover(name)
    clearTimeout(timer)
    timer = setTimeout(() => void writeName(name), 90)
  }

  function keep(name: string) {
    clearTimeout(timer)
    setCommitted(name)
    void writeName(name).then(() => props.context.ui.toast.show({ message: `theme → ${name}`, duration: 900 }))
  }

  async function favoriteStep2(direction: 1 | -1) {
    const list = props.prefs.favorites
    if (!list.length) {
      props.context.ui.toast.show({ message: "no favorites yet: click a card's star", duration: 1400 })
      return
    }
    const next = favoriteStep(list, committed(), direction)
    if (!next) return
    setHover(next)
    setCommitted(next)
    await props.apply(next)
  }

  async function star(name: string, event?: { stopPropagation?: () => void }) {
    event?.stopPropagation?.()
    await props.update((draft) => {
      draft.favorites = toggleFavorite(draft.favorites, name)
    })
  }

  async function pinSessionHere() {
    const id = sessionID()
    const name = hover() ?? committed()
    if (!id || !name) return
    await props.update((draft) => {
      pinSession(draft, id, name)
    })
    props.context.ui.toast.show({ message: `${name} pinned to this session`, duration: 1200 })
  }

  async function pinWorkspaceHere() {
    const dir = directory()
    const name = hover() ?? committed()
    if (!dir || !name) return
    await props.update((draft) => {
      pinWorkspace(draft, dir, name)
    })
    props.context.ui.toast.show({ message: `${name} pinned to ${dir}`, duration: 1200 })
  }

  async function clearPins() {
    const id = sessionID()
    const dir = directory()
    await props.update((draft) => {
      if (id) delete draft.sessions[id]
      if (dir) delete draft.workspaces[dir]
    })
    props.context.ui.toast.show({ message: "pins cleared here", duration: 1000 })
  }

  function edit(name: string) {
    const base = ALL.find((item) => item.name === name && item.mode === props.context.themeMode) ?? ALL.find((item) => item.name === name)
    if (!base) return
    setDraft({ name: base.name + "-custom", mode: props.context.themeMode, c: { ...base.c } })
    setDraftLive(false)
    setView("editor")
    setRow(0)
  }

  async function applyDraft() {
    const value = draft()
    if (!value) return
    await writeThemeFile(themesDir(), DRAFT, { ...value, name: DRAFT })
    try {
      process.kill(process.pid, "SIGUSR2")
    } catch {
      // no TUI handler (e.g. the server process) — the next launch picks it up
    }
    if (!draftLive()) {
      setDraftLive(true)
      await writeName(DRAFT)
    }
  }

  async function editField(index: number) {
    const value = draft()
    if (!value) return
    const field = THEME_FIELDS[index]
    if (!field) return
    const answer = await props.context.ui.dialog.prompt({
      title: `${field.label} (${field.token})`,
      placeholder: "#rrggbb",
      value: value.c[field.key] ?? "",
    })
    if (!answer) return
    if (!isHex(answer)) {
      props.context.ui.toast.show({ variant: "warning", message: "expected #rrggbb" })
      return
    }
    setDraft({ ...value, c: { ...value.c, [field.key]: answer.trim() } })
    await applyDraft()
  }

  async function save() {
    const value = draft()
    if (!value) return
    const name = (
      await props.context.ui.dialog.prompt({ title: "Save theme as", placeholder: "my-theme", value: value.name })
    )?.trim()
    if (!name) return
    await writeThemeFile(themesDir(), name, { ...value, name })
    await unlink(path.join(themesDir(), DRAFT + ".json")).catch(() => {})
    try {
      process.kill(process.pid, "SIGUSR2")
    } catch {
      // see applyDraft
    }
    setCommitted(name)
    setDraftLive(false)
    await writeName(name)
    props.context.ui.toast.show({ variant: "success", message: `saved theme ${name}`, duration: 1400 })
    setView("grid")
  }

  async function back() {
    if (draftLive()) {
      await unlink(path.join(themesDir(), DRAFT + ".json")).catch(() => {})
      const restore = committed()
      if (restore) await writeName(restore)
      setDraftLive(false)
    }
    setView("grid")
  }

  onCleanup(() => {
    clearTimeout(timer)
    if (draftLive()) {
      void unlink(path.join(themesDir(), DRAFT + ".json")).catch(() => {})
      const restore = committed()
      if (restore) void writeName(restore)
    } else if (view() !== "editor") {
      const restore = committed()
      if (restore) void writeName(restore)
    }
  })

  const shown = createMemo(() => ALL.filter((item) => item.mode === props.context.themeMode).sort((a, b) => a.name.localeCompare(b.name)))
  const columns = () => Math.max(1, Math.min(4, Math.floor((props.panel.width - 2) / 20)))
  const cell = () => Math.max(16, Math.floor((props.panel.width - 2) / columns()) - 1)
  const rows = createMemo(() => {
    const list = shown()
    const size = columns()
    const out: Palette[][] = []
    for (let at = 0; at < list.length; at += size) out.push(list.slice(at, at + size))
    return out
  })

  return (
    <box flexDirection="column" flexGrow={1} paddingLeft={1} paddingRight={1} gap={0}>
      <Show when={view() === "grid"} fallback={<Editor context={props.context} draft={draft} row={row} setRow={setRow} onEdit={editField} onSave={save} onBack={back} />}>
        <box flexDirection="row" gap={1}>
          <text fg={props.context.theme.text.base}>themes</text>
          <text fg={props.context.theme.text.muted}>{shown().length + " · " + props.context.themeMode}</text>
          <box onMouseDown={() => void favoriteStep2(-1)}>
            <text fg={props.context.theme.text.action.primary.base}>{"‹"}</text>
          </box>
          <box onMouseDown={() => void favoriteStep2(1)}>
            <text fg={props.context.theme.text.action.primary.base}>{"›"}</text>
          </box>
          <text fg={props.context.theme.text.muted}>
            {props.prefs.favorites.length ? "★ " + props.prefs.favorites.join(" ") : "★ none — click a star"}
          </text>
        </box>
        <box flexDirection="row" gap={2}>
          <box onMouseDown={() => void pinSessionHere()}>
            <text fg={props.context.theme.text.muted}>{"[pin session]"}</text>
          </box>
          <box onMouseDown={() => void pinWorkspaceHere()}>
            <text fg={props.context.theme.text.muted}>{"[pin workspace]"}</text>
          </box>
          <box onMouseDown={() => void clearPins()}>
            <text fg={props.context.theme.text.muted}>{"[clear]"}</text>
          </box>
        </box>
        <For each={rows()}>
          {(line) => (
            <box flexDirection="row" gap={1}>
              <For each={line}>
                {(item) => (
                  <box
                    flexDirection="column"
                    width={cell()}
                    backgroundColor={item.c.bg}
                    border
                    borderColor={committed() === item.name ? item.c.link : hover() === item.name ? item.c.text : item.c.border}
                    paddingLeft={1}
                    paddingRight={1}
                    onMouseMove={() => preview(item.name)}
                    onMouseDown={() => keep(item.name)}
                  >
                    <box flexDirection="row">
                      <text fg={item.c.text}>{(hover() === item.name || committed() === item.name ? "› " : "  ") + item.name}</text>
                      <box onMouseDown={(event) => void star(item.name, event)}>
                        <text fg={props.prefs.favorites.includes(item.name) ? item.c.link : item.c.muted}>
                          {props.prefs.favorites.includes(item.name) ? " ★" : " ☆"}
                        </text>
                      </box>
                    </box>
                    <box flexDirection="row">
                      <For each={SWATCHES}>{(key) => <text fg={item.c[key]}>{"██"}</text>}</For>
                    </box>
                  </box>
                )}
              </For>
            </box>
          )}
        </For>
      </Show>
    </box>
  )
}

function Editor(props: {
  context: Context
  draft: () => Palette | undefined
  row: () => number
  setRow: (value: number) => void
  onEdit: (index: number) => void
  onSave: () => void
  onBack: () => void
}) {
  const value = () => props.draft()
  return (
    <box flexDirection="column" flexGrow={1} gap={0}>
      <box flexDirection="row" gap={1}>
        <text fg={props.context.theme.text.base}>{"edit " + (value()?.name ?? "")}</text>
        <text fg={props.context.theme.text.muted}>{"click a value · save writes ~/.config/opencode/themes/"}</text>
      </box>
      <For each={THEME_FIELDS}>
        {(field, index) => (
          <box
            flexDirection="row"
            gap={1}
            backgroundColor={props.row() === index() ? props.context.theme.background.raised.base : undefined}
            onMouseMove={() => props.setRow(index())}
            onMouseDown={() => props.onEdit(index())}
          >
            <text fg={props.context.theme.text.muted}>{field.label.padEnd(16, " ")}</text>
            <text fg={value()?.c[field.key] ?? "#ffffff"}>{"██"}</text>
            <text fg={props.context.theme.text.base}>{value()?.c[field.key] ?? ""}</text>
          </box>
        )}
      </For>
      <box flexDirection="row" gap={2}>
        <box onMouseDown={props.onSave}>
          <text fg={props.context.theme.text.action.primary.base}>{"[ save as new theme ]"}</text>
        </box>
        <box onMouseDown={props.onBack}>
          <text fg={props.context.theme.text.muted}>{"[ back ]"}</text>
        </box>
      </box>
    </box>
  )
}
