// Nudges: the gate's telemetry for the session in front — its state as chips, the counts the
// gate keeps, and the recent decisions, newest first.
//
// Rune half of packages/nudge-opencode. The Electron half is src/gui.tsx; both read the same
// server RPC (id "opencode-nudge", method "nudgeTelemetry") and draw the same fields. The
// panel polls in a task, never in a render, and fires a signal so the memo rebuilds.
//
// What this half leaves out: the mute / purge / test / clear-log buttons, because their RPC
// methods change state this read-only panel does not own. The README says what else differs.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

/** @typedef {{ severity: string, source: string, text: string, at: number }} Standing */
/**
 * @typedef {{
 *   engine: string,
 *   mutedUntil: number,
 *   standing: Standing | null,
 *   fires: number,
 *   lastReminderAt: number,
 *   lastProgressAt: number,
 *   gapMs: number,
 *   graceMs: number,
 *   capPerSession: number,
 *   health: any,
 *   usage: any[],
 *   graceByType: Record<string, number>,
 *   graceWindows: Record<string, number>,
 *   logBytes: number,
 *   events: any[],
 *   counts: Record<string, number>,
 *   at: number
 * }} Snapshot
 */
/** @typedef {{ data: Snapshot | null, error: string, delayed: boolean, loading: boolean }} CacheEntry */
/** @typedef {{ label: string, tone: string, help: string }} Chip */
/** @typedef {{ key: string, value: number }} Count */

const RPC_ID = "opencode-nudge";
const RPC_METHOD = "nudgeTelemetry";
const LIMIT = 60;
const POLL_SECONDS = 15;
const REQUEST_TIMEOUT = 8;

// Props many nodes share, frozen: the host decodes a frozen object once and copies the node.
const WEAK = Object.freeze({ size: 12, color: "text-weak" });
const TINY = Object.freeze({ size: 11, color: "text-weaker" });
const CAPTION = Object.freeze({ size: 11, color: "text-faint" });
const MONO = Object.freeze({ size: 11, color: "text-weak" });
const EVENT_NAME = Object.freeze({ size: 11, weight: "semibold" });
const EVENT_SUMMARY = Object.freeze({ size: 11, color: "text-weak", grow: 1, truncate: true });
const EVENT_BODY = Object.freeze({ size: 11, color: "text-weak", wrap: true });

/** @type {Record<string, SemanticToken>} */
const TONE = {
    success: "status-success",
    warning: "status-warning",
    danger: "status-danger",
    accent: "status-info",
};

/** @type {Record<string, boolean>} */
const INBOUND = {
    transition: true,
    compliance: true,
    "nudge-touch": true,
    "nudge-clear": true,
    "nudge-reset": true,
    "nudge-mute": true,
    "nudge-unmute": true,
    subagent: true,
};

/** @type {Record<string, boolean>} */
const OUTBOUND = {
    nudge: true,
    reminder: true,
    strict: true,
    "wall-clock": true,
    "idle-reminder": true,
    "relay-hint": true,
    "say-nudge": true,
    unhinged: true,
    "custom-nudge": true,
};

/**
 * @param {any} value
 * @returns {number}
 */
function num(value) {
    return typeof value === "number" ? value : 0;
}

/**
 * @param {any} value
 * @returns {string}
 */
function textOf(value) {
    return typeof value === "string" ? value : "";
}

/**
 * @param {any} value
 * @returns {Record<string, number>}
 */
function mapOf(value) {
    if (typeof value !== "object" || value === null) {
        return {};
    }
    return /** @type {Record<string, number>} */ (value);
}

/**
 * @param {any} value
 * @returns {any[]}
 */
function listOf(value) {
    return Array.isArray(value) ? value : [];
}

/**
 * A thrown value as one line, as Lua's tostring gave it.
 * @param {any} failure
 * @returns {string}
 */
function failureText(failure) {
    if (failure instanceof Error && failure.message !== "") {
        return failure.message;
    }
    return String(failure);
}

/**
 * @param {number} bytes
 * @returns {string}
 */
