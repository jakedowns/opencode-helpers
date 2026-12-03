// Review inbox: the sessions with unread activity, newest first, beside the conversation.
//
// Rune keeps no writable `time.viewed`, so the panel keeps its own marks in the `marks` store,
// exactly as the Electron half (../src/gui.tsx) does: `readAt` is when a session was last read
// here, and `keep` pins a row so it survives being opened.
//
// The plugin's id is `jakedowns-inbox`, not `review`: Rune ships a built-in plugin with the id
// `review` and an installed plugin may not take one (docs/rune-variants.md).

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

/**
 * The marks a row's unread state is read from.
 * @typedef {object} Marks
 * @property {Record<string, number>} readAt
 * @property {Record<string, number>} keep
 */

/**
 * One session as the panel lists it.
 * @typedef {object} Row
 * @property {string} id
 * @property {string} server
 * @property {string} title
 * @property {string} directory
 * @property {string | undefined} agent
 * @property {number} updated
 * @property {boolean} unread
 * @property {boolean} kept
 * @property {boolean} busy
 */

const PAGE = 50;
const POLL_SECONDS = 4;

// Frozen: the host decodes a frozen props object once and copies the node after that.
const WEAK = Object.freeze({ size: 11.5, color: "text-weak" });
const STRONG = Object.freeze({ size: 13, weight: "semibold" });
const DOT = Object.freeze({ w: 8, h: 8, radius: 4, fill: "accent" });
const SPACER = Object.freeze({ w: 8, h: 8 });

/** @param {Marks} marks @returns {Marks} */
function clone(marks) {
    return { readAt: { ...marks.readAt }, keep: { ...marks.keep } };
}

/** @param {number} updated @param {number} now */
function relativeAge(updated, now) {
    const seconds = Math.max(0, now - updated) / 1000;
    if (seconds < 60) {
        return "now";
    }
    if (seconds < 3600) {
        return `${Math.floor(seconds / 60)}m`;
    }
    if (seconds < 86400) {
        return `${Math.floor(seconds / 3600)}h`;
    }
    return `${Math.floor(seconds / 86400)}d`;
}

/** @param {Row} row @param {string} needle lowercased */
function matches(row, needle) {
    if (needle === "") {
        return true;
    }
    if (row.title.toLowerCase().includes(needle)) {
        return true;
    }
    if (row.directory.toLowerCase().includes(needle)) {
        return true;
    }
    return row.agent != null && row.agent.toLowerCase().includes(needle);
}

