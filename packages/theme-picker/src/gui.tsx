/**
 * Themes: a side-panel grid of every built-in theme, with a launcher row in the
 * side panel's New tab view and a command for ⌘P and the composer slash menu.
 *
 * Loaded from disk, not npm: see "plugins" in ~/.config/opencode/opencode.jsonc.
 */
import { For, createSignal } from "solid-js"
import { Command, MenuItem, Panel, Plugin, Theme, type PanelTab } from "@opencode/plugin/gui"
import { PALETTES, type Palette } from "./palettes.ts"
import { THEME_FIELDS } from "./theme-file.ts"

const TAB = "themes"
/** The desktop app's own persisted theme id (@opencode/ui theme context). */
const STORE_KEY = "opencode-theme-id"
const SWATCHES = ["kw", "str", "fn", "num", "typ", "ok", "err", "diffAdd", "diffRem"]
const HEX = /^#[0-9a-f]{6}$/i

type Cleanup = () => void | Promise<void>

function readStored(): string | undefined {
  try {
    return localStorage.getItem(STORE_KEY) ?? undefined
  } catch {
    return undefined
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
    // Saving the same id again replaces the earlier registration.
    const registrations = new Map<string, Cleanup>()
    const mode = () => ctx.appearance.mode()
    const list = () =>
      PALETTES.filter((item) => item.mode === mode()).sort((a, b) => a.name.localeCompare(b.name))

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

    function openPanel() {
      const session = ctx.sessions.current()
      if (!session) {
        ctx.toast.show({ title: "Themes", description: "Open a session first", variant: "error" })
        return
      }
      ctx.layout.open(ctx.id + ":" + TAB, session, { tab: "select" })
    }

    function Editor(props: { base: Palette; onBack: () => void }) {
      const base = props.base
      const [name, setName] = createSignal(base.name + "-custom")
      const [draft, setDraft] = createSignal<Record<string, string>>(
        Object.fromEntries(THEME_FIELDS.map((field) => [field.key, base.c[field.key] ?? base.c.text])),
      )
      const valid = (value: string) => HEX.test(value)
      const invalid = () => THEME_FIELDS.filter((field) => !valid(draft()[field.key]))
      const update = (key: string, value: string) => setDraft({ ...draft(), [key]: value.trim() })

      async function save() {
        const id = slug(name())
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
        const edited: Palette = { name: id, mode: base.mode, c: { ...base.c, ...draft() } }
        const other = PALETTES.find((item) => item.name === base.name && item.mode !== base.mode)
        try {
          const previous = registrations.get(id)
          if (previous) await previous()
          registrations.set(
            id,
            ctx.add(Theme, {
              $schema: "https://opencode.ai/desktop-theme.json",
              name: name().trim() || id,
              id,
              light: variant(base.mode === "light" ? edited : (other ?? edited)),
              dark: variant(base.mode === "dark" ? edited : (other ?? edited)),
            }),
          )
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
            description: "registered " + key + " in Settings › Appearance — reload to apply",
            variant: "default",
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
              {"Edit " + base.name}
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
      const [editing, setEditing] = createSignal<Palette | undefined>()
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
      return (
        <div style={{ position: "relative", height: "100%" }}>
          {editing() ? (
            <Editor base={editing()!} onBack={() => setEditing(undefined)} />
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
              <div style={{ color: "rgba(127,127,127,1)", "font-size": "11.5px" }}>
                {"Every built-in theme, " + mode() + ". Clicking remembers it; the running window picks it up on reload."}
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
              <div style={{ display: "grid", "grid-template-columns": "repeat(2, minmax(0, 1fr))", gap: "8px" }}>
                <For each={list()}>
                  {(item) => (
                    <div style={{ position: "relative", display: "grid" }}>
                      <button
                        type="button"
                        onMouseEnter={() => setHover(item.name)}
                        onMouseLeave={() => setHover(undefined)}
                        onClick={() => choose(item.name)}
                        style={{
                          ...card(item),
                          "border-color":
                            current() === item.name ? item.c.link : hover() === item.name ? item.c.text : item.c.border,
                        }}
                      >
                        <span style={{ display: "flex", "align-items": "baseline", gap: "6px", "padding-right": "16px" }}>
                          <span style={{ "font-weight": "600", overflow: "hidden", "text-overflow": "ellipsis" }}>
                            {item.name}
                          </span>
                          <span style={{ "margin-left": "auto", color: item.c.muted, "font-size": "10px", opacity: "0.8" }}>
                            {current() === item.name ? "current" : ""}
                          </span>
                        </span>
                        <span style={{ display: "flex", height: "6px", "border-radius": "999px", overflow: "hidden" }}>
                          <For each={SWATCHES}>{(key) => <i style={{ background: item.c[key], flex: "1" }} />}</For>
                        </span>
                      </button>
                      <button
                        type="button"
                        title={"Edit " + item.name}
                        aria-label={"Edit " + item.name}
                        onClick={(event) => {
                          event.stopPropagation()
                          setEditing(item)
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
                          color: item.c.muted,
                          font: "inherit",
                          "font-size": "11px",
                          "line-height": "1",
                          cursor: "pointer",
                          opacity: "0.75",
                        }}
                      >
                        ✎
                      </button>
                    </div>
                  )}
                </For>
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

    ctx.add(MenuItem, {
      menu: "session.panel",
      id: "open",
      title: "Themes",
      description: "Browse the built-in themes",
      icon: "appearance",
      order: 26,
      run: openPanel,
    })
  },
})