function formatBytes(bytes) {
    if (bytes <= 0) {
        return "0 B";
    }
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} KiB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

// An ISO-8601 timestamp as Unix milliseconds, without a date library.
// Days-from-civil after Howard Hinnant's algorithm.
/**
 * @param {string} text
 * @returns {number | null}
 */
function isoMs(text) {
    const match = text.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/);
    if (match === null) {
        return null;
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);
    const shifted = year - (month <= 2 ? 1 : 0);
    const era = Math.floor(shifted / 400);
    const yoe = shifted - era * 400;
    const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
    const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    const days = era * 146097 + doe - 719468;
    return ((days * 24 + hour) * 60 + minute) * 60000 + second * 1000;
}

// An event's timestamp: epoch milliseconds, or an ISO string from the log.
/**
 * @param {any} event
 * @returns {number | null}
 */
function eventMs(event) {
    if (typeof event !== "object" || event === null) {
        return null;
    }
    const ts = event.ts;
    if (typeof ts === "number") {
        return ts;
    } else if (typeof ts === "string") {
        return isoMs(ts);
    }
    const at = event.at;
    if (typeof at === "number") {
        return at;
    }
    return null;
}

/**
 * @param {number} ms
 * @param {number} now
 * @returns {string}
 */
function ageLabel(ms, now) {
    const seconds = Math.max(0, Math.floor((now - ms) / 1000));
    if (seconds < 60) {
        return `${seconds}s`;
    } else if (seconds < 3600) {
        return `${Math.floor(seconds / 60)}m`;
    } else if (seconds < 86400) {
        return `${Math.floor(seconds / 3600)}h`;
    }
    return `${Math.floor(seconds / 86400)}d`;
}

/**
 * @param {number} ms
 * @returns {string}
 */
function shortDuration(ms) {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    if (seconds < 60) {
        return `${seconds}s`;
    }
    const minutes = Math.ceil(seconds / 60);
    if (minutes < 60) {
        return `${minutes}m`;
    }
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest > 0 ? `${hours}h ${rest}m` : `${hours}h`;
}

/**
 * @param {number} ms
 * @returns {string}
 */
