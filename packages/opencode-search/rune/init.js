// Message search: a past session, found by what was said in it, opened at the matching message.
// ⌘⌥P, or /search-messages <words>, or the palette's "Search messages in past sessions".
//
// Rune half of packages/opencode-search. The Electron half is src/gui.tsx, and the search itself
// runs on the server (src/index.ts): this half only asks it through the `jakedowns.search` RPC,
// with the method, input and output src/rpc.ts defines.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const search = require("./search");

/** @typedef {import("./search").Hit} Hit */
/** @typedef {"idle" | "loading" | "done" | "error"} Status */

// The RPC src/rpc.ts defines: its id, and the one method that answers a query.
const RPC = "jakedowns.search";
const METHOD = "search";
// How long typing pauses before the query is sent, as DEBOUNCE_MS in src/gui.tsx.
const DEBOUNCE_S = 0.14;
// How often, and how many times, the timeline is asked to scroll before giving up quietly.
const REVEAL_TRIES = 40;
const REVEAL_WAIT_S = 0.05;

/** @type {UiTextProps} */
const HINT = Object.freeze({ size: 11.5, color: "text-weak" });
/** @type {UiTextProps} */
const META = Object.freeze({ size: 11.5, color: "text-weak", noWrap: true });
/** @type {UiTextProps} */
const TITLE = Object.freeze({
    size: 13,
    weight: "semibold",
    truncate: true,
    noWrap: true,
    grow: 1,
    minW: 0,
});
/** @type {UiTextProps} */
const SNIPPET = Object.freeze({
    size: 12,
    color: "text-weak",
    truncate: true,
    noWrap: true,
});
/** @type {UiBoxProps} */
const ROW = Object.freeze({
    w: "full",
    h: 52,
    px: 8,
    gap: 8,
    align: "center",
    radius: 4,
    role: "button",
    hover: "surface-hover",
});

/**
 * @param {any} err
 * @returns {string}
 */
function describe(err) {
    return err instanceof Error ? err.message : String(err);
}

/**
 * A value's keys, for a log line: an object's own keys or a plain description of the value.
 * @param {any} value
 * @returns {string}
 */