module.exports = plugin.defineWindow((ctx) => {
    const Sessions = ctx.GetService("Sessions");
    const Tabs = ctx.GetService("Tabs");
    const Store = ctx.GetService("Store");
    const Layout = ctx.GetService("Layout");
    const System = ctx.GetService("System");

    const marksStore = Store.Value("marks", /** @type {Marks} */ ({ readAt: {}, keep: {} }));
    const changed = ctx.CreateSignal();
    const filter = ctx.CreateEditor("");
    let limit = PAGE;
    let running = true;

    ctx.Disposing.Connect(() => {
        running = false;
    });

    // A session or a tab changing redraws at once; the tick is left for the relative ages
    // ("now" -> "5m"), which move with the clock rather than with a session.
    Sessions.Changed.Connect(() => {
        changed.Fire();
    });
    Tabs.Changed.Connect(() => {
        changed.Fire();
    });

    // The list is read in the render, so a poll only has to ask for a redraw.
    task.spawn(async () => {
        while (running) {
            await task.wait(POLL_SECONDS);
            changed.Fire();
        }
    });

    /** @returns {Row[]} */
    function rows() {
        const now = System.Now();
        const marks = marksStore.Get();
        /** @type {Row[]} */
        const out = [];
        for (const session of Sessions.List()) {
            const updated = session.updated;
            if (session.parentId == null && updated != null) {
                const read = marks.readAt[session.id] || 0;
                const kept = (marks.keep[session.id] || 0) > 0;
                out.push({
                    id: session.id,
                    server: session.serverId,
                    title: session.title,
                    directory: session.directory,
                    agent: session.agent,
                    updated,
                    unread: kept || updated > read,
                    kept,
                    busy: session.busy,
                });
            }
        }
        out.sort((a, b) => b.updated - a.updated);
        return out;
    }

    /** @param {Row} row */
    function open(row) {
        const marks = clone(marksStore.Get());
        marks.readAt[row.id] = System.Now();
        marksStore.Set(marks);
        Tabs.Open({ server: row.server, sessionId: row.id, focus: true });
        changed.Fire();
    }

    /** @param {Row} row */
    function markRead(row) {
        const marks = clone(marksStore.Get());
        marks.readAt[row.id] = System.Now();
        marks.keep[row.id] = 0;
        marksStore.Set(marks);
        changed.Fire();
    }

    /** @param {Row} row */
    function keep(row) {
        const marks = clone(marksStore.Get());
        marks.keep[row.id] = System.Now();
        marksStore.Set(marks);
        changed.Fire();
    }

    ctx.AddCommand({
        id: "open",
        title: "Review: open the inbox",
        description: "Sessions with unread activity, newest first",
        keywords: "review inbox unread sessions activity",
        group: "Review",
        section: "navigation",
        bind: "mod+shift+i",
        run: () => {
            Layout.TogglePanel("main");
        },
    });


    ctx.AddPanel({
        id: "main",
        title: "Review inbox",
        description: "Sessions with unread activity",
        icon: "checklist",
        order: 120,
        width: 380,
        render: (view, props) => {
            const version = `${changed.Version()}:${filter.Version()}:${marksStore.Version()}:${limit}:${props.sessionId}`;
            return view.Memo("inbox", version, () => {
                const needle = filter.Text().toLowerCase().trim();
                const all = rows();
                /** @type {Row[]} */
                const visible = [];
                let unread = 0;
                for (const row of all) {
                    if (row.unread) {
                        unread += 1;
                    }
                    if (matches(row, needle)) {
                        visible.push(row);
                    }
                }

                const now = System.Now();
                /** @type {UiNode[]} */
                const children = [];
                children.push(
                    ui.row({ align: "center", gap: 8 }, [
                        ui.text("Review", { size: 15, weight: "semibold" }),
                        ui.text(`${unread} unread · ${all.length} session(s)`, WEAK),
                    ])
                );
                children.push(
                    ui.field({
                        label: "Filter",
                        editor: filter,
                        placeholder: "title, folder or agent",
                    })
                );

                if (visible.length === 0) {
                    children.push(
                        ui.text(
                            all.length === 0 ? "No sessions yet." : "Nothing matches that filter.",
                            { size: 12.5, color: "text-weak" }
                        )
                    );
                }

                let shown = 0;
                for (const row of visible) {
                    if (shown >= limit) {
                        break;
                    }
                    shown += 1;
                    let meta = row.directory;
                    if (row.agent != null) {
                        meta = row.agent + " · " + meta;
                    }
                    if (row.busy) {
                        meta = meta + " · working";
                    }
                    children.push(
                        ui.row({ gap: 8, align: "center", py: 6, key: row.id }, [
                            row.unread ? ui.box(DOT) : ui.box(SPACER),
                            ui.col({ gap: 2, grow: 1, minW: 0 }, [
                                ui.row({ align: "center", gap: 8 }, [
                                    ui.text(row.title, STRONG),
                                    ui.text(relativeAge(row.updated, now), WEAK),
                                ]),
                                ui.text(meta, WEAK),
                            ]),
                            ui.button({
                                text: row.kept ? "Kept" : "Keep",
                                size: "small",
                                variant: "ghost",
                                onPress: view.Handler(() => {
                                    keep(row);
                                }),
                            }),
                            ui.button({
                                text: "Read",
                                size: "small",
                                variant: "ghost-muted",
                                onPress: view.Handler(() => {
                                    markRead(row);
                                }),
                            }),
                            ui.button({
                                text: "Open",
                                size: "small",
                                variant: "neutral",
                                onPress: view.Handler(() => {
                                    open(row);
                                }),
                            }),
                        ])
                    );
                    children.push(ui.divider({}));
                }

                if (visible.length > limit) {
                    children.push(
                        ui.button({
                            text: `Show ${visible.length - limit} more`,
                            variant: "ghost",
                            onPress: view.Handler(() => {
                                limit += PAGE;
                                changed.Fire();
                            }),
                        })
                    );
                }

                return ui.col({ w: "full", h: "full", gap: 8, pad: 10, scrollY: true }, children);
            });
        },
    });
});