function shortMs(ms) {
    if (ms <= 0) {
        return "—";
    } else if (ms < 1000) {
        return `${Math.round(ms)}ms`;
    }
    return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * @param {string} severity
 * @returns {string}
 */
function severityTone(severity) {
    if (severity === "block") {
        return "danger";
    } else if (severity === "warn") {
        return "warning";
    }
    return "accent";
}

/**
 * @param {any} source
 * @param {number} limit
 * @returns {Count[]}
 */
function topCounts(source, limit) {
    /** @type {Count[]} */
    const rows = [];
    if (typeof source === "object" && source !== null) {
        for (const [key, value] of Object.entries(source)) {
            if (typeof value === "number") {
                rows.push({ key: key, value: value });
            }
        }
    }
    rows.sort((a, b) => {
        if (a.value === b.value) {
            return a.key < b.key ? -1 : 1;
        }
        return b.value - a.value;
    });
    return rows.slice(0, Math.min(limit, rows.length));
}

/**
 * @param {Count[]} rows
 * @returns {string}
 */
function joinCounts(rows) {
    /** @type {string[]} */
    const parts = [];
    for (const row of rows) {
        parts.push(`${row.key} ${row.value}`);
    }
    if (parts.length === 0) {
        return "—";
    }
    return parts.join(" · ");
}

/**
 * @param {any} event
 * @returns {string}
 */
function eventSubagent(event) {
    if (typeof event !== "object" || event === null) {
        return "";
    }
    const named = event.subagent;
    if (typeof named === "string" && named !== "") {
        return named;
    }
    const id = textOf(event.id);
    const stripped = id.slice(id.lastIndexOf(":") + 1);
    if (stripped.slice(0, 9) === "subagent-") {
        return "subagent";
    }
    return "";
}

/**
 * @param {any} event
 * @returns {string}
 */
function eventDirection(event) {
    const name = textOf(event.event);
    if (INBOUND[name]) {
        return "in";
    } else if (OUTBOUND[name]) {
        return "out";
    }
    return "";
}

/**
 * @param {string} text
 * @param {number} limit
 * @returns {string}
 */
function clip(text, limit) {
    if (text.length > limit) {
        return text.slice(0, limit - 1) + "…";
    }
    return text;
}

// One line of what a gate decision carried, in the Electron panel's order.
/**
 * @param {any} event
 * @returns {string}
 */
function eventSummary(event) {
    if (typeof event !== "object" || event === null) {
        return "";
    }
    /** @type {string[]} */
    const parts = [];
    let producer = textOf(event.producer);
    if (producer === "") {
        producer = textOf(event.source);
    }
    if (producer !== "") {
        parts.push(producer);
    }
    const id = textOf(event.id);
    if (id !== "") {
        const tail = id.slice(id.lastIndexOf(":") + 1);
        parts.push(clip(tail, 28));
    }
    if (typeof event.to === "string" && event.to !== "") {
        const rawFrom = event.transitionFrom !== undefined ? event.transitionFrom : event.from;
        const from = typeof rawFrom === "string" && rawFrom !== "" ? rawFrom : "new";
        const count =
            typeof event.transitionCount === "number" && event.transitionCount > 1
                ? ` ×${event.transitionCount}`
                : "";
        parts.push(`${from} → ${event.to}${count}`);
    }
    const action = textOf(event.action);
    if (action !== "") {
        parts.push(action);
    }
    if (typeof event.count === "number") {
        parts.push(`#${event.count}`);
    }
    const severity = textOf(event.severity);
    if (severity !== "") {
        parts.push(severity);
    }
    const delivery = textOf(event.delivery);
    if (delivery !== "") {
        parts.push(delivery);
    }
    const reason = textOf(event.reason);
    if (reason !== "") {
        parts.push(reason);
    }
    if (typeof event.suppressed === "string") {
        parts.push(`suppressed: ${event.suppressed}`);
    }
    if (event.deduped === true) {
        parts.push("deduped");
    }
    if (typeof event.minutes === "number") {
        parts.push(`${event.minutes}m`);
    }
    const agent = textOf(event.agent);
    if (agent !== "") {
        parts.push(agent);
    }
    const tool = textOf(event.tool);
    if (tool !== "") {
        parts.push(tool);
    }
    const description = textOf(event.description);
    if (description !== "") {
        parts.push(clip(description, 80));
    }
    return parts.join(" · ");
}

/**
 * @param {any} event
 * @returns {string}
 */
function eventText(event) {
    if (typeof event !== "object" || event === null) {
        return "";
    }
    return clip(textOf(event.text), 240);
}

// Fold repeated status transitions into one row with a count, as the Electron panel does.
/**
 * @param {any[]} events
 * @param {boolean} showTransitions
 * @returns {any[]}
 */
function feedRows(events, showTransitions) {
    /** @type {any[]} */
    const rows = [];
    for (const event of events) {
        if (typeof event !== "object" || event === null) {
            continue;
        }
        if (event.event === "transition") {
            if (showTransitions) {
                const previous = rows[rows.length - 1];
                if (previous !== undefined && previous.event === "transition" && previous.id === event.id) {
                    previous.transitionCount = (previous.transitionCount || 1) + 1;
                    previous.transitionFrom = typeof event.from === "string" ? event.from : "new";
                } else {
                    const copy = { ...event };
                    copy.transitionCount = 1;
                    copy.transitionFrom = typeof event.from === "string" ? event.from : "new";
                    rows.push(copy);
                }
            }
        } else {
            rows.push(event);
        }
    }
    return rows;
}

/**
 * @param {any} value
 * @returns {Standing | null}
 */
function standingOf(value) {
    if (typeof value !== "object" || value === null) {
        return null;
    }
    const body = textOf(value.text);
    if (body === "") {
        return null;
    }
    return {
        severity: typeof value.severity === "string" ? value.severity : "info",
        source: textOf(value.source),
        text: body,
        at: num(value.at),
    };
}

/**
 * @param {any} raw
 * @param {number} now
 * @returns {Snapshot}
 */
function snapshotOf(raw, now) {
    return {
        engine: typeof raw.engine === "string" ? raw.engine : "shared",
        mutedUntil: num(raw.mutedUntil),
        standing: standingOf(raw.standing),
        fires: num(raw.fires),
        lastReminderAt: num(raw.lastReminderAt),
        lastProgressAt: num(raw.lastProgressAt),
        gapMs: num(raw.gapMs),
        graceMs: num(raw.graceMs),
        capPerSession: num(raw.capPerSession),
        health: typeof raw.health === "object" && raw.health !== null ? raw.health : {},
        usage: listOf(raw.usage),
        graceByType: mapOf(raw.graceByType),
        graceWindows: mapOf(raw.graceWindows),
        logBytes: num(raw.logBytes),
        events: listOf(raw.events),
        counts: mapOf(raw.counts),
        at: now,
    };
}

// The gate state as chips: mute, standing reminder, grace windows, gap and cap.
// Falls back to one "listening" chip when none applies.
/**
 * @param {Snapshot} data
 * @param {number} now
 * @returns {Chip[]}
 */
function stateChips(data, now) {
    /** @type {Chip[]} */
    const chips = [];
    if (data.mutedUntil > now) {
        chips.push({
            label: `muted • ${shortDuration(data.mutedUntil - now)} remaining`,
            tone: "warning",
            help: "Non-block reminders are muted; block reminders still fire",
        });
    }
    const standing = data.standing;
    if (standing !== null && standing.at > 0) {
        chips.push({
            label: `nudged • ${shortDuration(now - standing.at)} ago`,
            tone: severityTone(standing.severity),
            help: `Standing ${standing.severity} reminder from ${standing.source}`,
        });
    }
    if (data.graceMs > 0) {
        /** @type {string[]} */
        const order = ["say", "progress.tree", "progress.stale"];
        /** @type {Record<string, boolean>} */
        const known = { say: true, "progress.tree": true, "progress.stale": true };
        /** @type {string[]} */
        const extra = [];
        for (const [key, count] of Object.entries(data.graceByType)) {
            if (typeof key === "string" && count > 0 && !known[key]) {
                extra.push(key);
            }
        }
        extra.sort();
        for (const key of extra) {
            order.push(key);
            known[key] = true;
        }
        for (const key of order) {
            const at = data.graceWindows[key] || 0;
            if (at > 0) {
                const elapsed = now - at;
                if (elapsed >= 0 && elapsed < data.graceMs) {
                    const skipped = data.graceByType[key] || 0;
                    const word = skipped === 1 ? "nudge" : "nudges";
                    chips.push({
                        label: `grace ${key} • ${shortDuration(data.graceMs - elapsed)} left`,
                        tone: "success",
                        help: `${skipped} ${word} skipped for ${key} during this grace window`,
                    });
                }
            }
        }
    }
    if (data.gapMs > 0 && data.lastReminderAt > 0) {
        const elapsed = now - data.lastReminderAt;
        if (elapsed >= 0 && elapsed < data.gapMs) {
            chips.push({
                label: `gap • ${shortDuration(data.gapMs - elapsed)} left`,
                tone: "accent",
                help: "Global gap since the last reminder; non-block reminders wait",
            });
        }
    }
    if (data.capPerSession > 0 && data.fires >= data.capPerSession) {
        chips.push({
            label: `capped • ${data.fires}/${data.capPerSession}`,
            tone: "danger",
            help: "Per-stretch fire cap reached until the next progress write",
        });
    }
    if (chips.length === 0) {
        chips.push({
            label: "listening",
            tone: "success",
            help: "No mute, standing nudge, grace, gap, or cap",
        });
    }
    return chips;
}

/**
 * @param {string} tool
 * @returns {string}
 */
function usageLabel(tool) {
    if (tool === "say") {
        return "notes";
    } else if (tool === "progress") {
        return "updates";
    } else if (tool === "relay") {
        return "runs";
    }
    return "uses";
}

/**
 * @param {Chip} chip
 * @returns {UiNode}
 */
function chipNode(chip) {
    const ink = TONE[chip.tone] || "border-weak";
    return ui.box(
        { px: 5, py: 1, radius: 4, border: ink, color: ink, help: chip.help },
        [ui.text(chip.label, { size: 11 })]
    );
}

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Layout = ctx.GetService("Layout");
    const System = ctx.GetService("System");

    /** @type {Record<string, CacheEntry | undefined>} */
    const cache = {};
    /** @type {Record<string, number | undefined>} */
    const attention = {};
    /** @type {Record<string, number | undefined>} */
    const seenAt = {};
    let showTransitions = false;
    const changed = ctx.CreateSignal();
    let running = true;

    ctx.Disposing.Connect(() => {
        running = false;
    });

    /**
     * @param {string} sessionId
     * @returns {CacheEntry}
     */
    function entryFor(sessionId) {
        let entry = cache[sessionId];
        if (entry === undefined) {
            entry = { data: null, error: "", delayed: false, loading: false };
            cache[sessionId] = entry;
        }
        return entry;
    }

    // Counts warn/block deliveries that landed since this panel was last looked at, for the
    // tab title. A poll writes it; onFocus clears it, as the Electron panel's badge does.
    /**
     * @param {string} sessionId
     * @param {Snapshot} data
     */
    function noteAttention(sessionId, data) {
        let since = seenAt[sessionId];
        if (since === undefined) {
            since = System.Now();
        }
        seenAt[sessionId] = since;
        let newest = 0;
        let fresh = 0;
        for (const event of data.events) {
            if (typeof event === "object" && event !== null) {
                const severity = event.severity;
                const delivery = event.delivery;
                if ((severity === "warn" || severity === "block") && typeof delivery === "string" && delivery !== "") {
                    const at = eventMs(event);
                    if (at !== null && at > since) {
                        fresh += 1;
                        if (at > newest) {
                            newest = at;
                        }
                    }
                }
            }
        }
        if (fresh > 0) {
            seenAt[sessionId] = Math.max(since, newest);
            attention[sessionId] = Math.min(99, (attention[sessionId] || 0) + fresh);
        }
    }

    /**
     * @param {string} sessionId
     */
    function refresh(sessionId) {
        const entry = entryFor(sessionId);
        if (entry.loading) {
            return;
        }
        entry.loading = true;
        task.spawn(async () => {
            let finished = false;
            /**
             * @param {() => void} run
             */
            function finish(run) {
                if (finished) {
                    return;
                }
                finished = true;
                entry.loading = false;
                run();
                changed.Fire();
            }

            // A slow RPC is a stall, not a broken panel: keep the last snapshot and say so.
            task.delay(REQUEST_TIMEOUT, () => {
                finish(() => {
                    entry.delayed = true;
                });
            });

            /** @type {any} */
            let result;
            try {
                result = await Server.RpcAsync(RPC_ID, RPC_METHOD, { sessionID: sessionId, limit: LIMIT });
            } catch (failure) {
                finish(() => {
                    entry.error = failureText(failure);
                    entry.delayed = false;
                });
                return;
            }

            const response = result;
            if (typeof response !== "object" || response === null) {
                finish(() => {
                    entry.error = "nudgeTelemetry returned nothing";
                    entry.delayed = false;
                });
                return;
            }
            if (!response.ok) {
                let reason = textOf(response.error);
                if (reason === "") {
                    reason = `request failed (status ${num(response.status)})`;
                }
                finish(() => {
                    entry.error = reason;
                    entry.delayed = false;
                });
                return;
            }

            const raw = response.json;
            if (typeof raw !== "object" || raw === null) {
                finish(() => {
                    entry.error = `nudgeTelemetry returned no JSON (status ${num(response.status)})`;
                    entry.delayed = false;
                });
                return;
            }
            // The host may hand back the method's output directly or wrapped.
            let body = raw;
            if (typeof body.output === "object" && body.output !== null) {
                body = body.output;
            } else if (
                typeof body.data === "object" &&
                body.data !== null &&
                typeof body.data.output === "object" &&
                body.data.output !== null
            ) {
                body = body.data.output;
            }
            if (typeof body.engine !== "string" && !Array.isArray(body.events) && (typeof body.counts !== "object" || body.counts === null)) {
                finish(() => {
                    entry.error = "nudgeTelemetry returned an unexpected payload";
                    entry.delayed = false;
                });
                return;
            }

            finish(() => {
                const data = snapshotOf(body, System.Now());
                entry.data = data;
                entry.error = "";
                entry.delayed = false;
                noteAttention(sessionId, data);
            });
        });
    }

    task.spawn(async () => {
        while (running) {
            const routed = Sessions.Routed();
            if (routed !== null) {
                refresh(routed.id);
            }
            await task.wait(POLL_SECONDS);
        }
    });

    // A routed change re-reads at once, instead of waiting for the next tick.
    Sessions.RoutedChanged.Connect((session) => {
        if (session !== undefined) {
            refresh(session.id);
        }
    });

    ctx.AddCommand({
        id: "open",
        title: "Nudges: open the gate telemetry",
        description: "Nudge fires, gate decisions, and mute state",
        keywords: "nudges nudge gate telemetry reminders mute fires",
        group: "Nudges",
        section: "navigation",
        order: 140,
        bind: "mod+shift+n",
        requiresSession: true,
        run: () => {
            Layout.TogglePanel("main");
        },
    });


    ctx.AddPanel({
        id: "main",
        title: "Nudges",
        description: "Nudge fires, gate decisions, and mute state",
        icon: "status",
        order: 140,
        width: 360,
        mobile: { title: "Nudges", order: 140, kind: "menu", icon: "status" },
        tabTitle: (sessionId) => {
            changed.Version();
            const count = attention[sessionId] || 0;
            if (count > 0) {
                return `Nudges · ${count}`;
            }
            return "Nudges";
        },
        onFocus: (props) => {
            // Looking at the tab means the warnings in it are seen; the next poll counts
            // only what lands from now on. A focus also refreshes a stale snapshot at once.
            seenAt[props.sessionId] = System.Now();
            if ((attention[props.sessionId] || 0) > 0) {
                attention[props.sessionId] = 0;
                changed.Fire();
            }
            refresh(props.sessionId);
        },
        render: (view, props) => {
            const version = `${changed.Version()}:${props.sessionId}:${showTransitions}`;
            return view.Memo("nudges", version, () => {
                const sessionId = props.sessionId;
                const entry = cache[sessionId];
                const data = entry ? entry.data : null;
                const errorText = entry ? entry.error : "";
                const delayed = entry ? entry.delayed : false;
                const now = System.Now();
                /** @type {UiNode[]} */
                const children = [];

                // Header: the engine, the fire counts, and unread warn/block deliveries.
                const delayedNote = delayed ? " · delayed" : "";
                /** @type {UiNode[]} */
                const header = [
                    ui.text(data ? data.engine : "loading", WEAK),
                    ui.text(
                        data
                            ? `${data.fires} fires · ${data.counts.nudge || 0} logged${delayedNote}`
                            : "reading telemetry",
                        TINY,
                        {
                            grow: 1,
                            truncate: true,
                            help: data
                                ? `${data.fires} adapter fires this process · ${formatBytes(data.logBytes)} of log`
                                : undefined,
                        }
                    ),
                ];
                const unread = attention[sessionId] || 0;
                if (unread > 0) {
                    const word = unread === 1 ? "nudge" : "nudges";
                    header.push(
                        chipNode({
                            label: `${unread} new`,
                            tone: "warning",
                            help: `${unread} new warn/block ${word} since this panel was last focused`,
                        })
                    );
                }
                children.push(ui.row({ align: "center", gap: 8, w: "full" }, header));
                children.push(ui.divider({}));

                if (data === null) {
                    children.push(
                        ui.text(
                            errorText !== "" ? "No snapshot yet. The gate did not answer." : "Reading the gate's telemetry…",
                            WEAK
                        )
                    );
                } else {
                    // The gate's state, one chip each.
                    /** @type {UiNode[]} */
                    const chips = [];
                    for (const chip of stateChips(data, now)) {
                        chips.push(chipNode(chip));
                    }
                    children.push(ui.row({ gap: 4, wrap: true, w: "full" }, chips));

                    // What the log window counts, and how the gate is doing.
                    const health = data.health;
                    const compliance = health.compliance;
                    const samples = typeof compliance === "object" && compliance !== null ? num(compliance.samples) : 0;
                    const median = typeof compliance === "object" && compliance !== null ? num(compliance.medianMs) : 0;
                    const complianceNote = samples === 0 ? "" : ` · compliance ${shortMs(median)} median`;
                    children.push(
                        ui.col({ gap: 2, w: "full" }, [
                            ui.text(`counts ${joinCounts(topCounts(data.counts, 6))}`, MONO),
                            ui.text(`fires ${joinCounts(topCounts(health.bySource, 5))}`, {
                                size: 11,
                                color: "text-weak",
                                truncate: true,
                                help: "Applied reminders by producer in the current log window",
                            }),
                            ui.text(`rejects ${joinCounts(topCounts(health.rejects, 5))}${complianceNote}`, {
                                size: 11,
                                color: "text-weak",
                                truncate: true,
                                help: "Suppressed attempts by reason, and how long the agent took to comply",
                            }),
                        ])
                    );

                    // Nudges that landed, beside the agent's use of the tools they ask for.
                    if (data.usage.length > 0) {
                        /** @type {UiNode[]} */
                        const usageChildren = [ui.text("nudges → agent usage", CAPTION)];
                        for (const row of data.usage) {
                            if (typeof row === "object" && row !== null) {
                                const tool = textOf(row.tool);
                                const nudges = num(row.nudges);
                                const attempts = num(row.attempts);
                                const skipped = Math.max(0, attempts - nudges);
                                const uses = row.uses;
                                const used = typeof uses === "number" ? `${uses} ${usageLabel(tool)}` : "—";
                                const skippedNote = skipped === 0 ? "" : ` · ${skipped} skipped`;
                                const reasons = joinCounts(topCounts(row.suppressed, 5));
                                usageChildren.push(
                                    ui.row({ gap: 6, w: "full", align: "center" }, [
                                        ui.text(tool, TINY, { minW: 56, truncate: true }),
                                        ui.text(`${nudges} → ${used}${skippedNote}`, {
                                            size: 11,
                                            color: "text-weak",
                                            grow: 1,
                                            truncate: true,
                                            help: reasons === "—" ? undefined : `skipped ${reasons}`,
                                        }),
                                    ])
                                );
                            }
                        }
                        children.push(ui.col({ gap: 2, w: "full" }, usageChildren));
                    }

                    // Transitions are noisy: hidden by default, as in the Electron panel.
                    children.push(
                        ui.row({ gap: 4, w: "full" }, [
                            ui.button({
                                key: "transitions",
                                text: showTransitions ? "Hide transitions" : "Show transitions",
                                size: "small",
                                variant: "ghost",
                                help: showTransitions
                                    ? "Hide transition rows"
                                    : "Show transition rows (hidden by default)",
                                onPress: view.Handler(() => {
                                    showTransitions = !showTransitions;
                                    changed.Fire();
                                }),
                            }),
                            ui.button({
                                key: "refresh",
                                text: "Refresh",
                                size: "small",
                                variant: "ghost-muted",
                                disabled: entry !== undefined && entry.loading,
                                help: "Reads the gate's telemetry now; the panel also polls every 15 s",
                                onPress: view.Handler(() => {
                                    refresh(sessionId);
                                }),
                            }),
                        ])
                    );
                }

                if (errorText !== "") {
                    /** @type {UiNode[]} */
                    const failure = [
                        ui.text(errorText, { size: 11, color: "status-danger", grow: 1, wrap: true }),
                    ];
                    if (data !== null) {
                        failure.push(
                            ui.button({
                                key: "retry",
                                text: "Retry",
                                size: "small",
                                variant: "ghost",
                                onPress: view.Handler(() => {
                                    refresh(sessionId);
                                }),
                            })
                        );
                    }
                    children.push(ui.row({ gap: 6, align: "center", w: "full" }, failure));
                }

                const standing = data ? data.standing : null;
                if (standing !== null && standing.at > 0) {
                    const ink = TONE[severityTone(standing.severity)] || "status-info";
                    children.push(
                        ui.row(
                            {
                                gap: 8,
                                align: "stretch",
                                w: "full",
                                pad: 6,
                                radius: 6,
                                fill: "surface-1",
                            },
                            [
                                ui.box({ w: 3, radius: 2, fill: ink }),
                                ui.col({ gap: 3, grow: 1, minW: 0 }, [
                                    ui.row({ gap: 6, align: "center" }, [
                                        ui.text(standing.severity !== "" ? standing.severity : "reminder", {
                                            size: 11,
                                            weight: "semibold",
                                            color: ink,
                                        }),
                                        ui.text(standing.source, TINY, { grow: 1, truncate: true }),
                                        ui.text(ageLabel(standing.at, now) + " ago", CAPTION),
                                    ]),
                                    ui.text(standing.text, { size: 12, wrap: true }),
                                ]),
                            ]
                        )
                    );
                }

                if (data !== null) {
                    children.push(ui.text("Shared adapter · recent gate decisions", CAPTION));
                    const rows = feedRows(data.events, showTransitions);
                    if (rows.length === 0) {
                        children.push(ui.text("No nudge events for this session yet", WEAK));
                    } else {
                        for (const [index, event] of rows.entries()) {
                            if (typeof event !== "object" || event === null) {
                                continue;
                            }
                            const name = textOf(event.event);
                            /** @type {UiNode[]} */
                            const first = [];
                            const sub = eventSubagent(event);
                            if (sub !== "") {
                                const subLabel = sub === "subagent" ? "[sub]" : `[sub ${clip(sub, 13)}]`;
                                first.push(
                                    ui.text(subLabel, {
                                        size: 11,
                                        weight: "bold",
                                        color: "avatar-purple",
                                        help: `Subagent: ${sub}`,
                                    })
                                );
                            }
                            const direction = eventDirection(event);
                            if (direction !== "") {
                                first.push(
                                    ui.text(`[${direction}]`, {
                                        size: 11,
                                        weight: "bold",
                                        color: direction === "in" ? "status-info" : "status-warning",
                                        help:
                                            direction === "in"
                                                ? "Inbound: an agent wrote progress or used the nudge tool"
                                                : "Outbound: a reminder or gate decision aimed at the agent",
                                    })
                                );
                            }
                            const summary = eventSummary(event);
                            first.push(
                                ui.text(name !== "" ? name : "event", EVENT_NAME, {
                                    color: TONE[severityTone(textOf(event.severity))] || "text-base",
                                })
                            );
                            first.push(
                                ui.text(
                                    summary,
                                    textOf(event.id) !== ""
                                        ? {
                                              size: 11,
                                              color: "text-weak",
                                              grow: 1,
                                              truncate: true,
                                              help: summary,
                                          }
                                        : EVENT_SUMMARY
                                )
                            );
                            const at = eventMs(event);
                            if (at !== null) {
                                first.push(ui.text(ageLabel(at, now), CAPTION));
                            }
                            /** @type {UiNode[]} */
                            const rowChildren = [ui.row({ gap: 6, align: "center", w: "full" }, first)];
                            const body = eventText(event);
                            if (body !== "") {
                                rowChildren.push(ui.text(body, EVENT_BODY));
                            }
                            children.push(
                                ui.col({ key: `event-${index}`, gap: 2, py: 5, w: "full" }, rowChildren)
                            );
                            children.push(ui.divider({}));
                        }
                    }
                }

                return ui.col({ w: "full", h: "full", gap: 8, pad: 10, scrollY: true }, children);
            });
        },
    });
});