function keys(value) {
    if (value === null || typeof value !== "object") {
        return typeof value;
    }
    return Object.keys(value).join(",") || "(empty)";
}

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Servers = ctx.GetService("Servers");
    const Tabs = ctx.GetService("Tabs");
    const Timeline = ctx.GetService("Timeline");
    const Dialog = ctx.GetService("Dialog");
    const Toast = ctx.GetService("Toast");

    const changed = ctx.CreateSignal();
    // The one query field: made once, so a reopen keeps what was typed (and a hot reload keeps it).
    const queryField = ctx.CreateEditor("");

    /** @type {Hit[]} */
    let hits = [];
    // 0-based row index, as `renderRow` and the list's `scrollToIndex` count.
    let active = 0;
    let failure = "";
    /** @type {Status} */
    let status = "idle";
    // The server the current rows came from, so a hit opens on the server that knows it.
    /** @type {string | null} */
    let searchedOn = null;
    // Bumps with every new set of rows: the list's key, so a new answer starts at the top.
    let generation = 0;
    // The pending debounce, and which attempt is current: an older answer never wins.
    /** @type {TaskHandle | null} */
    let timer = null;
    let attempt = 0;

    /**
     * @param {number} count
     * @returns {string}
     */
    function statusNote(count) {
        if (status === "loading") {
            return count === 0 ? "Searching…" : `${count} session(s) so far`;
        }
        if (status === "done") {
            return count === 0 ? "Nothing for this." : `${count} session(s)`;
        }
        if (status === "idle") {
            return "Type the words you remember.";
        }
        return failure;
    }

    /**
     * The RPC call itself, with the host's promise wrapped so a rejection reads as `ok: false`.
     * @param {string} text
     * @param {string | null} server
     * @returns {Promise<{ ok: boolean, answer: ServerResponse | null, error: string }>}
     */
    async function ask(text, server) {
        /** @type {ServerRequestOptions | undefined} */
        const options = server !== null ? { server: server } : undefined;
        try {
            const answer = await Server.RpcAsync(RPC, METHOD, { query: text }, options);
            return { ok: true, answer: answer, error: "" };
        } catch (err) {
            const message = describe(err);
            console.warn(`[search] RPC ${RPC}/${METHOD} failed: ${message}`);
            return { ok: false, answer: null, error: message };
        }
    }

    // One query. The rows stay on screen while it is in flight, as the Electron dialog's do.
    /**
     * @param {number} mine
     * @param {string} text
     */
    async function fetchHits(mine, text) {
        const server = Servers.Current();
        const answer = await ask(text, server);
        if (mine !== attempt) {
            return;
        }
        if (!answer.ok || answer.answer === null) {
            status = "error";
            failure = answer.ok ? "The server sent no answer." : answer.error;
            console.warn("[search] no usable answer:", failure);
            hits = [];
            active = 0;
            searchedOn = null;
            generation += 1;
            changed.Fire();
            return;
        }
        const response = answer.answer;
        if (!response.ok) {
            status = "error";
            failure = search.failure(response);
            console.warn("[search] server refused the query:", response.status, failure);
            hits = [];
            active = 0;
            searchedOn = null;
            generation += 1;
            changed.Fire();
            return;
        }
        hits = search.decode(response.json);
        if (hits.length === 0) {
            // An empty answer is the one failure with no error attached: say what came back,
            // so a shape mismatch (an envelope this build does not unwrap) is visible.
            console.warn(
                "[search] no hits for",
                JSON.stringify(text),
                "— body keys:",
                keys(response.json),
                "output keys:",
                keys(search.payload(response.json))
            );
        } else {
            console.debug(`[search] ${hits.length} hit(s) for ${JSON.stringify(text)}`);
        }
        active = 0;
        status = "done";
        searchedOn = server;
        generation += 1;
        changed.Fire();
    }

    /**
     * @param {string} text
     * @param {boolean} keep
     */
    function queue(text, keep) {
        attempt += 1;
        const mine = attempt;
        if (timer !== null) {
            task.cancel(timer);
            timer = null;
        }
        failure = "";
        if (text === "") {
            hits = [];
            active = 0;
            status = "idle";
            searchedOn = null;
            generation += 1;
            changed.Fire();
            return;
        }
        status = "loading";
        if (!keep) {
            hits = [];
            active = 0;
            generation += 1;
        }
        changed.Fire();
        timer = task.delay(DEBOUNCE_S, () => {
            timer = null;
            void fetchHits(mine, text);
        });
    }

    /**
     * @param {number} step
     */
    function move(step) {
        const count = hits.length;
        if (count === 0) {
            return;
        }
        active = Math.max(0, Math.min(count - 1, active + step));
        changed.Fire();
    }

    /**
     * Open the picked hit. Rune has Timeline.ScrollToMessage, so the Electron half's
     * `#message-<id>` deep link and DOM outline poke are replaced by one call that pages the
     * history, clears the sticky header and pulses the message.
     * @param {Hit | null} hit
     */
    function open(hit) {
        /** @type {Hit | undefined} */
        const picked = hit !== null ? hit : hits[active];
        if (picked === undefined) {
            return;
        }
        const server = searchedOn;
        Dialog.Close();
        task.spawn(async () => {
            /** @type {TabOpenSpec} */
            const spec = { sessionId: picked.sessionID, focus: true };
            if (server !== null) {
                spec.server = server;
            }
            const tabId = Tabs.Open(spec);
            if (tabId == null) {
                Toast.Info("Search", "That session's tab would not open.");
                return;
            }
            const messageID = picked.messageID;
            if (messageID == null) {
                return;
            }
            // The tab has to be routed and its timeline mounted, which takes a frame or two.
            for (let tries = 0; tries < REVEAL_TRIES; tries += 1) {
                if (Timeline.ScrollToMessage(picked.sessionID, messageID, { highlight: true })) {
                    return;
                }
                await task.wait(REVEAL_WAIT_S);
            }
        });
    }

    /**
     * @param {View} view
     * @param {Hit} hit
     * @param {boolean} selected
     * @returns {UiNode}
     */
    function rowFor(view, hit, selected) {
        let meta = hit.when;
        if (hit.category !== "" && meta !== "") {
            meta = `${hit.category} · ${meta}`;
        } else if (meta === "") {
            meta = hit.category;
        }
        /** @type {UiNode[]} */
        const head = [ui.text(hit.title, TITLE)];
        if (meta !== "") {
            head.push(ui.text(meta, META));
        }
        /** @type {UiNode[]} */
        const lines = [ui.row({ w: "full", align: "center", gap: 8, minW: 0 }, head)];
        if (hit.snippet !== "") {
            lines.push(ui.text(hit.snippet, SNIPPET));
        }
        /** @type {UiBoxProps} */
        const props = { key: hit.sessionID, label: hit.title };
        if (selected) {
            props.fill = "surface-selected";
        }
        props.onPress = view.Handler(() => {
            open(hit);
        });
        return ui.row(ROW, props, [ui.col({ gap: 2, grow: 1, minW: 0 }, lines)]);
    }

    // Typing asks again after a pause; the arrows move the highlight, Enter opens.
    queryField.Changed.Connect(() => {
        if (!Dialog.IsOpen("search")) {
            return;
        }
        queue(search.trim(queryField.Text()), true);
    });

    queryField.KeyPressed.Connect((key) => {
        if (key === "ArrowDown") {
            move(1);
        } else if (key === "ArrowUp") {
            move(-1);
        }
    });

    ctx.AddDialog({
        id: "search",
        title: "Search messages",
        size: "large",
        layer: "standard",
        render: (view) => {
            const version = `${changed.Version()}:${generation}`;
            return view.Memo("search-dialog", version, () => {
                /** @type {UiNode[]} */
                const nodes = [
                    ui.field({
                        key: "query",
                        editor: queryField,
                        label: "Words you remember",
                        placeholder: "bridge proposal",
                        icon: "magnifying-glass",
                        // Enter is `onSubmit`; the arrows come through the editor's `KeyPressed` so
                        // the highlight can move without leaving the field. Escape stays the host's.
                        keys: ["ArrowUp", "ArrowDown"],
                        onSubmit: view.Handler(() => {
                            open(null);
                        }),
                    }),
                ];

                if (status === "error") {
                    nodes.push(
                        ui.text(`Couldn't search: ${failure}`, {
                            size: 12,
                            color: "status-danger",
                            role: "status",
                        })
                    );
                } else {
                    nodes.push(ui.text(statusNote(hits.length), HINT));
                }

                nodes.push(
                    ui.virtualList({
                        // A new answer is a new list, so it starts at its best hit.
                        key: `hits-${generation}`,
                        w: "full",
                        grow: 1,
                        minH: 120,
                        count: hits.length,
                        estimatedRowHeight: 52,
                        version: changed.Version(),
                        scrollToIndex: hits.length > 0 ? active : undefined,
                        rowKey: (index) => {
                            const hit = hits[index];
                            return hit != null ? hit.sessionID : `row-${index}`;
                        },
                        renderRow: (index) => {
                            const hit = hits[index];
                            if (hit == null) {
                                return ui.box({ key: `row-${index}`, h: 1 });
                            }
                            return rowFor(view, hit, index === active);
                        },
                    })
                );

                nodes.push(ui.text("↑ ↓ to move · Enter to open · Esc to close", HINT));
                return ui.col({ w: "full", h: "full", gap: 10 }, nodes);
            });
        },
        onDismiss: () => {
            attempt += 1;
            if (timer !== null) {
                task.cancel(timer);
                timer = null;
            }
        },
    });

    ctx.AddCommand({
        id: "search.messages",
        title: "Search messages in past sessions",
        description: "Find a session by what was said in it",
        keywords: "find grep transcript history recall",
        group: "Search",
        section: "session",
        bind: "mod+alt+p",
        slash: { name: "search-messages", arguments: true },
        featured: true,
        run: (input) => {
            const typed = typeof input === "string" ? search.trim(input) : "";
            queryField.SetText(typed);
            Dialog.Open("search");
            queue(typed, false);
        },
    });
});
