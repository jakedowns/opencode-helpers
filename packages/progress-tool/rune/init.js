// Progress: the session's task trees in a side panel, and a pill above the composer that
// summarizes the active one.
//
// Rune half of the progress plugin. The server half keeps running unchanged: this window half
// talks to its opencode-progress RPC through Server.RpcAsync, mirrors the state it reads, and
// never writes the store itself — dismiss, clear and the indicator style all go through RPC.
//
// Ported from init.luau. The host boundary moved in two places: Server:RpcAsync is now a
// Promise-returning Server.RpcAsync (api.md: Server, since 1.15), and a Lua task loop is
// task.spawn with an awaited task.wait. Everything else is a direct translation.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const tree = require("./tree");
const rpc = require("./rpc");

// How often the window asks for the session's entries. The rpc event shortens this; the poll is
// what keeps the panel live when no event arrives.
const POLL_SECONDS = 2;
// The most sessions one tick polls, whatever surfaces asked for.
const POLLED_MAX = 4;

/** The window's placement preference, memory-backed as Electron's is.
 * @typedef {{ mode: string }} Prefs */

/** @type {ui.TextProps} */
const TITLE = Object.freeze({ size: 14, weight: "semibold" });
/** @type {ui.TextProps} */
const ROOT_TITLE = Object.freeze({ size: 13, weight: "semibold" });
/** @type {ui.TextProps} */
const ROW_TITLE = Object.freeze({ size: 12.5, color: "text-base" });
/** @type {ui.TextProps} */
const WEAK = Object.freeze({ size: 11.5, color: "text-weak" });
/** @type {ui.TextProps} */
const WEAKER = Object.freeze({ size: 11, color: "text-weaker" });
/** @type {ui.BoxProps} */
const DOT = Object.freeze({ w: 8, h: 8, radius: 4 });
/** @type {ui.TextProps} */
const PERCENT = Object.freeze({ size: 11, color: "text-weak", tabular: true });
/** @type {ui.TextProps} */
const HINT = Object.freeze({ size: 12, color: "text-weak" });
/** @type {ui.TextProps} */
const DETAIL = Object.freeze({ size: 11.5, color: "text-weak", truncate: true });
/** @type {ui.TextProps} */
const BAR = Object.freeze({ size: 11, mono: true, noWrap: true });
/** @type {ui.TextProps} */
const DANGER = Object.freeze({ size: 12, color: "status-danger" });

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Layout = ctx.GetService("Layout");
    const Store = ctx.GetService("Store");
    const Dialog = ctx.GetService("Dialog");
    const Toast = ctx.GetService("Toast");
    const System = ctx.GetService("System");

    const client = rpc.new((method, input) => Server.RpcAsync(rpc.RPC_ID, method, input));

    const prefs = Store.Memory("ui", /** @type {Prefs} */ ({ mode: "composer" }));
    // The status mark family. Persisted locally so a config write it cannot
    // reach (Rune's own config, a read-only file) does not lose the choice.
    const indicatorStyle = Store.Value("indicatorStyle", "dot");
    // Auto-collapse branches whose tasks are all terminal. On by default, and
    // persisted unlike the placement/indicator preferences above.
    const foldDone = Store.Value("foldDone", true);
    // The panel's tree theme. The server also writes it to the OpenCode config
    // for the Electron/TUI halves; this value is the Rune half's own copy.
    const treeTheme = Store.Value("treeTheme", "default");
    // The panel shows its settings page instead of the tree while true.
    let settingsOpen = false;

    // Per session: the entries the last list returned, whether one has landed, and why the last
    // one failed. Keyed by session id because the panel and the pill may be showing two.
    /** @type {Map<string, Record<string, any>>} */
    const snapshots = new Map();
    /** @type {Set<string>} */
    const seen = new Set();
    /** @type {Map<string, string>} */
    const failures = new Map();
    // Sessions a surface is drawing: the poller refreshes these and nothing else.
    /** @type {Set<string>} */
    const wanted = new Set();
    /** @type {Set<string>} */
    const inflight = new Set();
    // Nodes the user collapsed; the panel keeps it in memory.
    /** @type {Set<string>} */
    const collapsed = new Set();
    // Nodes the user expanded while "Fold done" is on; auto-fold leaves them open.
    /** @type {Set<string>} */
    const expanded = new Set();

    const changed = ctx.CreateSignal();
    let running = true;
    let lastEventAt = 0;

    /**
     * @param {string} sessionId
     * @returns {Record<string, any>}
     */
    function snapshot(sessionId) {
        return snapshots.get(sessionId) ?? {};
    }

    /**
     * One list call. Yields; call it from a task or a handler.
     * @param {string} sessionId
     */
    async function refresh(sessionId) {
        if (sessionId === "" || inflight.has(sessionId)) {
            return;
        }
        inflight.add(sessionId);
        let out;
        let err;
        try {
            [out, err] = await client.list({ sessionID: sessionId, scope: "session" });
        } finally {
            // The Luau cleared this before handling the answer; the finally keeps a throw from
            // wedging the session out of every later poll.
            inflight.delete(sessionId);
        }
        if (out === undefined) {
            failures.set(sessionId, err ?? "the progress server did not answer");
            changed.Fire();
            return;
        }
        snapshots.set(sessionId, out.entries);
        failures.delete(sessionId);
        seen.add(sessionId);
        changed.Fire();
    }

    /** @param {string} sessionId */
    function refreshSoon(sessionId) {
        task.defer(() => {
            refresh(sessionId);
        });
    }

    /**
     * A surface is drawing this session now: refresh it once, and let the poller keep it fresh.
     * @param {string} sessionId
     */
    function noteWanted(sessionId) {
        if (sessionId === "") {
            return;
        }
        if (!wanted.has(sessionId)) {
            wanted.add(sessionId);
            refreshSoon(sessionId);
        }
    }

    /** @returns {string[]} */
    function wantedIds() {
        return Array.from(wanted);
    }

    // The poll: the panel is a window over a file the server writes, so it asks again on a clock.
    task.spawn(async () => {
        while (running) {
            await task.wait(POLL_SECONDS);
            let index = 0;
            for (const sessionId of wantedIds()) {
                index += 1;
                if (!running || index > POLLED_MAX) {
                    break;
                }
                await refresh(sessionId);
            }
        }
    });

    ctx.Disposing.Connect(() => {
        running = false;
    });

    // The server announces a change as an rpc event. The prefix is the host's rendering of the
    // plugin's rpc id, which is why both spellings are tried; a burst collapses into one refresh.
    function noteEvent() {
        const now = System.Now();
        if (now - lastEventAt < 150) {
            return;
        }
        lastEventAt = now;
        for (const sessionId of wantedIds()) {
            refreshSoon(sessionId);
        }
    }
    for (const prefix of ["rpc.opencode-progress.updated", "rpc.opencode.progress.updated"]) {
        Server.OnEvent(prefix).Connect(() => {
            noteEvent();
        });
    }

    const initial = Sessions.Routed();
    if (initial !== null && initial !== undefined) {
        noteWanted(initial.id);
    }
    Sessions.RoutedChanged.Connect((session) => {
        // One window routes one session, so the polled set is replaced rather than grown: a window
        // that has visited fifty sessions must not ask about fifty of them every two seconds.
        wanted.clear();
        if (session !== null && session !== undefined) {
            noteWanted(session.id);
        }
    });

    /** @returns {string | null} */
    function routedId() {
        const session = Sessions.Routed();
        if (session === null || session === undefined) {
            return null;
        }
        return session.id;
    }

    // ---------------------------------------------------------------------------------------
    // Writes. Each marks the change locally first so the row leaves at once, then asks the
    // server and reloads: the dismissal is the server's record, not ours.
    // ---------------------------------------------------------------------------------------

    /**
     * @param {string} sessionId
     * @param {string} key
     * @param {string} status
     */
    function markDismissed(sessionId, key, status) {
        const entries = snapshots.get(sessionId);
        if (entries === undefined) {
            return;
        }
        const raw = entries[key];
        if (raw !== null && typeof raw === "object") {
            raw.dismissed = { status, at: System.Now() };
        }
    }

    /**
     * @param {string} sessionId
     * @param {string} key
     * @param {string} status
     */
    function dismissEntry(sessionId, key, status) {
        markDismissed(sessionId, key, status);
        changed.Fire();
        task.defer(async () => {
            const [, err] = await client.dismiss({ key, status });
            if (err !== undefined) {
                Toast.Error("Couldn't dismiss that task", err);
            }
            await refresh(sessionId);
        });
    }

    /** @param {string} sessionId */
    function dismissAll(sessionId) {
        const roots = tree.pruned(snapshot(sessionId));
        if (roots.length === 0) {
            return;
        }
        /** @type {{ key: string, status: string }[]} */
        const targets = [];
        for (const root of roots) {
            markDismissed(sessionId, root.key, root.status);
            targets.push({ key: root.key, status: root.status });
        }
        changed.Fire();
        task.defer(async () => {
            let dismissed = 0;
            for (const target of targets) {
                const [, err] = await client.dismiss({ key: target.key, status: target.status });
                if (err !== undefined) {
                    Toast.Error("Couldn't dismiss every task", err);
                    break;
                }
                dismissed += 1;
            }
            if (dismissed > 0) {
                const label = dismissed === 1 ? "tree" : "trees";
                Toast.Info("Progress", "Dismissed " + dismissed + " " + label);
            }
            await refresh(sessionId);
        });
    }

    /** @param {string} sessionId */
    async function clearList(sessionId) {
        let candidates = 0;
        for (const raw of Object.values(snapshot(sessionId))) {
            if (raw !== null && typeof raw === "object" && raw.cleared === undefined) {
                const status = raw.status;
                if (status === "done" || status === "error" || raw.dismissed !== undefined) {
                    candidates += 1;
                }
            }
        }
        if (candidates === 0) {
            Toast.Info("Nothing to clear", "No finished or dismissed entries.");
            return;
        }
        const label = candidates === 1 ? "entry" : "entries";
        const sure = await Dialog.ConfirmAsync({
            title: "Clear progress list?",
            body:
                candidates +
                " finished or dismissed " +
                label +
                " will be hidden. Records stay on disk; running tasks keep showing.",
            confirmLabel: "Clear list",
            destructive: true,
        });
        if (!sure) {
            return;
        }
        const [out, err] = await client.clear({ sessionID: sessionId });
        if (out === undefined) {
            Toast.Error("Clear failed", err);
            return;
        }
        if (!out.ok) {
            Toast.Error("Clear failed", "the progress server declined");
            return;
        }
        Toast.Success("Progress list cleared", out.cleared + " hidden; records kept.");
        await refresh(sessionId);
    }

    /** @param {string} sessionId */
    async function hardClearSession(sessionId) {
        const [stats, statsError] = await client.stats({ sessionID: sessionId });
        if (stats === undefined) {
            Toast.Error("Couldn't read the progress store", statsError);
            return;
        }
        if (stats.entries === 0) {
            Toast.Info("No progress entries for this session");
            return;
        }
        const label = stats.entries === 1 ? "entry" : "entries";
        const sure = await Dialog.ConfirmAsync({
            title: "Permanently delete session progress?",
            body:
                stats.entries +
                " " +
                label +
                " (" +
                tree.bytes(stats.bytes) +
                ") will be removed from the progress store. The mirrored tasklist file is kept. This cannot be undone.",
            confirmLabel: "Delete permanently",
            destructive: true,
        });
        if (!sure) {
            return;
        }
        const [out, err] = await client.hardClearSession({ sessionID: sessionId });
        if (out === undefined) {
            Toast.Error("Delete failed", err);
            return;
        }
        if (!out.ok) {
            Toast.Error("Delete failed", "the progress server declined");
            return;
        }
        const removed = out.removed === 1 ? "entry" : "entries";
        Toast.Success(
            "Session progress deleted",
            out.removed + " " + removed + " removed · " + tree.bytes(out.freedBytes) + " freed."
        );
        await refresh(sessionId);
    }

    // Pick the indicator family. The server keeps it in the OpenCode config; the same choice
    // controls how this panel and the pill draw status.
    async function chooseIndicatorStyle() {
        const current = indicatorStyle.Get();
        const picked = await Dialog.SelectAsync({
            title: "Progress: indicator style",
            body: "How status marks draw in the panel and the pill.",
            value: current,
            options: [
                { value: "dot", label: "● ● ●  Flat dots", description: "Solid status dots (default)" },
                { value: "circles", label: "🟢 🟡 🔴  Emoji circles", description: "Colored emoji status lights" },
                {
                    value: "checkbox",
                    label: "✅ ⏳ ❌  Checkbox emoji",
                    description: "Checklist marks for each status",
                },
            ],
        });
        if (picked === null || picked === undefined) {
            return;
        }
        // The documented result is the option's value; some host builds hand
        // back the option object instead, so accept both.
        const choice =
            typeof picked === "string"
                ? picked
                : typeof picked === "object" && typeof picked.value === "string"
                  ? picked.value
                  : undefined;
        if (choice !== "dot" && choice !== "circles" && choice !== "checkbox") {
            return;
        }
        const [out, err] = await client.setIndicatorStyle({ indicatorStyle: choice });
        if (out === undefined) {
            Toast.Error("Indicator style not saved", err);
            return;
        }
        if (!out.ok) {
            Toast.Error("Indicator style not saved", out.error ?? "the progress server declined");
            return;
        }
        // The runtime choice applies even when the config write is unavailable
        // (a-launch Rune config, read-only config, or an unknown plugin entry).
        const applied = out.indicatorStyle ?? choice;
        indicatorStyle.Set(applied);
        changed.Fire();
        if (!out.ok) {
            Toast.Info(
                "Indicator style",
                applied + " applied for this run; config not updated: " + (out.error ?? "unknown error")
            );
            return;
        }
        Toast.Success("Indicator style", applied + " saved to your config.");
    }

    /** @returns {"default" | "compact" | "ultra-compact"} */
    function theme() {
        const value = treeTheme.Get();
        return value === "compact" || value === "ultra-compact" ? value : "default";
    }

    /**
     * Apply the chosen tree theme now, then persist it through the server.
     * @param {string} next
     */
    async function chooseTheme(next) {
        if (next !== "default" && next !== "compact" && next !== "ultra-compact") {
            return;
        }
        treeTheme.Set(next);
        changed.Fire();
        const [out, err] = await client.setTreeTheme({ theme: next });
        if (out === undefined) {
            Toast.Info("Tree theme", next + " applied for this run; " + (err ?? "not saved"));
            return;
        }
        if (!out.ok) {
            Toast.Info(
                "Tree theme",
                next + " applied for this run; config not updated: " + (out.error ?? "unknown error")
            );
            return;
        }
        Toast.Success("Tree theme", next + " saved to your config.");
    }

    async function pickTreeTheme() {
        const picked = await Dialog.SelectAsync({
            title: "Progress: tree theme",
            body: "How rows draw in the panel.",
            value: theme(),
            options: [
                {
                    value: "default",
                    label: "Default",
                    description: "Progress bar, percentage, and detail",
                },
                {
                    value: "compact",
                    label: "Compact",
                    description: "No bar; percentage and one detail line",
                },
                {
                    value: "ultra-compact",
                    label: "Ultra compact",
                    description: "One line per task; no bar or detail",
                },
            ],
        });
        if (picked === null || picked === undefined) {
            return;
        }
        const value =
            typeof picked === "string"
                ? picked
                : typeof picked === "object" && typeof picked.value === "string"
                  ? picked.value
                  : undefined;
        if (value !== undefined) {
            await chooseTheme(value);
        }
    }

    function openSettings() {
        settingsOpen = true;
        changed.Fire();
    }

    function closeSettings() {
        settingsOpen = false;
        changed.Fire();
    }

    function openPanel() {
        Layout.OpenPanel("progress", { mode: "select" });
    }

    // Electron's two placements, in this half's terms: the summary pill above the composer, or
    // the panel beside it.
    function swapLayout() {
        const nextMode = prefs.Get().mode === "panel" ? "composer" : "panel";
        prefs.Set({ mode: nextMode });
        changed.Fire();
        if (nextMode === "panel") {
            openPanel();
            Toast.Info("Progress layout", "Task tree in the side panel");
        } else {
            Layout.ClosePanel("progress");
            Toast.Info("Progress layout", "Summary above the composer");
        }
    }

    /**
     * @param {(sessionId: string) => any} run
     * @returns {() => any}
     */
    function withSession(run) {
        return () => {
            const sessionId = routedId();
            if (sessionId === null) {
                Toast.Info("Progress", "Open a session first");
                return;
            }
            return run(sessionId);
        };
    }

    // ---------------------------------------------------------------------------------------
    // Rows shared by the panel and the pill
    // ---------------------------------------------------------------------------------------

    /**
     * The row's title, with the subagent prefix Electron's root rows carry.
     * @param {any} node
     * @returns {string}
     */
    function rowTitle(node) {
        if (!node.subagent) {
            return node.title;
        }
        const name = node.subagentName;
        if (name === undefined || name === null || tree.oneLine(name) === "") {
            return "[subagent]: " + node.title;
        }
        return "[subagent " + tree.shorten(tree.oneLine(name), 19) + "]: " + node.title;
    }

    /**
     * @param {string} status
     * @returns {UiNode}
     */
    function indicatorMark(status) {
        const style = indicatorStyle.Get();
        if (style === "dot") {
            return ui.box(DOT, { fill: tree.statusColor(status) });
        }
        return ui.text(tree.glyph(style, status), { size: 12, noWrap: true });
    }

    /**
     * "2 active · 1 pending · 3 done", or "No tasks" when there is nothing to count.
     * @param {{ active: number, pending: number, done: number, dismissed: number }} counts
     * @returns {string}
     */
    function headline(counts) {
        /** @type {string[]} */
        const parts = [];
        if (counts.active > 0) {
            parts.push(counts.active + " active");
        }
        if (counts.pending > 0) {
            parts.push(counts.pending + " pending");
        }
        if (counts.done > 0) {
            parts.push(counts.done + " done");
        }
        if (counts.dismissed > 0) {
            parts.push(counts.dismissed + " dismissed");
        }
        if (parts.length === 0) {
            return "No tasks";
        }
        return parts.join(" · ");
    }

    /**
     * Whether a node's children are hidden: a manual collapse, or "Fold done" on a
     * branch whose whole subtree is terminal and which the user has not expanded.
     * @param {any} node
     * @returns {boolean}
     */
    function isFolded(node) {
        if (collapsed.has(node.key)) {
            return true;
        }
        if (!foldDone.Get() || expanded.has(node.key)) {
            return false;
        }
        return tree.settled(node);
    }

    /**
     * @param {any} node
     */
    function toggleFold(node) {
        if (isFolded(node)) {
            collapsed.delete(node.key);
            expanded.add(node.key);
        } else {
            collapsed.add(node.key);
            expanded.delete(node.key);
        }
        changed.Fire();
    }

    /**
     * The panel's settings tab: a theme selector over the same session.
     * @param {View} view
     * @returns {UiNode}
     */
    function settingsPage(view) {
        return ui.col({ w: "full", h: "full", gap: 8, pad: 10, scrollY: true }, [
            ui.row({ align: "center", gap: 6 }, [
                ui.button({
                    text: "Back",
                    size: "small",
                    variant: "ghost-muted",
                    onPress: view.Handler(closeSettings),
                }),
                ui.text("Progress settings", TITLE),
                ui.spacer(),
            ]),
            ui.col({ w: "full", gap: 6 }, [
                ui.text("Tree theme", ROOT_TITLE),
                ui.text(
                    "Default shows progress bars and details; compact hides bars; ultra shows one line per task.",
                    WEAK
                ),
                ui.select({
                    value: theme(),
                    options: [
                        { value: "default", label: "Default" },
                        { value: "compact", label: "Compact" },
                        { value: "ultra-compact", label: "Ultra compact" },
                    ],
                    onChange: view.Handler((event) => {
                        const value =
                            event && typeof event === "object" ? event.value : event;
                        void chooseTheme(value);
                    }),
                }),
            ]),
        ]);
    }

    /**
     * @param {View} view
     * @param {string} sessionId
     * @param {any} row
     * @param {number} now
     * @param {"default" | "compact" | "ultra-compact"} theme
     * @returns {UiNode}
     */
    function rowNode(view, sessionId, row, now, theme) {
        const node = row.node;
        const folded = isFolded(node);
        const compact = theme !== "default";
        const ultra = theme === "ultra-compact";
        const titleStyle = row.depth === 0 ? ROOT_TITLE : ROW_TITLE;
        const percent = tree.pct(node.progress);
        const hidden = folded ? tree.countDescendants(node) : 0;
        const suffix = compact && !ultra ? tree.compactSuffix(node.progress, hidden) : "";

        /** @type {UiNode[]} */
        const line = [ui.text(rowTitle(node), titleStyle, { grow: 1, minW: 0, wrap: true })];
        if (compact && !ultra) {
            if (suffix !== "") {
                line.push(ui.text(suffix, PERCENT));
            }
        } else if (percent !== null) {
            line.push(ui.text(percent, PERCENT));
        }
        line.push(ui.text(tree.ago(node.updatedAt, now), WEAKER));

        /** @type {UiNode[]} */
        const lines = [ui.row({ align: "center", gap: 6, w: "full", minW: 0 }, line)];
        if (!compact && node.progress !== undefined) {
            lines.push(ui.text(tree.bar(node.progress, 10), BAR, { color: tree.statusColor(node.status) }));
        }
        if (!ultra && node.detail !== undefined && node.detail !== "") {
            lines.push(ui.text(tree.oneLine(node.detail), DETAIL, { w: "full" }));
        }

        /** @type {UiNode[]} */
        const actions = [];
        if (node.children.length > 0) {
            actions.push(
                ui.iconButton({
                    icon: folded ? "chevron-right" : "chevron-down",
                    size: "small",
                    variant: "ghost",
                    label: folded ? "Expand" : "Collapse",
                    help: folded ? "Show the children" : "Hide the children",
                    onPress: view.Handler(() => {
                        toggleFold(node);
                    }),
                })
            );
        }
        actions.push(
            ui.button({
                text: "×",
                size: "small",
                variant: "ghost-muted",
                help: "Dismiss this task",
                onPress: view.Handler(() => {
                    dismissEntry(sessionId, node.key, node.status);
                }),
            })
        );

        return ui.row(
            {
                key: node.key,
                w: "full",
                gap: 6,
                align: "start",
                py: 4,
                pl: 2 + row.depth * 12,
                onPress:
                    node.children.length > 0
                        ? view.Handler(() => {
                              toggleFold(node);
                          })
                        : undefined,
                role: node.children.length > 0 ? "button" : undefined,
                label: node.children.length > 0 ? rowTitle(node) : undefined,
            },
            [
                ui.box({ w: 10, h: 16, center: true }, [indicatorMark(node.status)]),
                ui.col({ gap: 3, grow: 1, minW: 0 }, lines),
                ui.row({ gap: 2, align: "center" }, actions),
            ]
        );
    }

    // ---------------------------------------------------------------------------------------
    // Contributions
    // ---------------------------------------------------------------------------------------

    ctx.AddCommand({
        id: "progress.open",
        title: "Progress: open the panel",
        description: "The session's task trees beside the conversation",
        keywords: "progress tasks tree panel open",
        group: "Progress",
        section: "navigation",
        run: () => {
            Layout.TogglePanel("progress");
        },
    });

    ctx.AddCommand({
        id: "progress.swap-layout",
        title: "Progress: swap layout (composer/panel)",
        description: "Summarize the active tree above the prompt, or show it in the panel",
        keywords: "progress layout composer panel pill move",
        group: "Progress",
        section: "navigation",
        run: () => {
            swapLayout();
        },
    });

    ctx.AddCommand({
        id: "progress.clear",
        title: "Progress: clear list (this session)",
        description: "Hide finished and dismissed entries; records stay on disk",
        keywords: "progress clear soft delete dismiss history",
        group: "Progress",
        section: "session",
        requiresSession: true,
        run: withSession(clearList),
    });

    ctx.AddCommand({
        id: "progress.hard-clear-session",
        title: "Progress: hard clear this session",
        description: "Permanently delete this session's progress entries",
        keywords: "progress hard delete purge session store",
        group: "Progress",
        section: "session",
        requiresSession: true,
        run: withSession(hardClearSession),
    });

    ctx.AddCommand({
        id: "progress.indicator-style",
        title: "Progress: indicator style",
        description: "Swap status indicators: flat dots, emoji circles, or checkbox emoji",
        keywords: "progress indicator status dots emoji circles checkbox",
        group: "Progress",
        section: "general",
        run: () => {
            chooseIndicatorStyle();
        },
    });

    ctx.AddCommand({
        id: "progress.switch-tree-theme",
        title: "Progress: switch tree theme",
        description: "Pick the tree row theme: default, compact, or ultra compact",
        keywords: "progress tree theme compact default rows appearance",
        group: "Progress",
        section: "general",
        run: () => {
            void pickTreeTheme();
        },
    });

    ctx.AddPanel({
        id: "progress",
        title: "Progress",
        description: "The session's task trees, one row per task",
        icon: "checklist",
        order: 110,
        width: 340,
        mobile: { title: "Progress", order: 110, kind: "menu", icon: "checklist" },
        onFocus: (props) => {
            refreshSoon(props.sessionId);
        },
        render: (view, props) => {
            const sessionId = props.sessionId;
            noteWanted(sessionId);
            const version =
                sessionId +
                ":" +
                changed.Version() +
                ":" +
                prefs.Version() +
                ":" +
                foldDone.Version() +
                ":" +
                treeTheme.Version() +
                ":" +
                indicatorStyle.Version();
            return view.Memo("progress-panel", version, () => {
                if (settingsOpen) {
                    return settingsPage(view);
                }
                const entries = snapshot(sessionId);
                const roots = tree.pruned(entries);
                const now = System.Now();
                const failure = failures.get(sessionId);

                /** @type {UiNode[]} */
                const children = [
                    ui.row({ align: "center", gap: 8 }, [
                        ui.text("Progress", TITLE),
                        ui.text(headline(tree.summary(entries)), WEAK),
                        ui.spacer(),
                        ui.button({
                            text: "Settings",
                            size: "small",
                            variant: "ghost-muted",
                            onPress: view.Handler(openSettings),
                        }),
                    ]),
                ];
                if (failure !== undefined) {
                    children.push(ui.text(failure, DANGER));
                }

                const entryCount = Object.keys(entries).length;

                if (roots.length === 0) {
                    let hint = "";
                    if (failure !== undefined) {
                        hint = "Nothing could be read from the progress server.";
                    } else if (!seen.has(sessionId)) {
                        hint = "Reading the progress store…";
                    } else if (entryCount > 0) {
                        hint = "Every task here is dismissed or cleared.";
                    } else {
                        hint = "No tasks yet. An agent's progress calls and the relay's runs appear here.";
                    }
                    children.push(ui.text(hint, HINT));
                } else {
                    for (const row of tree.rows(roots, isFolded)) {
                        children.push(rowNode(view, sessionId, row, now, theme()));
                    }
                }

                // The footer stays while there is anything to act on, including a list that is
                // only dismissed rows: "Clear finished" is how those records leave.
                if (roots.length > 0 || entryCount > 0) {
                    /** @type {UiNode[]} */
                    const footer = [];
                    if (roots.length > 0) {
                        footer.push(
                            ui.button({
                                text: "Fold done",
                                size: "small",
                                variant: "ghost-muted",
                                pressed: foldDone.Get(),
                                onPress: view.Handler(() => {
                                    foldDone.Set(!foldDone.Get());
                                    changed.Fire();
                                }),
                            })
                        );
                        footer.push(
                            ui.button({
                                text: "Dismiss all",
                                size: "small",
                                variant: "ghost",
                                onPress: view.Handler(() => {
                                    dismissAll(sessionId);
                                }),
                            })
                        );
                    }
                    footer.push(
                        ui.button({
                            text: "Clear finished",
                            size: "small",
                            variant: "ghost-muted",
                            onPress: view.Handler(() => {
                                clearList(sessionId);
                            }),
                        })
                    );
                    footer.push(
                        ui.button({
                            text: "Hard clear",
                            size: "small",
                            variant: "ghost-muted",
                            onPress: view.Handler(() => {
                                hardClearSession(sessionId);
                            }),
                        })
                    );
                    children.push(ui.divider({}));
                    children.push(ui.row({ gap: 6, wrap: true, align: "center" }, footer));
                }
                return ui.col({ w: "full", h: "full", gap: 8, pad: 10, scrollY: true }, children);
            });
        },
    });

    ctx.AddComposerPill({
        id: "progress",
        // A plain click opens the side panel. The host's row-menu popover has
        // not been opening reliably in Rune 1.15 builds, and the panel already
        // carries the full tree plus dismiss/clear controls.
        run: () => openPanel(),
        show: (props) => {
            const sessionId = props.sessionId;
            noteWanted(sessionId);
            if (prefs.Get().mode !== "composer") {
                return null;
            }

            const entries = snapshot(sessionId);
            const failure = failures.get(sessionId);
            const roots = tree.pruned(entries);

            if (roots.length === 0) {
                if (failure !== undefined) {
                    return {
                        label: "progress: error",
                        title: failure,
                        icon: "circle-exclamation",
                        tone: "danger",
                    };
                }
                if (!seen.has(sessionId)) {
                    return { label: "progress: loading", title: "Progress", icon: "checklist" };
                }
                return null;
            }

            const active = tree.countActive(roots);
            const top = roots[0];

            let total = 0;
            let counted = 0;
            for (const root of roots) {
                const fraction = root.progress;
                if (fraction !== undefined) {
                    total += fraction;
                    counted += 1;
                }
            }

            // "(2 · 40%) " in front of the title: the counts first, so truncation keeps them.
            const aggregate = counted > 0 ? tree.pct(total / counted) : null;
            let prefix = "";
            if (aggregate !== null) {
                prefix = roots.length > 1 ? "(" + roots.length + " · " + aggregate + ") " : "(" + aggregate + ") ";
            } else if (roots.length > 1) {
                prefix = "(" + roots.length + ") ";
            }
            const topPercent = tree.pct(top.progress);
            let label = prefix + tree.oneLine(rowTitle(top));
            if (active > 0 && topPercent !== null) {
                label = label + " " + topPercent;
            }

            return {
                label,
                icon: "checklist",
                title: headline(tree.summary(entries)),
            };
        },
    });
});
