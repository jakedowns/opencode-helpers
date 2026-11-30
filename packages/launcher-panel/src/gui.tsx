/**
 * Launcher: the session's side panels as a responsive grid. It reads the host's
 * own `session.panel` menu, so every plugin (and the built-in panels) opens from
 * one place, in the order the host lists them.
 *
 * Three columns at a normal side width, two as the pane narrows, one on a phone.
 * The host's own launcher lists the same items; this page is for people who want
 * a larger, labelled target.
 */

import { createMemo, For, Show } from "solid-js";
import { MenuItem, Panel, Plugin, type PanelTab, type SessionPanelMenuItem } from "@opencode/plugin/gui";

const TAB = "launcher";
const ICON = "dot-grid" as const;
const ORDER = 100;

const muted = { color: "rgba(127,127,127,1)", opacity: "0.9" } as const;

export default Plugin.define({
  i18n: {
    en: {
      title: "Launcher",
      description: "Open a side panel",
    },
  },
  setup(ctx) {
    const tab: PanelTab = {
      id: TAB,
      get title() {
        return ctx.t("title");
      },
      closable: "compact",
      fallback: true,
    };

    function Body() {
      // `side.menu` is already in `order`; leave the launcher itself out so it
      // does not offer to open the page it is on.
      const items = createMemo<readonly SessionPanelMenuItem[]>(() =>
        ctx.layout.side.menu().filter((item) => item.title !== ctx.t("title")),
      );

      return (
        <div style={{ display: "flex", "flex-direction": "column", height: "100%", "min-height": "0", "font-size": "13px", "line-height": "1.4" }}>
          <div style={{ display: "flex", "align-items": "baseline", gap: "8px", padding: "10px 12px", "border-bottom": "1px solid rgba(127,127,127,0.22)" }}>
            <b>{ctx.t("title")}</b>
            <span style={{ ...muted, "font-size": "11.5px" }}>
              {items().length} panel{items().length === 1 ? "" : "s"}
            </span>
          </div>

          <Show
            when={items().length > 0}
            fallback={<p style={{ margin: "18px 12px", ...muted, "font-size": "12.5px" }}>No panels to open yet.</p>}
          >
            <div class="launcher-wrap">
              <div class="launcher-grid">
                <For each={items()}>
                  {(item) => (
                    <button
                      type="button"
                      class="launcher-tile"
                      title={item.description ? item.title + " · " + item.description : item.title}
                      aria-label={item.title}
                      onClick={() => item.run()}
                    >
                      <span class="launcher-icon">
                        <ctx.ui.Icon name={item.icon ?? ICON} size="large" />
                      </span>
                      <span class="launcher-title">{item.title}</span>
                      <Show when={item.description}>
                        <span class="launcher-desc">{item.description}</span>
                      </Show>
                      <Show when={item.opened}>
                        <span class="launcher-open" title="Already open" />
                      </Show>
                    </button>
                  )}
                </For>
              </div>
            </div>
          </Show>

          <style>{`
            .launcher-wrap {
              flex: 1;
              min-height: 0;
              overflow-y: auto;
              padding: 10px;
              container-type: inline-size;
            }
            .launcher-grid {
              display: grid;
              grid-template-columns: repeat(3, minmax(0, 1fr));
              gap: 8px;
              align-content: start;
            }
            /* The panel's own width, not the window's. */
            @container (max-width: 270px) {
              .launcher-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
            }
            @container (max-width: 160px) {
              .launcher-grid { grid-template-columns: minmax(0, 1fr); }
            }
            .launcher-tile {
              position: relative;
              display: flex;
              flex-direction: column;
              align-items: center;
              justify-content: center;
              gap: 6px;
              min-height: 92px;
              width: 100%;
              padding: 12px 8px 10px;
              border: 1px solid rgba(127,127,127,0.25);
              border-radius: 10px;
              background: rgba(127,127,127,0.06);
              color: inherit;
              font: inherit;
              text-align: center;
              cursor: pointer;
            }
            .launcher-tile:hover,
            .launcher-tile:focus-visible {
              background: rgba(127,127,127,0.14);
              border-color: rgba(127,127,127,0.42);
              outline: none;
            }
            .launcher-icon {
              display: flex;
              opacity: 0.9;
            }
            .launcher-title {
              display: -webkit-box;
              -webkit-line-clamp: 2;
              -webkit-box-orient: vertical;
              overflow: hidden;
              font-size: 12.5px;
              font-weight: 600;
              line-height: 1.25;
              max-width: 100%;
            }
            .launcher-desc {
              display: -webkit-box;
              -webkit-line-clamp: 2;
              -webkit-box-orient: vertical;
              overflow: hidden;
              max-width: 100%;
              color: rgba(127,127,127,1);
              font-size: 10.5px;
              line-height: 1.25;
            }
            .launcher-open {
              position: absolute;
              top: 7px;
              right: 7px;
              width: 6px;
              height: 6px;
              border-radius: 999px;
              background: rgba(86, 145, 255, 1);
              box-shadow: 0 0 0 2px rgba(86, 145, 255, 0.16);
            }
          `}</style>
        </div>
      );
    }

    ctx.add(Panel, {
      id: TAB,
      region: "side",
      width: 340,
      mobile: {
        get title() {
          return ctx.t("title");
        },
        order: ORDER,
        kind: "menu",
        icon: ICON,
      },
      list: (input) => (input.open.includes(TAB) ? [tab] : []),
      render: () => <Body />,
    });

    ctx.add(MenuItem, {
      menu: "session.panel",
      id: "open",
      title: ctx.t("title"),
      description: ctx.t("description"),
      icon: ICON,
      order: ORDER,
      run: () => {
        const current = ctx.sessions.current();
        if (!current) return;
        ctx.layout.open(ctx.id + ":" + TAB, current, { tab: "select" });
      },
    });
  },
});
