// Launcher: the session's side panels as a labelled grid.
//
// Rune half of packages/launcher-panel. The Electron half (src/gui.tsx) merges the
// `LauncherTiles` registry with the host's own rows from `ctx.layout.side.menu()`.
// Rune has no panel enumeration: no service lists the side region's menu, and `Layout`
// only opens, closes and reports the state of a panel id you already name. So this half:
//
//   - draws CURATED, a fenced stand-in listing the first-party panels this repo ships,
//     by `<pluginId>:<panelId>`;
//   - merges a published LauncherTiles contract over it if one ever arrives;
//   - opens/closes with Layout.TogglePanel and marks open tabs with Layout.PanelState;
//   - keeps customize as hide/show + move up/down (Rune has no drag-and-drop), saved
//     in Store.Value("layout").
//
// The host's own panels (Review, Terminal, File, Browser) are not listed, because
// nothing exposes their ids. The panel says so in one line of muted text.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

/** @typedef {{ id: string, title: string, description?: string, icon: string, order: number }} Tile */
/** @typedef {{ order: string[], hidden: string[] }} LauncherLayout */

const PANEL = "launcher";

// The Electron registry id, kept in this plugin's namespace. Contract 1.15 lets a plugin
// `Provide` only ids under its own id, so no sibling package can publish into a shared id
// yet; `Use` is unrestricted, so this read path is ready the day the host relaxes that (or
// the launcher itself becomes the publisher). Until then the curated list is what shows.
const TILES_CONTRACT = "jakedowns-launcher.tiles";

// Props many nodes share, frozen: the host decodes a frozen object once and copies the node
// after that. Contract 1.15 UiLayoutProps.
/** @type {UiTextProps} */
const HINT = Object.freeze({ size: 12, color: "text-weak" });
/** @type {UiTextProps} */
const MUTED = Object.freeze({ size: 11.5, color: "text-weak" });
/** @type {UiTextProps} */
const NAME = Object.freeze({ size: 12.5, weight: "semibold", textAlign: "center", maxLines: 2 });
/** @type {UiTextProps} */
const DESC = Object.freeze({
    size: 10.5,
    color: "text-weak",
    textAlign: "center",
    maxLines: 2,
});

/** @type {UiBoxProps} */
const TILE = Object.freeze({
    w: "full",
    gap: 6,
    pad: 10,
    minH: 88,
    radius: 10,
    align: "center",
    border: "border-weak",
    borderWidth: 1,
    fill: "surface-1",
    hover: "surface-hover",
    press: "surface-press",
    focusable: true,
    role: "button",
    cursor: "pointer",
});
/** @type {UiBoxProps} */
const CELL = Object.freeze({ grow: 1, minW: 0, gap: 4 });
/** @type {UiBoxProps} */
const HEAD = Object.freeze({ align: "center", gap: 6, w: "full" });
/** @type {UiBoxProps} */
const DOT = Object.freeze({ pin: { top: 7, right: 7 }, w: 6, h: 6, radius: 3, fill: "accent" });

const LIMITATION =
    "Rune can't enumerate panels, so this list is the plugins we ship; " +
    "the host's own (Review, Terminal, File, Browser) aren't listed.";

// --- Stand-in for the missing enumeration API -----------------------------------------
// This is a curated list, not a host answer: the first-party panels this repo ships, the
// ids `--plugin-index` reports, with the title, icon and order each package already asks
// for. It replaces the `ctx.layout.side.menu()` the Electron half reads, and goes away
// when a registry publishes LauncherTiles (below) or the host grows an enumeration API.
// `jakedowns-search` is deliberately absent: it contributes a dialog, not a side panel.
// --------------------------------------------------------------------------------------
/** @type {Tile[]} */
const CURATED = [
    { id: "jakedowns-progress:progress", title: "Progress", icon: "checklist", order: 110 },
    { id: "jakedowns-inbox:main", title: "Review inbox", icon: "checklist", order: 120 },
    { id: "jakedowns-capabilities:main", title: "Capabilities", icon: "shield", order: 130 },
    { id: "jakedowns-nudges:main", title: "Nudges", icon: "status", order: 140 },
    { id: "jakedowns-macros:macros", title: "Macros", icon: "console", order: 150 },
    { id: "jakedowns-themes:themes", title: "Themes", icon: "palette", order: 160 },
    { id: "rune-test:main", title: "Rune test bench", icon: "terminal", order: 170 },
];

