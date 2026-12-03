/**
 * Launcher: the session's side panels as a responsive grid. It reads the host's
 * own `session.panel` menu, so every plugin (and the built-in panels) opens from
 * one place: the host's own panels first, then the tiles our packages publish.
 * The Customize button reorders and hides tiles, and that user layout wins over
 * the order each package asks for.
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
 *
 * `key` is what a saved layout refers to. A tile's id is unique across
 * packages, so `tile:<id>` is stable. A host row's id is only unique within one
 * plugin (`review` and the file panel both use `open`), so `host:<title>` names
 * it; a retitled panel therefore forgets its place.
 */
type Entry = {
  readonly key: string;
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

/**
 * The host's own panels, by title. `side.menu()` does not say which plugin
 * contributed an item: the host keeps `${plugin}:${id}` internally and strips it
 * before handing the list over. So this hardcoded set is the stand-in, the same
 * way `order` was hardcoded until drag order landed. Anything not on it is ours
 * or another plugin's, and groups with the custom tiles.
 *
 * Replace this when the host exposes an origin field on `SessionPanelMenuItem`.
 */
const BUILTIN_PANELS = new Set(["Review", "Browser", "Terminal", "Open file"]);

/**
 * The user's own layout, saved in this window's localStorage: the tile order
 * they dragged, and the tiles they hid. Absent fields mean "the packages'
 * order" and "nothing hidden", so Reset is just clearing the entry.
 *
 *   localStorage["opencode-helpers:launcher.layout"] = '{"order":["host:Browser"],"hidden":["tile:media"]}'
 */
const LAYOUT_KEY = "opencode-helpers:launcher.layout";
type LauncherLayout = {
  readonly order?: readonly string[];
  readonly hidden?: readonly string[];
};

function readLayout(): LauncherLayout {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY);
    const value: unknown = raw ? JSON.parse(raw) : undefined;
    if (!value || typeof value !== "object") return {};
    const layout = value as { order?: unknown; hidden?: unknown };
    const keys = (input: unknown): string[] =>
      Array.isArray(input) ? input.filter((key): key is string => typeof key === "string") : [];
    const order = keys(layout.order);
    const hidden = keys(layout.hidden);
    return { ...(order.length ? { order } : {}), ...(hidden.length ? { hidden } : {}) };
  } catch {
    return {};
  }
}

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
    const [layout, setLayout] = createSignal(readLayout());
    const saveLayout = (next: LauncherLayout) => {
      setLayout(next);
      try {
        if (!next.order?.length && !next.hidden?.length) localStorage.removeItem(LAYOUT_KEY);
        else localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
      } catch {
        // Private mode or a full quota: the change still applies to this window.
      }
    };
    const syncConfig = (event: StorageEvent) => {
      if (event.key === CONFIG_KEY) setConfig(readConfig());
      if (event.key === LAYOUT_KEY) setLayout(readLayout());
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
      const [customize, setCustomize] = createSignal(false);
      const [dragging, setDragging] = createSignal<string | null>(null);
      const [drop, setDrop] = createSignal<{ key: string; after: boolean } | null>(null);
      const hidden = createMemo(() => new Set(layout().hidden ?? []));

      // Our own tiles come from the Launcher registry: each package withdraws
      // its `session.panel` row while this page owns the New tab view. The
      // host's own rows (Review, Browser, Terminal, Open file) and any package
      // that publishes no tile still come from `side.menu`.
      const all = createMemo<Entry[]>(() => {
        const own = ctx.list(LauncherTiles);
        const titles = new Set(own.map((tile) => tile.title));
        const host = ctx.layout.side.menu().filter(
          (item) => item.title !== ctx.t("title") && !titles.has(item.title),
        );
        const entries: Entry[] = [
          ...host.map((item) => ({
            key: `host:${item.title}`,
            title: item.title,
            description: item.description,
            icon: item.icon,
            order: item.order ?? 0,
            opened: item.opened === true,
            builtin: BUILTIN_PANELS.has(item.title),
            run: () => item.run(),
          })),
          ...own.map((tile) => ({
            key: `tile:${tile.id}`,
            title: tile.title,
            description: tile.description,
            icon: tile.icon,
            order: tile.order,
            opened: tile.opened,
            builtin: false,
            run: () => tile.run(),
          })),
        ];
        // The packages' order: built-ins first in the host's order, then our
        // tiles. A saved drag order below replaces it.
        return entries.sort((a, b) =>
          a.builtin === b.builtin ? a.order - b.order : a.builtin ? -1 : 1,
        );
      });

      // A stored order wins over the packages' order. A tile installed after
      // the order was saved ranks after the stored keys, so it still shows up.
      const ordered = createMemo<Entry[]>(() => {
        const base = all();
        const stored = layout().order;
        if (!stored?.length) return base;
        const rank = new Map(stored.map((key, index) => [key, index]));
        return base
          .map((entry, index) => ({ entry, index }))
          .sort((a, b) => {
            const left = rank.get(a.entry.key);
            const right = rank.get(b.entry.key);
            if (left === undefined && right === undefined) return a.index - b.index;
            if (left === undefined) return 1;
            if (right === undefined) return -1;
            return left - right;
          })
          .map((row) => row.entry);
      });

      // Hidden tiles stay in the list while customizing, so they can come back.
      const shown = createMemo(() => ordered().filter((entry) => customize() || !hidden().has(entry.key)));

      const hasLayout = () =>
        (layout().order?.length ?? 0) > 0 || (layout().hidden?.length ?? 0) > 0;

      const move = (fromKey: string, toKey: string, after: boolean) => {
        const keys = ordered().map((entry) => entry.key);
        const from = keys.indexOf(fromKey);
        const at = keys.indexOf(toKey);
        if (from < 0 || at < 0 || from === at) return;
        keys.splice(from, 1);
        let insert = at + (after ? 1 : 0);
        if (from < at) insert -= 1;
        keys.splice(insert, 0, fromKey);
        saveLayout({ ...layout(), order: keys });
      };

      const shift = (key: string, delta: number) => {
        const keys = ordered().map((entry) => entry.key);
        const from = keys.indexOf(key);
        const to = from + delta;
        if (from < 0 || to < 0 || to >= keys.length) return;
        keys.splice(from, 1);
        keys.splice(to, 0, key);
        saveLayout({ ...layout(), order: keys });
      };

      const toggleHidden = (key: string) => {
        const next = new Set(hidden());
        if (next.has(key)) next.delete(key);
        else next.add(key);
        saveLayout({ ...layout(), hidden: [...next] });
      };

      return (
        <div class="launcher-root" data-customize={customize()}>
          <div class="launcher-head">
            <b>{ctx.t("title")}</b>
            <Show
              when={!customize()}
              fallback={<span class="launcher-hint">Drag to reorder · Alt+← → moves</span>}
            >
              <span class="launcher-count">
                {shown().length} panel{shown().length === 1 ? "" : "s"}
              </span>
              <Show when={hidden().size > 0}>
                <button type="button" class="launcher-link" onClick={() => setCustomize(true)}>
                  {hidden().size} hidden
                </button>
              </Show>
            </Show>
            <span class="launcher-spacer" />
            <Show when={customize() && hasLayout()}>
              <ctx.ui.Button
                variant="ghost-muted"
                size="small"
                icon="outline-reset"
                onClick={() => saveLayout({})}
              >
                Reset
              </ctx.ui.Button>
            </Show>
            <ctx.ui.IconButton
              icon="sliders"
              size="small"
              variant="ghost-muted"
              pressed={customize()}
              label={customize() ? "Done customizing" : "Customize panels"}
              onClick={() => setCustomize(!customize())}
            />
          </div>

          <Show
            when={shown().length > 0}
            fallback={
              <p class="launcher-empty">
                {hidden().size > 0 ? "Every panel is hidden." : "No panels to open yet."}
              </p>
            }
          >
            <div class="launcher-wrap">
              <div class="launcher-grid">
                <For each={shown()}>
                  {(item) => (
                    <div
                      class="launcher-cell"
                      data-hidden={hidden().has(item.key) ? "true" : undefined}
                    >
                      <button
                        type="button"
                        class="launcher-tile"
                        data-kind={item.builtin ? "builtin" : "custom"}
                        data-drop={
                          drop()?.key === item.key ? (drop()!.after ? "after" : "before") : undefined
                        }
                        data-dragging={dragging() === item.key ? "true" : undefined}
                        draggable={customize()}
                        title={
                          (item.builtin ? "Built-in · " : "") +
                          (item.description ? item.title + " · " + item.description : item.title)
                        }
                        aria-label={item.title}
                        onClick={() => item.run()}
                        onDragStart={(event) => {
                          if (!customize()) {
                            event.preventDefault();
                            return;
                          }
                          setDragging(item.key);
                          event.dataTransfer?.setData("text/plain", item.key);
                          if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
                        }}
                        onDragEnd={() => {
                          setDragging(null);
                          setDrop(null);
                        }}
                        onDragOver={(event) => {
                          const from = dragging();
                          if (!from || from === item.key) return;
                          event.preventDefault();
                          if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
                          const rect = event.currentTarget.getBoundingClientRect();
                          setDrop({
                            key: item.key,
                            after: event.clientX > rect.left + rect.width / 2,
                          });
                        }}
                        onDragLeave={() => {
                          if (drop()?.key === item.key) setDrop(null);
                        }}
                        onDrop={(event) => {
                          event.preventDefault();
                          const from = dragging();
                          const target = drop();
                          setDragging(null);
                          setDrop(null);
                          if (from) move(from, item.key, target?.after ?? false);
                        }}
                        onKeyDown={(event) => {
                          if (!customize() || !event.altKey) return;
                          const delta =
                            event.key === "ArrowLeft" || event.key === "ArrowUp"
                              ? -1
                              : event.key === "ArrowRight" || event.key === "ArrowDown"
                                ? 1
                                : 0;
                          if (delta === 0) return;
                          event.preventDefault();
                          shift(item.key, delta);
                        }}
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
                      <Show when={customize()}>
                        <span class="launcher-eye">
                          <ctx.ui.IconButton
                            icon={hidden().has(item.key) ? "outline-eye-slash" : "eye"}
                            size="small"
                            variant="ghost"
                            label={
                              hidden().has(item.key) ? "Show " + item.title : "Hide " + item.title
                            }
                            onClick={(event) => {
                              event.stopPropagation();
                              toggleHidden(item.key);
                            }}
                          />
                        </span>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            </div>
          </Show>

          <style>{`
            .launcher-root {
              display: flex;
              flex-direction: column;
              height: 100%;
              min-height: 0;
              font-size: 13px;
              line-height: 1.4;
            }
            .launcher-head {
              display: flex;
              align-items: center;
              gap: 8px;
              padding: 6px 8px 6px 12px;
              border-bottom: 1px solid rgba(127,127,127,0.22);
              min-height: 40px;
              box-sizing: border-box;
            }
            .launcher-count {
              color: rgba(127,127,127,1);
              opacity: 0.9;
              font-size: 11.5px;
            }
            .launcher-hint {
              color: rgba(127,127,127,1);
              opacity: 0.9;
              font-size: 10.5px;
              white-space: nowrap;
              overflow: hidden;
              text-overflow: ellipsis;
            }
            .launcher-spacer {
              flex: 1;
            }
            .launcher-link {
              padding: 0;
              border: 0;
              background: none;
              color: rgba(120, 160, 230, 0.95);
              font: inherit;
              font-size: 11px;
              cursor: pointer;
              text-decoration: underline;
            }
            .launcher-empty {
              margin: 18px 12px;
              color: rgba(127,127,127,1);
              opacity: 0.9;
              font-size: 12.5px;
            }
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
            .launcher-cell {
              position: relative;
              min-width: 0;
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
              box-sizing: border-box;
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
            /* Customize: tiles lift, the dragged one fades, and the neighbour
               under the pointer shows which edge the tile will land on. */
            .launcher-root[data-customize="true"] .launcher-tile {
              cursor: grab;
            }
            .launcher-tile[data-dragging="true"] {
              opacity: 0.45;
              cursor: grabbing;
            }
            .launcher-tile[data-drop="before"] {
              box-shadow: inset 3px 0 0 rgba(86, 145, 255, 0.9);
            }
            .launcher-tile[data-drop="after"] {
              box-shadow: inset -3px 0 0 rgba(86, 145, 255, 0.9);
            }
            .launcher-root[data-customize="true"] .launcher-open {
              display: none;
            }
            .launcher-cell[data-hidden="true"] .launcher-tile {
              opacity: 0.4;
              border-style: dashed;
            }
            .launcher-cell[data-hidden="true"] .launcher-tile:hover {
              opacity: 0.65;
            }
            .launcher-eye {
              position: absolute;
              top: 2px;
              right: 2px;
              border-radius: 6px;
              background: rgba(127,127,127,0.16);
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
