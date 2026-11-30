// ⌘⌥P or /search-messages <words>: results appear as you type. The picker
// finds a session by what was said in it and opens it at the matching message.
// (⌘P stays the palette.)
import { For, Show, createEffect, createSignal, onCleanup } from "solid-js"
import { Command, Plugin } from "@opencode/plugin/gui"
import { Search, type Hit } from "./rpc.ts"

/** The desktop app's own server: the one that runs this plugin and holds the database. */
const SERVER = "sidecar"

/** How long typing pauses before the query is sent. */
const DEBOUNCE_MS = 140

export default Plugin.define({
  i18n: {
    en: {
      "command.title": "Search messages in past sessions",
      "command.description": "Find a session by what was said in it",
      "dialog.title": "Search messages",
      "dialog.query": "Words you remember",
      "dialog.hint": "↑ ↓ to move · Enter to open · Esc to close",
      "dialog.searching": "Searching…",
      "dialog.empty": "Nothing for this",
      "alert.failed": "Couldn't search",
    },
  },
  setup(ctx) {
    /** The timeline anchors each message as `message-<id>`; that is how the app's own jump scrolls. */
    const timelineScroller = (): HTMLElement | null => {
      // Cached timelines stay mounted while another tab is shown: only the one
      // with a box on screen is the session that was just opened.
      for (const title of document.querySelectorAll<HTMLElement>("[data-session-title]")) {
        if (!title.getClientRects().length) continue
        let node: HTMLElement | null = title
        while (node) {
          const overflow = getComputedStyle(node).overflowY
          if ((overflow === "auto" || overflow === "scroll") && node.scrollHeight > node.clientHeight + 8) return node
          node = node.parentElement
        }
      }
      return null
    }

    /**
     * Opens on the message a hit came from rather than the end of the session.
     * Messages only exist in the DOM once the timeline mounts their page, so
     * when the anchor is missing this walks back through history (the timeline
     * loads the page before when it reaches the top) until it appears.
     */
    const reveal = async (sessionID: string, messageID?: string): Promise<void> => {
      if (!messageID) return
      const anchor = `message-${messageID}`
      // Let the picked tab route before reading its timeline.
      for (let tries = 0; tries < 40; tries++) {
        if (ctx.sessions.current()?.id === sessionID) break
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      const before = timelineScroller()?.scrollTop ?? 0
      const started = Date.now()
      let height = -1
      let quiet = 0
      while (Date.now() - started < 9000) {
        const element = document.getElementById(anchor)
        if (element?.getClientRects().length) {
          element.scrollIntoView({ block: "center", behavior: "smooth" })
          const outline = element.style.outline
          const offset = element.style.outlineOffset
          element.style.outline = "2px solid rgba(80, 160, 255, 0.9)"
          element.style.outlineOffset = "4px"
          setTimeout(() => {
            element.style.outline = outline
            element.style.outlineOffset = offset
          }, 1800)
          return
        }
        const scroller = timelineScroller()
        if (!scroller) {
          await new Promise((resolve) => setTimeout(resolve, 150))
          continue
        }
        if (scroller.scrollTop > 2) {
          scroller.scrollTop = 0
          height = scroller.scrollHeight
          quiet = 0
        } else if (scroller.scrollHeight === height) {
          if (++quiet > 10) break
        } else {
          height = scroller.scrollHeight
          quiet = 0
        }
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
      // Not mounted, even after loading back: leave the session where it was.
      const scroller = timelineScroller()
      if (scroller) scroller.scrollTop = before
    }

    /** The picker: a query field with the results under it, filled as it is typed. */
    const SearchDialog = (props: { initial: string; close: () => void }) => {
      const [query, setQuery] = createSignal(props.initial)
      const [hits, setHits] = createSignal<Hit[]>([])
      const [active, setActive] = createSignal(0)
      const [status, setStatus] = createSignal<"idle" | "loading" | "done" | "error">("idle")
      const [failure, setFailure] = createSignal("")

      let timer: ReturnType<typeof setTimeout> | undefined
      let attempt = 0

      createEffect(() => {
        const words = query().trim()
        if (timer) clearTimeout(timer)
        if (!words) {
          setHits([])
          setActive(0)
          setStatus("idle")
          return
        }
        // Keep the old rows on screen while the next query is in flight: the
        // list only changes when a newer answer wins.
        setStatus("loading")
        const mine = ++attempt
        timer = setTimeout(async () => {
          try {
            const answer = (await ctx.client.rpc(Search).search({ query: words })) as { results: Hit[] }
            if (mine !== attempt) return
            setHits(answer.results)
            setActive(0)
            setStatus("done")
          } catch (error) {
            if (mine !== attempt) return
            setFailure(error instanceof Error ? error.message : String(error))
            setStatus("error")
            setHits([])
          }
        }, DEBOUNCE_MS)
      })

      onCleanup(() => {
        if (timer) clearTimeout(timer)
      })

      const open = (hit?: Hit) => {
        const picked = hit ?? hits()[active()]
        if (!picked) return
        ctx.tabs.open({ server: SERVER, id: picked.sessionID }, { focus: true })
        props.close()
        void reveal(picked.sessionID, picked.messageID)
      }

      // The dialog keeps Escape; arrows and Enter are ours. The handler sits on
      // the wrapper so it hears the focused input's keys as they bubble.
      const keys = (event: KeyboardEvent) => {
        if (event.key === "ArrowDown") {
          event.preventDefault()
          setActive((index) => Math.min(index + 1, Math.max(hits().length - 1, 0)))
        } else if (event.key === "ArrowUp") {
          event.preventDefault()
          setActive((index) => Math.max(index - 1, 0))
        } else if (event.key === "Enter") {
          event.preventDefault()
          open()
        }
      }

      return (
        <ctx.ui.Dialog
          title={ctx.t("dialog.title")}
          size="large"
          footer={
            <span style={{ "font-size": "11px", opacity: 0.55 }}>{ctx.t("dialog.hint")}</span>
          }
        >
          <div onKeyDown={keys} style={{ display: "flex", "flex-direction": "column", gap: "8px", "min-width": "0" }}>
            <ctx.ui.TextInput
              label={ctx.t("dialog.query")}
              value={query()}
              onInput={setQuery}
              placeholder="bridge proposal"
              autofocus
            />
            <div
              style={{
                display: "flex",
                "flex-direction": "column",
                gap: "2px",
                "max-height": "46vh",
                "overflow-y": "auto",
                "min-height": "3rem",
              }}
            >
              <Show when={status() === "error"}>
                <div style={{ color: "var(--color-danger, #c33)", "font-size": "12px" }}>{failure()}</div>
              </Show>
              <Show when={status() === "loading" && hits().length === 0}>
                <div style={{ opacity: 0.55, "font-size": "12px", padding: "6px 8px" }}>{ctx.t("dialog.searching")}</div>
              </Show>
              <Show when={status() === "done" && hits().length === 0}>
                <div style={{ opacity: 0.55, "font-size": "12px", padding: "6px 8px" }}>{ctx.t("dialog.empty")}</div>
              </Show>
              <For each={hits()}>
                {(hit, index) => (
                  <div
                    onMouseEnter={() => setActive(index())}
                    onClick={() => open(hit)}
                    style={{
                      display: "flex",
                      "flex-direction": "column",
                      gap: "2px",
                      padding: "6px 8px",
                      "border-radius": "4px",
                      "min-width": "0",
                      "background":
                        index() === active() ? "var(--color-background-strong, rgba(128,128,128,0.16))" : "transparent",
                    }}
                  >
                    <div style={{ display: "flex", gap: "8px", "align-items": "baseline", "min-width": "0" }}>
                      <span
                        style={{
                          "font-size": "13px",
                          "font-weight": "600",
                          overflow: "hidden",
                          "text-overflow": "ellipsis",
                          "white-space": "nowrap",
                        }}
                      >
                        {hit.title}
                      </span>
                      <span style={{ "font-size": "11px", opacity: 0.55, "flex": "0 0 auto" }}>{hit.when}</span>
                    </div>
                    <Show when={hit.snippet}>
                      <div
                        style={{
                          "font-size": "12px",
                          opacity: 0.7,
                          overflow: "hidden",
                          "text-overflow": "ellipsis",
                          "white-space": "nowrap",
                        }}
                      >
                        {hit.snippet}
                      </div>
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </div>
        </ctx.ui.Dialog>
      )
    }

    ctx.add(Command, (): Command => ({
      id: "search.messages",
      title: ctx.t("command.title"),
      description: ctx.t("command.description"),
      keywords: "find grep transcript history recall",
      section: "session",
      bind: "mod+alt+p",
      slash: { name: "search-messages", arguments: true },
      featured: true,
      run: (input?: string) => {
        const typed = typeof input === "string" ? input.trim() : ""
        ctx.dialogs.open((dialog) => <SearchDialog initial={typed} close={() => dialog.close()} />)
      },
    }))
  },
})
