/**
 * Themes: a side-panel grid of every built-in theme, with a launcher row in the
 * side panel's New tab view and a command for ⌘P and the composer slash menu.
 *
 * Loaded from disk, not npm: see "plugins" in ~/.config/opencode/opencode.jsonc.
 */
import { For, createSignal } from "solid-js"
import { Command, MenuItem, Panel, Plugin, Registry, Theme, type IconName, type PanelTab } from "@opencode/plugin/gui"
import { PALETTES, type Palette } from "./palettes.ts"
import { THEME_FIELDS } from "./theme-file.ts"

const TAB = "themes"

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
/** The desktop app's own persisted theme id (@opencode/ui theme context). */
const STORE_KEY = "opencode-theme-id"
/** The editor's saved themes, so they survive a reload and are re-registered on load. */
const SAVED_KEY = "theme-picker:custom"
/** Starred cards, by the same key the grid uses (theme name, or `${ctx.id}:<id>` for custom). */
const FAV_KEY = "theme-picker:favorites"
const SWATCHES = ["kw", "str", "fn", "num", "typ", "ok", "err", "diffAdd", "diffRem"]
const MODE_LABEL = { dark: "Dark", light: "Light" } as const
const HEX = /^#[0-9a-f]{6}$/i
const ID = /^[a-z0-9-]+$/

type Cleanup = () => void | Promise<void>

/** One theme the editor saved: the palette `c` map plus the base it was copied from. */
type SavedTheme = {
  id: string
  name: string
  base: string
  mode: "dark" | "light"
  colors: Record<string, string>
}

function readStored(): string | undefined {
  try {
    return localStorage.getItem(STORE_KEY) ?? undefined
  } catch {
    return undefined
  }
}

function isSaved(value: unknown): value is SavedTheme {
  if (!value || typeof value !== "object") return false
  const theme = value as Partial<SavedTheme>
  if (typeof theme.id !== "string" || !ID.test(theme.id)) return false
  if (typeof theme.name !== "string" || typeof theme.base !== "string") return false
  if (theme.mode !== "dark" && theme.mode !== "light") return false
  if (!theme.colors || typeof theme.colors !== "object") return false
  const colors = theme.colors as Record<string, unknown>
  return THEME_FIELDS.every(
    (field) => typeof colors[field.key] === "string" && HEX.test(colors[field.key] as string),
  )
}

function readSaved(): SavedTheme[] {
  try {
    const raw = localStorage.getItem(SAVED_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isSaved)
  } catch {
    return []
  }
}

/** Returns false when private mode or a quota stops the write; the caller toasts. */
function writeSaved(themes: SavedTheme[]): boolean {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify(themes))
    return true
  } catch {
    return false
  }
}

