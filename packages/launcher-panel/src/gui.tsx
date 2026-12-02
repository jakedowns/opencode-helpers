/**
 * Launcher: the session's side panels as a responsive grid. It reads the host's
 * own `session.panel` menu, so every plugin (and the built-in panels) opens from
 * one place: the host's own panels first, then the tiles our packages publish.
 *
 * Three columns at a normal side width, two as the pane narrows, one on a phone.
 * The host's own launcher lists the same items; this page is for people who want
 * a larger, labelled target.
 */

import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import {
  Command,
  MenuItem,
  Panel,
  Plugin,
  Registry,
  type IconName,
  type PanelTab,
} from "@opencode/plugin/gui";

const TAB = "launcher";
const ICON = "dot-grid" as const;
const ORDER = 100;

/**
 * The handoff between this page and the other helper panels. Each package adds
 * a tile here and, while `LauncherOwner` says this page owns the New tab view,
 * withdraws its own `session.panel` row. The ids are fixed, so neither side
 * imports the other (and a package installed without the launcher still shows
 * its New tab row).
 */
type LauncherTile = {
  /** Unique across packages, e.g. `"review"`. */
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly icon: IconName;
  readonly order: number;
  /** The tile's tab is already open; draws the dot. */
  readonly opened: boolean;
  run(): void;
};
type LauncherOwner = {
  /** This page lists the tiles itself, so packages withdraw their own rows. */
  readonly ownsNewTab: boolean;
};
const LauncherTiles = Registry.define<LauncherTile>("@jakedowns/opencode-launcher-panel.tiles");
const LauncherOwner = Registry.define<LauncherOwner>("@jakedowns/opencode-launcher-panel.owner");

/**
 * One row of the grid, whichever side it came from. `builtin` is the host's own
 * panels (Review, Browser, Terminal, Open file) plus any package that publishes
 * no tile; `false` is a tile from one of our packages. The two groups list
 * apart, built-ins first, until a user's drag order replaces this.
 */
type Entry = {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly icon?: IconName;
  readonly order: number;
  readonly opened: boolean;
  readonly builtin: boolean;
  run(): void;
};

/**
 * Optional runtime config, so pinning and auto-open can be tried without a
 * rebuild. Set it from the palette ("Launcher: pin the tab", "Launcher: open on
 * every session") or by hand, then reload:
 *
 *   localStorage["opencode-helpers:launcher"] = '{"pin":true,"autoOpen":true}'
 */
const CONFIG_KEY = "opencode-helpers:launcher";
type LauncherConfig = { readonly pin?: boolean; readonly autoOpen?: boolean };

function readConfig(): LauncherConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    const value: unknown = raw ? JSON.parse(raw) : undefined;
    if (!value || typeof value !== "object") return {};
    const config = value as LauncherConfig;
    return { pin: config.pin === true, autoOpen: config.autoOpen === true };
  } catch {
    return {};
  }
}

const muted = { color: "rgba(127,127,127,1)", opacity: "0.9" } as const;