/**
 * How many columns fit the pane, roughly the Electron grid's container queries: three at a
 * normal side width, two below 270 points, one below 160. Rune has no CSS and no container
 * queries, so PanelProps.width decides and the rows are chunked by hand.
 * @param {number} width
 * @returns {number}
 */
function columnsFor(width) {
    if (width < 160) {
        return 1;
    }
    if (width < 270) {
        return 2;
    }
    return 3;
}

/**
 * The published tile list, or an empty list while nobody provides the contract.
 * Unknown shapes are skipped rather than thrown at, so one bad publisher cannot blank
 * the grid.
 * @param {Live<any>} live
 * @returns {Tile[]}
 */
function publishedTiles(live) {
    if (live.State() !== "active") {
        return [];
    }
    const value = live.Get();
    if (!Array.isArray(value)) {
        return [];
    }
    /** @type {Tile[]} */
    const out = [];
    for (const raw of value) {
        if (raw === null || typeof raw !== "object") {
            continue;
        }
        const item = /** @type {Record<string, any>} */ (raw);
        if (typeof item.id !== "string" || typeof item.title !== "string") {
            continue;
        }
        out.push({
            id: item.id,
            title: item.title,
            description: typeof item.description === "string" ? item.description : undefined,
            icon: typeof item.icon === "string" ? item.icon : "dot-grid",
            order: typeof item.order === "number" ? item.order : 1000,
        });
    }
    return out;
}

/**
 * Curated first, then published tiles over it keyed by id: a package that publishes a tile
 * wins its place and its copy, and its own order ranks it.
 * @param {Tile[]} curated
 * @param {Tile[]} published
 * @returns {Tile[]}
 */
function merged(curated, published) {
    /** @type {Map<string, Tile>} */
    const byId = new Map();
    for (const tile of curated) {
        byId.set(tile.id, tile);
    }
    for (const tile of published) {
        byId.set(tile.id, tile);
    }
    return Array.from(byId.values()).sort((left, right) => {
        if (left.order !== right.order) {
            return left.order - right.order;
        }
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    });
}

/**
 * A saved order wins over the packages' order. A tile installed after the order was saved
 * ranks after the stored ids, in its own `order`, so it still shows up.
 * @param {Tile[]} base
 * @param {string[]} stored
 * @returns {Tile[]}
 */
function ordered(base, stored) {
    if (stored.length === 0) {
        return base;
    }
    /** @type {Map<string, number>} */
    const rank = new Map();
    stored.forEach((id, index) => {
        rank.set(id, index);
    });
    return base
        .map((tile, index) => ({ tile: tile, index: index }))
        .sort((left, right) => {
            const leftRank = rank.get(left.tile.id);
            const rightRank = rank.get(right.tile.id);
            if (leftRank === undefined && rightRank === undefined) {
                return left.index - right.index;
            }
            if (leftRank === undefined) {
                return 1;
            }
            if (rightRank === undefined) {
                return -1;
            }
            return leftRank - rightRank;
        })
        .map((row) => row.tile);
}