function readFavorites(): string[] {
  try {
    const raw = localStorage.getItem(FAV_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : []
  } catch {
    return []
  }
}

function writeFavorites(list: string[]): boolean {
  try {
    localStorage.setItem(FAV_KEY, JSON.stringify(list))
    return true
  } catch {
    return false
  }
}

/** A theme id must be lowercase letters, digits and hyphens. */
function slug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

/**
 * A registered desktop theme is generated from the palette's own colors, not a
 * flat V1 map: `palette` derives the scales, the overrides pin the fields the
 * editor exposes.
 */
function variant(source: Palette): Theme["light"] {
  const c = source.c
  const hex = (key: string) => (c[key] ?? c.text ?? "#ffffff") as `#${string}`

  return {
    palette: {
      neutral: hex("bg"),
      ink: hex("text"),
      primary: hex("link"),
      success: hex("ok"),
      warning: hex("warn"),
      error: hex("err"),
      info: hex("info"),
      accent: hex("heading"),
      interactive: hex("link"),
      diffAdd: hex("diffAdd"),
      diffDelete: hex("diffRem"),
    },
    overrides: {
      "background-base": hex("bg"),
      "surface-raised-base": hex("panel"),
      "surface-raised-strong": hex("panelHigh"),
      "border-base": hex("border"),
      "text-base": hex("text"),
      "text-weak": hex("muted"),
      "text-interactive-base": hex("link"),
      "markdown-link": hex("link"),
      "markdown-heading": hex("heading"),
      "syntax-keyword": hex("kw"),
      "syntax-string": hex("str"),
      "syntax-primitive": hex("fn"),
      "syntax-comment": hex("com"),
      "syntax-critical": hex("err"),
      "syntax-warning": hex("warn"),
      "syntax-success": hex("ok"),
      "surface-diff-add-base": hex("diffAdd"),
      "surface-diff-delete-base": hex("diffRem"),
    },
    v2Overrides: {
      "v2-background-bg-base": hex("bg"),
      "v2-background-bg-deep": hex("panel"),
      "v2-background-bg-layer-01": hex("panelHigh"),
      "v2-border-border-base": hex("border"),
      "v2-text-text-base": hex("text"),
      "v2-text-text-muted": hex("muted"),
      "v2-text-text-accent": hex("link"),
      "v2-text-text-accent-hover": hex("link"),
      "v2-state-fg-danger": hex("err"),
      "v2-state-fg-warning": hex("warn"),
      "v2-state-fg-success": hex("ok"),
    },
  }
}

export default Plugin.define({
  i18n: {
    en: {
      title: "Themes",
      description: "Every built-in theme, with its colors",
    },
  },
  setup(ctx) {
    const [current, setCurrent] = createSignal<string | undefined>(readStored())
    const [pending, setPending] = createSignal<boolean>(false)
    const [savedThemes, setSavedThemes] = createSignal<SavedTheme[]>(readSaved())
    const [favorites, setFavorites] = createSignal<string[]>(readFavorites())
    // Saving the same id again replaces the earlier registration.
    const registrations = new Map<string, Cleanup>()

    function choose(name: string) {
      try {
        localStorage.setItem(STORE_KEY, name)
      } catch {
        // private mode: the toast still tells the user what to set
      }
      setCurrent(name)
      setPending(true)
      ctx.toast.show({
        title: "Theme",
        description: name + " — reload the window to apply it",
        variant: "default",
      })
    }

    function toggleFavorite(key: string) {
      const next = favorites().includes(key)
        ? favorites().filter((item) => item !== key)
        : [...favorites(), key]
      setFavorites(next)
      if (!writeFavorites(next)) {
        ctx.toast.show({ title: "Theme", description: "could not save favorites in this window", variant: "error" })
      }
    }

    function openPanel() {
      const session = ctx.sessions.current()
      if (!session) {
        ctx.toast.show({ title: "Themes", description: "Open a session first", variant: "error" })
        return
      }
      ctx.layout.open(ctx.id + ":" + TAB, session, { tab: "select" })
    }

    /**
     * The single mapping from a saved theme to a registered desktop theme:
     * a fresh save and re-registration on load both go through it.
     */
    function register(theme: SavedTheme): Cleanup {
      const edited: Palette = { name: theme.id, mode: theme.mode, c: theme.colors }
      const other = PALETTES.find((item) => item.name === theme.base && item.mode !== theme.mode)

      return ctx.add(Theme, {
        $schema: "https://opencode.ai/desktop-theme.json",
        name: theme.name,
        id: theme.id,
        light: variant(theme.mode === "light" ? edited : (other ?? edited)),
        dark: variant(theme.mode === "dark" ? edited : (other ?? edited)),
      })
    }

    function Editor(props: { base: Palette; saved?: SavedTheme; onBack: () => void }) {
      const base = props.base
      const [name, setName] = createSignal(props.saved?.name ?? base.name + "-custom")
      const [draft, setDraft] = createSignal<Record<string, string>>(
        Object.fromEntries(THEME_FIELDS.map((field) => [field.key, base.c[field.key] ?? base.c.text])),
      )
      const valid = (value: string) => HEX.test(value)
      const invalid = () => THEME_FIELDS.filter((field) => !valid(draft()[field.key]))
      const update = (key: string, value: string) => setDraft({ ...draft(), [key]: value.trim() })

      async function save() {
        const id = props.saved?.id ?? slug(name())
        if (!id) {
          ctx.toast.show({ title: "Theme", description: "Give the theme a name with letters or digits", variant: "error" })
          return
        }
        const bad = invalid()
        if (bad.length > 0) {
          ctx.toast.show({
            title: "Theme",
            description: "Invalid hex for " + bad.map((field) => field.label).join(", "),
            variant: "error",
          })
          return
        }
        const theme: SavedTheme = {
          id,
          name: name().trim() || id,
          base: props.saved?.base ?? base.name,
          mode: base.mode,
          colors: { ...base.c, ...draft() },
        }
        try {
          const previous = registrations.get(id)
          if (previous) await previous()
          registrations.set(id, register(theme))
          const next = [...savedThemes().filter((item) => item.id !== id), theme]
          setSavedThemes(next)
          const stored = writeSaved(next)
          const key = ctx.id + ":" + id
          try {
            localStorage.setItem(STORE_KEY, key)
          } catch {
            // the registration still lands; the picker lists it
          }
          setCurrent(key)
          setPending(true)
          ctx.toast.show({
            title: "Theme",
            description: stored
              ? "registered " + key + " in Settings › Appearance — reload to apply"
              : "registered " + key + " for this session, but could not save it for the next launch",
            variant: stored ? "default" : "error",
          })
          props.onBack()
        } catch (error) {
          ctx.toast.show({
            title: "Theme",
            description: "could not register the theme: " + (error instanceof Error ? error.message : String(error)),
            variant: "error",
          })
        }
      }

      const button = (primary: boolean): Record<string, string> => ({
        padding: "7px 10px",
        "border-width": "1px",
        "border-style": "solid",
        "border-color": primary ? "rgba(127,127,127,0.7)" : "rgba(127,127,127,0.35)",
        "border-radius": "8px",
        background: primary ? "rgba(127,127,127,0.12)" : "transparent",
        color: "inherit",
        font: "inherit",
        "font-size": "11.5px",
        cursor: "pointer",
      })

      return (
        <div
          style={{
            display: "flex",
            "flex-direction": "column",
            gap: "10px",
            padding: "10px",
            height: "100%",
            "box-sizing": "border-box",
            overflow: "hidden",
          }}
        >
          <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
            <button type="button" onClick={props.onBack} style={button(false)}>
              ‹ Back
            </button>
            <span style={{ "font-weight": "600", "font-size": "12px" }}>
              {"Edit " + (props.saved?.name ?? base.name)}
              <span style={{ color: "rgba(127,127,127,1)", "font-weight": "400" }}>{" · " + base.mode}</span>
            </span>
          </div>
          <label style={{ display: "grid", "grid-template-columns": "56px minmax(0, 1fr)", gap: "8px", "align-items": "center" }}>
            <span style={{ color: "rgba(127,127,127,1)", "font-size": "11.5px" }}>name</span>
            <input
              type="text"
              value={name()}
              spellcheck={false}
              onInput={(event) => setName(event.currentTarget.value)}
              style={{
                padding: "5px 7px",
                "border-width": "1px",
                "border-style": "solid",
                "border-color": "rgba(127,127,127,0.35)",
                "border-radius": "6px",
                background: "transparent",
                color: "inherit",
                font: "inherit",
                "font-size": "11.5px",
                "box-sizing": "border-box",
              }}
            />
          </label>
          <div
            style={{
              display: "grid",
              gap: "6px",
              flex: "1",
              "min-height": "0",
              "overflow-y": "auto",
              "align-content": "start",
              "padding-right": "2px",
            }}
          >
            <For each={THEME_FIELDS}>
              {(field) => {
                const value = () => draft()[field.key] ?? ""
                const good = () => valid(value())
                return (
                  <div
                    style={{
                      display: "grid",
                      "grid-template-columns": "minmax(0, 1fr) 14px 22px 82px",
                      gap: "6px",
                      "align-items": "center",
                    }}
                  >
                    <span style={{ color: "rgba(127,127,127,1)", "font-size": "11.5px" }}>{field.label}</span>
                    <span
                      style={{
                        width: "14px",
                        height: "14px",
                        "border-radius": "4px",
                        border: "1px solid rgba(127,127,127,0.4)",
                        background: good() ? value() : "transparent",
                      }}
                    />
                    <input
                      type="color"
                      value={good() ? value() : "#000000"}
                      onInput={(event) => update(field.key, event.currentTarget.value)}
                      style={{
                        width: "22px",
                        height: "22px",
                        padding: "0",
                        border: "none",
                        background: "transparent",
                        cursor: "pointer",
                      }}
                    />
                    <input
                      type="text"
                      value={value()}
                      spellcheck={false}
                      onInput={(event) => update(field.key, event.currentTarget.value)}
                      style={{
                        padding: "4px 6px",
                        "border-width": "1px",
                        "border-style": "solid",
                        "border-color": good() ? "rgba(127,127,127,0.35)" : "#e5484d",
                        "border-radius": "6px",
                        background: "transparent",
                        color: good() ? "inherit" : "#e5484d",
                        font: "inherit",
                        "font-family": "ui-monospace, SFMono-Regular, Menlo, monospace",
                        "font-size": "11px",
                        "box-sizing": "border-box",
                      }}
                    />
                  </div>
                )
              }}
            </For>
          </div>
          <div style={{ display: "flex", gap: "8px", "align-items": "center" }}>
            <button type="button" onClick={() => void save()} style={button(true)}>
              Save theme
            </button>
            <button type="button" onClick={props.onBack} style={button(false)}>
              Back
            </button>
            <span style={{ color: "rgba(127,127,127,1)", "font-size": "10.5px", "margin-left": "auto" }}>
              Settings › Appearance
            </span>
          </div>
        </div>
      )
    }

    function Body() {
      const [hover, setHover] = createSignal<string | undefined>()
      const [editing, setEditing] = createSignal<{ palette: Palette; saved?: SavedTheme } | undefined>()
      // A view filter, not an appearance switch: it starts at the app's mode and
      // then follows the toggle until the panel closes.
      const [viewMode, setViewMode] = createSignal<"dark" | "light">(ctx.appearance.mode())
      // Favorites float to the top of their section; the alphabetical order
      // inside each group is kept, so the grid only moves when you star.
      const starred = (key: string) => favorites().includes(key)
      const favoriteFirst = <T,>(items: readonly T[], key: (item: T) => string): T[] => [
        ...items.filter((item) => starred(key(item))),
        ...items.filter((item) => !starred(key(item))),
      ]
      const list = () =>
        favoriteFirst(
          PALETTES.filter((item) => item.mode === viewMode()).sort((a, b) => a.name.localeCompare(b.name)),
          (item) => item.name,
        )
      const custom = () =>
        favoriteFirst(
          savedThemes().filter((item) => item.mode === viewMode()),
          (item) => ctx.id + ":" + item.id,
        )
      const card = (item: Palette): Record<string, string> => ({
        display: "flex",
        "flex-direction": "column",
        gap: "6px",
        padding: "8px",
        "border-radius": "8px",
        "border-width": "1px",
        "border-style": "solid",
        "border-color": item.c.border,
        background: item.c.bg,
        color: item.c.text,
        font: "inherit",
        "font-size": "12px",
        "text-align": "left",
        cursor: "pointer",
        overflow: "hidden",
      })
      const grid = () => ({ display: "grid", "grid-template-columns": "repeat(2, minmax(0, 1fr))", gap: "8px" })
      const label = () => ({
        color: "rgba(127,127,127,1)",
        "font-size": "11px",
        "text-transform": "uppercase",
        "letter-spacing": "0.04em",
      })
      const pill = (active: boolean): Record<string, string> => ({
        padding: "6px 10px",
        "border-width": "1px",
        "border-style": "solid",
        "border-color": active ? "rgba(127,127,127,0.6)" : "rgba(127,127,127,0.35)",
        "border-radius": "8px",
        background: active ? "rgba(127,127,127,0.18)" : "transparent",
        color: "inherit",
        font: "inherit",
        "font-size": "11.5px",
        cursor: "pointer",
      })

      function Card(props: { item: Palette; keyName: string; saved?: SavedTheme }) {
        const selected = () => current() === props.keyName
        const title = () => props.saved?.name ?? props.item.name
        return (
          <div style={{ position: "relative", display: "grid" }}>
            <button
              type="button"
              onMouseEnter={() => setHover(props.keyName)}
              onMouseLeave={() => setHover(undefined)}
              onClick={() => choose(props.keyName)}
              style={{
                ...card(props.item),
                "border-color": selected()
                  ? props.item.c.link
                  : hover() === props.keyName
                    ? props.item.c.text
                    : props.item.c.border,
              }}
            >
              <span style={{ display: "flex", "align-items": "baseline", gap: "6px", "padding-right": "36px" }}>
                <span style={{ "font-weight": "600", overflow: "hidden", "text-overflow": "ellipsis" }}>{title()}</span>
                <span style={{ "margin-left": "auto", color: props.item.c.muted, "font-size": "10px", opacity: "0.8" }}>
                  {selected() ? "current" : props.saved ? "custom" : ""}
                </span>
              </span>
              <span style={{ display: "flex", height: "6px", "border-radius": "999px", overflow: "hidden" }}>
                <For each={SWATCHES}>{(key) => <i style={{ background: props.item.c[key], flex: "1" }} />}</For>
              </span>
            </button>
            <button
              type="button"
              title={"Edit " + title()}
              aria-label={"Edit " + title()}
              onClick={(event) => {
                event.stopPropagation()
                setEditing({ palette: props.item, saved: props.saved })
              }}
              style={{
                position: "absolute",
                top: "4px",
                right: "24px",
                width: "18px",
                height: "18px",
                display: "grid",
                "place-items": "center",
                padding: "0",
                "border-radius": "5px",
                "border-width": "0",
                background: "transparent",
                color: props.item.c.muted,
                font: "inherit",
                "font-size": "11px",
                "line-height": "1",
                cursor: "pointer",
                opacity: "0.75",
              }}
            >
              ✎
            </button>
            <button
              type="button"
              title={starred(props.keyName) ? "Remove " + title() + " from favorites" : "Star " + title()}
              aria-label={starred(props.keyName) ? "Remove " + title() + " from favorites" : "Star " + title()}
              onClick={(event) => {
                event.stopPropagation()
                toggleFavorite(props.keyName)
              }}
              style={{
                position: "absolute",
                top: "4px",
                right: "4px",
                width: "18px",
                height: "18px",
                display: "grid",
                "place-items": "center",
                padding: "0",
                "border-radius": "5px",
                "border-width": "0",
                background: "transparent",
                color: starred(props.keyName) ? props.item.c.link : props.item.c.muted,
                font: "inherit",
                "font-size": "12px",
                "line-height": "1",
                cursor: "pointer",
                opacity: starred(props.keyName) ? "1" : "0.6",
              }}
            >
              {starred(props.keyName) ? "★" : "☆"}
            </button>
          </div>
        )
      }

      return (
        <div style={{ position: "relative", height: "100%" }}>
          {editing() ? (
            <Editor base={editing()!.palette} saved={editing()!.saved} onBack={() => setEditing(undefined)} />
          ) : (
            <div
              style={{
                display: "grid",
                gap: "8px",
                padding: "10px",
                "overflow-y": "auto",
                height: "100%",
                "align-content": "start",
                "box-sizing": "border-box",
              }}
            >
              <div style={{ display: "flex", "align-items": "center", gap: "6px" }}>
                <button type="button" onClick={() => setViewMode("dark")} style={pill(viewMode() === "dark")}>
                  {MODE_LABEL.dark}
                </button>
                <button type="button" onClick={() => setViewMode("light")} style={pill(viewMode() === "light")}>
                  {MODE_LABEL.light}
                </button>
                <span style={{ color: "rgba(127,127,127,1)", "font-size": "10.5px", "margin-left": "auto" }}>
                  {"showing " + viewMode() + " variants"}
                </span>
              </div>
              <div style={{ color: "rgba(127,127,127,1)", "font-size": "11.5px" }}>
                {"Every theme, " +
                  viewMode() +
                  ". ☆ floats a theme to the top; clicking remembers it and the window picks it up on reload."}
              </div>
              {pending() && (
                <div
                  style={{
                    display: "flex",
                    "align-items": "center",
                    gap: "8px",
                    padding: "6px 8px",
                    "border-width": "1px",
                    "border-style": "solid",
                    "border-color": "rgba(127,127,127,0.35)",
                    "border-radius": "8px",
                    background: "transparent",
                    color: "inherit",
                    "font-size": "11.5px",
                  }}
                >
                  <span style={{ color: "rgba(127,127,127,1)" }}>saved — reload to apply</span>
                  <button
                    type="button"
                    onClick={() => window.location.reload()}
                    style={{
                      "margin-left": "auto",
                      padding: "6px 8px",
                      "border-width": "1px",
                      "border-style": "solid",
                      "border-color": "rgba(127,127,127,0.35)",
                      "border-radius": "8px",
                      background: "transparent",
                      color: "inherit",
                      font: "inherit",
                      "font-size": "11.5px",
                      cursor: "pointer",
                    }}
                  >
                    Reload
                  </button>
                </div>
              )}
              {custom().length > 0 && (
                <>
                  <div style={label()}>Custom</div>
                  <div style={grid()}>
                    <For each={custom()}>
                      {(item) => (
                        <Card
                          item={{ name: item.id, mode: item.mode, c: item.colors }}
                          keyName={ctx.id + ":" + item.id}
                          saved={item}
                        />
                      )}
                    </For>
                  </div>
                  <div style={label()}>Built-in</div>
                </>
              )}
              <div style={grid()}>
                <For each={list()}>{(item) => <Card item={item} keyName={item.name} />}</For>
              </div>
            </div>
          )}
        </div>
      )
    }

    const tab: PanelTab = {
      id: TAB,
      get title() {
        return "Themes"
      },
      closable: "compact",
      fallback: true,
    }

    // The app remembers `${ctx.id}:${id}`; register persisted themes before the
    // panel so a chosen id resolves on the first paint after a reload.
    for (const theme of savedThemes()) {
      try {
        registrations.set(theme.id, register(theme))
      } catch (error) {
        console.error("theme-picker: could not restore " + theme.id, error)
      }
    }

    ctx.add(Panel, {
      id: TAB,
      region: "side",
      width: 360,
      mobile: {
        get title() {
          return "Themes"
        },
        order: 26,
        kind: "menu",
        icon: "appearance",
      },
      list: (input) => (input.open.includes(TAB) ? [tab] : []),
      render: () => <Body />,
    })

    ctx.add(Command, {
      id: "open",
      title: "Themes: open the grid",
      description: "Every built-in theme with its colors, in the side panel",
      keywords: "theme color palette appearance colors",
      group: "Themes",
      section: "general",
      bind: "alt+shift+t",
      slash: { name: "themes" },
      suggested: true,
      run: openPanel,
    })

    const panelOpened = () => {
      const session = ctx.sessions.current()
      return !!session && ctx.layout.state(`${ctx.id}:${TAB}`, session) !== "closed"
    }

    ctx.add(LauncherTiles, (): LauncherTile => ({
      id: TAB,
      title: "Themes",
      description: "Browse the built-in themes",
      icon: "appearance",
      order: 26,
      opened: panelOpened(),
      run: openPanel,
    }))

    ctx.add(MenuItem, (): MenuItem | undefined => {
      if (ctx.list(LauncherOwner).some((owner) => owner.ownsNewTab)) return undefined
      return {
        menu: "session.panel",
        id: "open",
        title: "Themes",
        description: "Browse the built-in themes",
        icon: "appearance",
        order: 26,
        run: openPanel,
      }
    })
  },
})