export default Plugin.define({
  i18n: {
    en: {
      title: "Launcher",
      description: "Open a side panel",
    },
  },
  setup(ctx) {
    const [config, setConfig] = createSignal(readConfig());
    const pin = () => config().pin === true;
    const autoOpen = () => config().autoOpen === true;
    const saveConfig = (patch: LauncherConfig) => {
      const next = { ...config(), ...patch };
      setConfig(next);
      try {
        localStorage.setItem(CONFIG_KEY, JSON.stringify(next));
      } catch {
        // Private mode or a full quota: the toggle still applies to this window.
      }
    };
    const syncConfig = (event: StorageEvent) => {
      if (event.key === CONFIG_KEY) setConfig(readConfig());
    };
    window.addEventListener("storage", syncConfig);
    onCleanup(() => window.removeEventListener("storage", syncConfig));

    const tab: PanelTab = {
      id: TAB,
      get title() {
        return ctx.t("title");
      },
      closable: "compact",
      fallback: true,
      get pinned() {
        return pin();
      },
    };

    // Open once per session in this window. The guard keeps a manual close from
    // reopening it on every layout change.
    const autoOpened = new Set<string>();
    createEffect(() => {
      if (!autoOpen()) return;
      const current = ctx.sessions.current();
      if (!current || autoOpened.has(current.key)) return;
      autoOpened.add(current.key);
      if (ctx.layout.state(`${ctx.id}:${TAB}`, current) === "closed") {
        ctx.layout.open(`${ctx.id}:${TAB}`, current, { tab: "select", background: true });
      }
    });

    function Body() {
      // Our own tiles come from the Launcher registry: each package withdraws
      // its `session.panel` row while this page owns the New tab view. The
      // host's own rows (Review, Browser, Terminal, Open file) and any package
      // that publishes no tile still come from `side.menu`.
      const items = createMemo<Entry[]>(() => {
        const own = ctx.list(LauncherTiles);
        const titles = new Set(own.map((tile) => tile.title));
        const host = ctx.layout.side.menu().filter(
          (item) => item.title !== ctx.t("title") && !titles.has(item.title),
        );
        const entries: Entry[] = [
          ...host.map((item) => ({
            id: item.id,
            title: item.title,
            description: item.description,
            icon: item.icon,
            order: item.order ?? 0,
            opened: item.opened === true,
            builtin: true,
            run: () => item.run(),
          })),
          ...own.map((tile) => ({
            id: tile.id,
            title: tile.title,
            description: tile.description,
            icon: tile.icon,
            order: tile.order,
            opened: tile.opened,
            builtin: false,
            run: () => tile.run(),
          })),
        ];
        // Hard-coded grouping for now: built-ins first in the host's order, then
        // our tiles. This becomes a stored drag order later.
        return entries.sort((a, b) =>
          a.builtin === b.builtin ? a.order - b.order : a.builtin ? -1 : 1,
        );
      });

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
                      data-kind={item.builtin ? "builtin" : "custom"}
                      title={
                        (item.builtin ? "Built-in · " : "") +
                        (item.description ? item.title + " · " + item.description : item.title)
                      }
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
            /* The host's own panels (and packages that publish no tile) read as
               one group: a cool tint and a blue-grey border, so our own tiles
               stay plain. Both keep working in light and dark themes. */
            .launcher-tile[data-kind="builtin"] {
              border-color: rgba(86, 145, 255, 0.3);
              background: rgba(86, 145, 255, 0.06);
            }
            .launcher-tile[data-kind="builtin"]:hover,
            .launcher-tile[data-kind="builtin"]:focus-visible {
              border-color: rgba(86, 145, 255, 0.5);
              background: rgba(86, 145, 255, 0.12);
            }
            .launcher-tile[data-kind="builtin"] .launcher-icon {
              opacity: 0.72;
            }
            .launcher-tile[data-kind="builtin"] .launcher-desc {
              color: rgba(120, 160, 230, 0.95);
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

    // While this page is loaded, the other helper packages withdraw their own
    // `session.panel` rows and publish their tiles to `LauncherTiles` instead.
    ctx.add(LauncherOwner, { ownsNewTab: true });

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
      // A pinned tab is listed whether or not the strip stores it.
      list: (input) => (pin() || input.open.includes(TAB) ? [tab] : []),
      render: () => <Body />,
    });

    ctx.add(Command, () => ({
      id: "pin",
      get title() {
        return pin() ? "Launcher: unpin the tab" : "Launcher: pin the tab";
      },
      description: "Keep the Launcher tab in the side strip",
      group: "Launcher",
      run: () => saveConfig({ pin: !pin() }),
    }));

    ctx.add(Command, () => ({
      id: "auto-open",
      get title() {
        return autoOpen() ? "Launcher: stop opening per session" : "Launcher: open on every session";
      },
      description: "Open the Launcher when a session becomes current",
      group: "Launcher",
      run: () => {
        const next = !autoOpen();
        saveConfig({ autoOpen: next });
        if (next) autoOpened.clear();
      },
    }));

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