module.exports = plugin.defineWindow((ctx) => {
    const Layout = ctx.GetService("Layout");
    const Store = ctx.GetService("Store");
    const Contracts = ctx.GetService("Contracts");
    const Toast = ctx.GetService("Toast");

    const changed = ctx.CreateSignal();
    const tiles = Contracts.Use(TILES_CONTRACT);
    const layoutStore = Store.Value("layout", /** @type {LauncherLayout} */ ({ order: [], hidden: [] }));

    let customize = false;

    /**
     * The saved layout, always with both lists: a store written by an older build may be
     * missing a field, and a read must not make the render fail.
     * @returns {LauncherLayout}
     */
    function saved() {
        const value = layoutStore.Get();
        return {
            order: Array.isArray(value.order) ? value.order.slice() : [],
            hidden: Array.isArray(value.hidden) ? value.hidden.slice() : [],
        };
    }

    /**
     * @param {LauncherLayout} next
     */
    function save(next) {
        layoutStore.Set({ order: next.order, hidden: next.hidden });
        // Store.Value is not a render input the host watches; ask for the redraw ourselves.
        changed.Fire();
    }

    /**
     * Whether the panel's tab is in the session's strip. PanelState cannot say "no such
     * panel": a missing plugin's panel reads "closed", exactly like one that is merely
     * unopened. So absent panels still draw (see the comment on openPanel) and this guard
     * only keeps a host that raises from breaking the whole grid.
     * @param {string} id
     * @param {string} sessionId
     * @returns {boolean}
     */
    function isOpen(id, sessionId) {
        try {
            return Layout.PanelState(id, sessionId) !== "closed";
        } catch (problem) {
            return false;
        }
    }

    /**
     * A version string for the session's stored panel keys, so a tab opened or closed from
     * the host's own + menu rebuilds the memo and the open dots follow.
     * @param {string} sessionId
     * @returns {string}
     */
    function storedKeySignature(sessionId) {
        try {
            return Layout.StoredPanels(sessionId).join("|");
        } catch (problem) {
            return "";
        }
    }

    /**
     * Open (or close) a tile's panel. TogglePanel takes another plugin's id as
     * `<pluginId>:<panelId>`. A tile for a plugin that is not installed stays visible,
     * because PanelState cannot tell absent from closed; the Layout service ignores an
     * unknown id, and a host that raised instead gets a toast rather than a broken panel.
     * @param {string} id
     */
    function openPanel(id) {
        try {
            Layout.TogglePanel(id);
            // The layout may have changed synchronously; redraw so the open dot follows.
            changed.Fire();
        } catch (problem) {
            Toast.Info("Launcher", "That panel isn't installed: " + id);
        }
    }

    /**
     * @param {Tile[]} base
     * @param {string} id
     * @param {number} delta
     */
    function move(base, id, delta) {
        const keys = base.map((tile) => tile.id);
        const from = keys.indexOf(id);
        const to = from + delta;
        if (from < 0 || to < 0 || to >= keys.length) {
            return;
        }
        keys.splice(from, 1);
        keys.splice(to, 0, id);
        save({ order: keys, hidden: saved().hidden });
    }

    /**
     * @param {string} id
     */
    function toggleHidden(id) {
        const current = saved();
        const hidden = current.hidden.includes(id)
            ? current.hidden.filter((key) => key !== id)
            : current.hidden.concat([id]);
        save({ order: current.order, hidden: hidden });
    }

    ctx.AddCommand({
        id: "open",
        title: "Launcher: open the panel grid",
        description: "Open a first-party side panel from one labelled grid",
        keywords: "launcher panels grid open side",
        group: "Launcher",
        section: "navigation",
        bind: "mod+alt+l",
        run: () => {
            Layout.TogglePanel(PANEL);
        },
    });

    ctx.AddPanel({
        id: PANEL,
        title: "Launcher",
        description: "Open a side panel",
        icon: "dot-grid",
        order: 100,
        width: 340,
        // The Electron page also had fallback: true (the side region's empty state). Rune's
        // `fallback` means "select when another tab closes", which is a different thing, so
        // it is left off. A mobile entry keeps the panel reachable in a narrow window.
        mobile: { title: "Launcher", order: 100, kind: "menu", icon: "dot-grid" },
        render: (view, props) => {
            const stored = saved();
            const version = [
                changed.Version(),
                layoutStore.Version(),
                tiles.Generation(),
                props.sessionId,
                props.width,
                customize ? "edit" : "browse",
                storedKeySignature(props.sessionId),
            ].join(":");

            return view.Memo("launcher", version, () => {
                const all = ordered(merged(CURATED, publishedTiles(tiles)), stored.order);
                const hidden = new Set(stored.hidden);
                const shown = all.filter((tile) => customize || !hidden.has(tile.id));
                const columns = columnsFor(props.width);

                /** @type {UiNode[]} */
                const head = [];
                const count = String(shown.length) + (shown.length === 1 ? " panel" : " panels");
                head.push(ui.text("Launcher", { size: 15, weight: "semibold" }));
                head.push(ui.text(count, MUTED));
                if (!customize && stored.hidden.length > 0) {
                    head.push(ui.text(String(stored.hidden.length) + " hidden", MUTED));
                }
                head.push(ui.spacer({}));
                if (customize && (stored.order.length > 0 || stored.hidden.length > 0)) {
                    head.push(
                        ui.button({
                            text: "Reset",
                            size: "small",
                            variant: "ghost",
                            help: "Drop the saved order and show every panel",
                            onPress: view.Handler(() => {
                                save({ order: [], hidden: [] });
                            }),
                        })
                    );
                }
                head.push(
                    ui.button({
                        text: customize ? "Done" : "Customize",
                        size: "small",
                        variant: customize ? "outline" : "ghost",
                        pressed: customize,
                        help: customize ? "Finish editing this layout" : "Reorder and hide panels",
                        onPress: view.Handler(() => {
                            customize = !customize;
                            changed.Fire();
                        }),
                    })
                );

                /**
                 * One tile: icon, title, optional description, and a badge while its tab is
                 * open. In customize mode a small control row sits under it, outside the
                 * pressable box so hiding never opens the panel.
                 * @param {Tile} tile
                 * @returns {UiNode}
                 */
                function cell(tile) {
                    const opened = isOpen(tile.id, props.sessionId);
                    const hiddenNow = hidden.has(tile.id);
                    /** @type {UiNode[]} */
                    const content = [
                        ui.icon(tile.icon, { size: 20, color: opened ? "accent" : "icon-base" }),
                        ui.text(tile.title, NAME),
                    ];
                    if (tile.description !== undefined) {
                        content.push(ui.text(tile.description, DESC));
                    }
                    if (opened) {
                        content.push(ui.box(DOT));
                    }

                    /** @type {UiNode[]} */
                    const children = [
                        ui.box(
                            TILE,
                            {
                                key: tile.id,
                                label: tile.title,
                                help: (opened ? "Open · " : "") + (tile.description ?? tile.title),
                                // While customizing, a hidden tile stays legible but recedes.
                                opacity: customize && hiddenNow ? 0.45 : undefined,
                                onPress: view.Handler(() => {
                                    openPanel(tile.id);
                                }),
                            },
                            content
                        ),
                    ];

                    if (customize) {
                        const position = all.findIndex((entry) => entry.id === tile.id);
                        children.push(
                            ui.row({ gap: 2, justify: "center", w: "full" }, [
                                ui.iconButton({
                                    icon: "chevron-up",
                                    size: "small",
                                    variant: "ghost",
                                    label: "Move " + tile.title + " up",
                                    help: "Move " + tile.title + " up",
                                    disabled: position <= 0,
                                    onPress: view.Handler(() => {
                                        move(all, tile.id, -1);
                                    }),
                                }),
                                ui.iconButton({
                                    icon: "chevron-down",
                                    size: "small",
                                    variant: "ghost",
                                    label: "Move " + tile.title + " down",
                                    help: "Move " + tile.title + " down",
                                    disabled: position < 0 || position >= all.length - 1,
                                    onPress: view.Handler(() => {
                                        move(all, tile.id, 1);
                                    }),
                                }),
                                ui.iconButton({
                                    icon: hiddenNow ? "eye" : "eye-slash",
                                    size: "small",
                                    variant: "ghost",
                                    label: (hiddenNow ? "Show " : "Hide ") + tile.title,
                                    help: (hiddenNow ? "Show " : "Hide ") + tile.title,
                                    onPress: view.Handler(() => {
                                        toggleHidden(tile.id);
                                    }),
                                }),
                            ])
                        );
                    }

                    return ui.col(CELL, { key: "cell-" + tile.id }, children);
                }

                /** @type {UiNode[]} */
                const rows = [];
                for (let start = 0; start < shown.length; start += columns) {
                    /** @type {UiNode[]} */
                    const cells = [];
                    for (let slot = 0; slot < columns; slot += 1) {
                        const tile = start + slot < shown.length ? shown[start + slot] : null;
                        if (tile === null) {
                            cells.push(ui.box({ grow: 1, minW: 0 }));
                        } else {
                            cells.push(cell(tile));
                        }
                    }
                    rows.push(ui.row({ gap: 8, w: "full" }, cells));
                }

                /** @type {UiNode[]} */
                const children = [ui.row(HEAD, head), ui.divider({}), ui.text(LIMITATION, HINT)];
                if (customize) {
                    children.push(
                        ui.text(
                            "Rune has no drag-and-drop: move a tile with its arrows, hide it with " +
                                "the eye. A saved order wins, and a panel installed later appends.",
                            MUTED
                        )
                    );
                }
                if (shown.length === 0) {
                    children.push(ui.text("Every panel is hidden.", MUTED));
                } else {
                    for (const row of rows) {
                        children.push(row);
                    }
                }
                return ui.col({ w: "full", h: "full", gap: 8, pad: 10, scrollY: true }, children);
            });
        },
    });
});