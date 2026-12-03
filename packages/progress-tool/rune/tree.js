// Progress trees, shaped for a view: text normalization, parent links, rolled-up status and
// progress, dismissal, and the small formatting helpers the panel and the pill share.
//
// Reduced from the Electron half's src/tree.ts: the same entry fields and the same roll-up and
// revival rules, without notes, the task-list mirror, or the theme presets.
//
// Ported from tree.luau. The Luau indexed maps with tables and read them with pairs(); this file
// keeps the same shapes but uses plain objects for entry maps (what the RPC's JSON gives) and
// Map/Set for the keyed lookups and the collapsed set.

/** @typedef {"pending" | "running" | "done" | "error" | "waiting"} Status */

/** A tone a pill or an icon can take.
 * @typedef {"success" | "warning" | "danger" | "accent"} Tone */

/** The entries map the list RPC returns: storage keys to raw entry records.
 * @typedef {Record<string, any>} EntryMap */

/** @typedef {{ status: string, at: number }} Dismissal */

/** One progress entry, normalized for display.
 * @typedef {object} Entry
 * @property {string} key The storage key: a session-scoped key such as ses_abc:build, or a bare id.
 * @property {string} id
 * @property {string} title
 * @property {string} [detail]
 * @property {Status} status
 * @property {number} [progress] 0..1, or absent when the reporter gave no fraction.
 * @property {string} [parentId]
 * @property {number} updatedAt Moved by a child's report; reportedAt is this entry's own last report.
 * @property {number} reportedAt
 * @property {Dismissal} [dismissed]
 * @property {boolean} subagent
 * @property {string} [subagentName]
 */

/** An entry with its subtree, and the status and progress rolled up from it.
 * @typedef {Entry & { children: Node[] }} Node */

/** One line of a rendered tree.
 * @typedef {{ node: Node, depth: number }} Row */

/** @typedef {{ active: number, pending: number, done: number, dismissed: number }} Summary */

/** @type {Record<string, number>} */
const SEVERITY = {
    error: 4,
    running: 3,
    waiting: 2,
    pending: 1,
    done: 0,
};

/** @type {Record<string, boolean>} */
const STATUSES = {
    pending: true,
    running: true,
    done: true,
    error: true,
    waiting: true,
};

const NBSP = "\u00A0";

// Lua's %s is space, tab, newline, vertical tab, form feed and carriage return. JS \s also covers
// NBSP and the Unicode spaces, and this plugin's row titles keep NBSPs for indentation, so the
// helpers spell the class out rather than use \s.
const SPACE = /[ \t\n\v\f\r]/;

/** @param {string} text */
function trim(text) {
    let start = 0;
    while (start < text.length && SPACE.test(text[start])) {
        start += 1;
    }
    if (start === text.length) {
        return "";
    }
    let end = text.length;
    while (end > start && SPACE.test(text[end - 1])) {
        end -= 1;
    }
    return text.slice(start, end);
}

/**
 * Any value as display text. The Luau used tostring(), whose table form ("table: 0x...") was
 * never meant to reach a row, so an object here reads empty instead.
 * @param {any} value
 * @returns {string}
 */
function asText(value) {
    if (value === null || value === undefined) {
        return "";
    }
    if (typeof value === "string") {
        return value;
    }
    if (typeof value === "number" || typeof value === "boolean") {
        return String(value);
    }
    return "";
}

/**
 * Plain text for a display: real newlines out of the escaped and HTML forms state files carry.
 * @param {any} value
 * @returns {string}
 */
function normalize(value) {
    if (value === null || value === undefined) {
        return "";
    }
    let text = asText(value);
    text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    text = text.replace(/\\[Uu]000[ADad]/g, "\n");
    text = text.replace(/\\[Rr]\\[Nn]/g, "\n").replace(/\\[Nn]/g, "\n").replace(/\\[Rr]/g, "\n");
    text = text.replace(/<[Bb][Rr][ \t\n\v\f\r]*\/?>/g, "\n");
    const lines = text.split("\n").map((line) => line.replace(/[ \t]+$/, ""));
    const joined = lines.join("\n").replace(/\n{3,}/g, "\n\n");
    return trim(joined);
}

/**
 * Normalized text collapsed onto one line, for a pill capsule or a compact row.
 * @param {any} value
 * @returns {string}
 */
function oneLine(value) {
    let text = normalize(value);
    text = text.replace(/[ \t\n\v\f\r]*\n[ \t\n\v\f\r]*/g, " ");
    text = text.replace(/[ \t]+/g, " ");
    return trim(text);
}

/**
 * @param {any} value
 * @returns {Status}
 */
function statusOf(value) {
    if (typeof value === "string" && STATUSES[value]) {
        return /** @type {Status} */ (value);
    }
    return "pending";
}

/**
 * @param {any} value
 * @returns {number | undefined}
 */
function numberOf(value) {
    if (typeof value === "number" && value === value) {
        return value;
    }
    return undefined;
}

/**
 * @param {any} value
 * @returns {Dismissal | undefined}
 */
function dismissalOf(value) {
    if (value === null || typeof value !== "object" || typeof value.at !== "number") {
        return undefined;
    }
    return {
        status: typeof value.status === "string" ? value.status : "",
        at: value.at,
    };
}

/**
 * One raw record as an Entry. Null for a cleared tombstone, which no view draws.
 * @param {any} raw
 * @param {string} key
 * @returns {Entry | null}
 */
function entryOf(raw, key) {
    if (raw === null || typeof raw !== "object" || raw.cleared !== undefined) {
        return null;
    }
    let progress = numberOf(raw.progress);
    if (progress !== undefined) {
        progress = Math.min(1, Math.max(0, progress));
    }
    const updatedAt = numberOf(raw.updatedAt) ?? 0;
    const detail = raw.detail !== undefined && raw.detail !== null ? normalize(raw.detail) : undefined;
    const parentId = typeof raw.parentId === "string" && raw.parentId !== "" ? raw.parentId : undefined;
    return {
        key,
        id: typeof raw.id === "string" && raw.id !== "" ? raw.id : key,
        title: normalize(raw.title),
        detail,
        status: statusOf(raw.status),
        progress,
        parentId,
        updatedAt,
        reportedAt: updatedAt,
        dismissed: dismissalOf(raw.dismissed),
        subagent: raw.subagent === true,
        subagentName: typeof raw.subagentName === "string" ? raw.subagentName : undefined,
    };
}

/**
 * The entry map with cleared tombstones and malformed records dropped.
 * @param {EntryMap | null | undefined} entries
 * @returns {Record<string, Entry>}
 */
function collect(entries) {
    /** @type {Record<string, Entry>} */
    const out = {};
    for (const [key, raw] of Object.entries(entries ?? {})) {
        const entry = entryOf(raw, key);
        if (entry !== null) {
            out[key] = entry;
        }
    }
    return out;
}

/**
 * @param {string} status
 * @returns {number}
 */
function severity(status) {
    return SEVERITY[status] ?? 0;
}

/**
 * The forest: roots sorted most-severe first, children under their parent, status and progress
 * rolled up from the children as Electron's buildTree does.
 * @param {Record<string, Entry>} byKey
 * @returns {Node[]}
 */
function build(byKey) {
    /** @type {Map<string, string>} */
    const keyById = new Map();
    for (const [key, entry] of Object.entries(byKey)) {
        if (entry.id !== "" && !keyById.has(entry.id)) {
            keyById.set(entry.id, key);
        }
    }

    /** @type {Map<string, string[]>} */
    const childrenOf = new Map();
    for (const key of Object.keys(byKey)) {
        childrenOf.set(key, []);
    }

    /** @type {string[]} */
    const roots = [];
    for (const [key, entry] of Object.entries(byKey)) {
        const parentId = entry.parentId;
        /** @type {string | null} */
        let parentKey = null;
        if (parentId !== undefined) {
            if (Object.prototype.hasOwnProperty.call(byKey, parentId)) {
                parentKey = parentId;
            } else {
                parentKey = keyById.get(parentId) ?? null;
            }
        }
        if (parentKey !== null && parentKey !== key && childrenOf.has(parentKey)) {
            /** @type {string[]} */ (childrenOf.get(parentKey)).push(key);
        } else {
            roots.push(key);
        }
    }

    /**
     * @param {string} a
     * @param {string} b
     */
    function compare(a, b) {
        const ea = byKey[a];
        const eb = byKey[b];
        const sa = severity(ea.status);
        const sb = severity(eb.status);
        if (sa !== sb) {
            return sa < sb ? 1 : -1;
        }
        if (ea.updatedAt === eb.updatedAt) {
            return 0;
        }
        return eb.updatedAt > ea.updatedAt ? 1 : -1;
    }
    for (const kids of childrenOf.values()) {
        kids.sort(compare);
    }
    // A state file whose parent links form a cycle leaves no root at all. Rather than draw an
    // empty tree, every entry becomes a root: the cycle is broken, nothing is hidden.
    if (roots.length === 0 && Object.keys(byKey).length > 0) {
        for (const key of Object.keys(byKey)) {
            roots.push(key);
        }
    }
    roots.sort(compare);

    /**
     * @param {string} key
     * @param {Set<string>} ancestors
     * @returns {Node}
     */
    function visit(key, ancestors) {
        const entry = byKey[key];
        ancestors.add(key);
        /** @type {Node[]} */
        const children = [];
        for (const childKey of childrenOf.get(key) ?? []) {
            if (!ancestors.has(childKey)) {
                children.push(visit(childKey, ancestors));
            }
        }
        ancestors.delete(key);

        /** @type {Status} */
        let status = entry.status;
        /** @type {number | undefined} */
        let progress = entry.progress;
        let updatedAt = entry.updatedAt;
        if (children.length > 0) {
            let hasError = false;
            let hasRunning = false;
            let hasWaiting = false;
            let hasPending = false;
            let allDone = true;
            let total = 0;
            let counted = 0;
            for (const child of children) {
                const childStatus = child.status;
                if (childStatus === "error") {
                    hasError = true;
                } else if (childStatus === "running") {
                    hasRunning = true;
                } else if (childStatus === "waiting") {
                    hasWaiting = true;
                } else if (childStatus === "pending") {
                    hasPending = true;
                }
                if (childStatus !== "done") {
                    allDone = false;
                }
                if (child.progress !== undefined) {
                    total += child.progress;
                    counted += 1;
                }
                if (child.updatedAt > updatedAt) {
                    updatedAt = child.updatedAt;
                }
            }
            if (hasError || entry.status === "error") {
                status = "error";
            } else if (hasRunning) {
                status = "running";
            } else if (hasWaiting) {
                status = "waiting";
            } else if (hasPending) {
                status = "pending";
            } else if (allDone) {
                status = "done";
            }
            // A failed descendant makes the parent's own fraction stale, so the children's
            // mean wins there. Otherwise an explicit parent fraction stays.
            if (counted > 0 && (progress === undefined || status === "error")) {
                progress = total / counted;
            }
        }
        // "done" is a terminal claim about the whole subtree: never a partial bar.
        if (status === "done") {
            progress = 1;
        }

        return {
            key: entry.key,
            id: entry.id,
            title: entry.title,
            detail: entry.detail,
            status,
            progress,
            parentId: entry.parentId,
            updatedAt,
            reportedAt: entry.reportedAt,
            dismissed: entry.dismissed,
            subagent: entry.subagent,
            subagentName: entry.subagentName,
            children,
        };
    }

    /** @type {Node[]} */
    const out = [];
    for (const key of roots) {
        out.push(visit(key, new Set()));
    }
    return out;
}

/**
 * Whether a dismissed tree stays hidden: a re-report revives it, a non-terminal dismissal
 * revives on any status change, and a done-dismissed tree revives on a descendant failure.
 * @param {Node} node
 * @param {Dismissal} dismissal
 * @returns {boolean}
 */
function isDismissed(node, dismissal) {
    if (node.reportedAt > dismissal.at) {
        return false;
    }
    const terminal = dismissal.status === "done" || dismissal.status === "error";
    if (!terminal || node.status === "error") {
        if (node.status !== dismissal.status) {
            return false;
        }
    }
    return true;
}

/**
 * The forest with dismissed subtrees dropped, rebuilt so parents roll up from what is left.
 * @param {EntryMap | null | undefined} entries
 * @returns {Node[]}
 */
function pruned(entries) {
    const byKey = collect(entries);
    const roots = build(byKey);
    /** @type {Set<string>} */
    const drop = new Set();
    let found = false;

    /** @param {Node} node */
    function markKeys(node) {
        drop.add(node.key);
        for (const child of node.children) {
            markKeys(child);
        }
    }

    /** @param {Node} node */
    function walk(node) {
        const dismissal = node.dismissed;
        if (dismissal !== undefined && isDismissed(node, dismissal)) {
            markKeys(node);
            found = true;
            return;
        }
        for (const child of node.children) {
            walk(child);
        }
    }

    for (const root of roots) {
        walk(root);
    }
    if (!found) {
        return roots;
    }

    /** @type {Record<string, Entry>} */
    const remaining = {};
    for (const [key, entry] of Object.entries(byKey)) {
        if (!drop.has(key)) {
            remaining[key] = entry;
        }
    }
    return build(remaining);
}

/**
 * True when the node and every descendant have a terminal status. A branch with any
 * running, waiting, or pending node stays open.
 * @param {Node} node
 * @returns {boolean}
 */
function settled(node) {
    if (node.status !== "done" && node.status !== "error") {
        return false;
    }
    for (const child of node.children) {
        if (!settled(child)) {
            return false;
        }
    }
    return true;
}

/**
 * Depth-first rows, parents before children. The second argument may be a Set of keys
 * or a predicate; a folded node hides its whole subtree.
 * @param {Node[]} nodes
 * @param {Set<string> | ((node: Node) => boolean) | null} [collapsed]
 * @returns {Row[]}
 */
function rows(nodes, collapsed) {
    /** @type {Row[]} */
    const out = [];
    /**
     * @param {Node} node
     * @param {number} depth
     */
    function visit(node, depth) {
        out.push({ node, depth });
        const folded =
            typeof collapsed === "function"
                ? collapsed(node)
                : collapsed !== null && collapsed !== undefined && collapsed.has(node.key);
        if (folded) {
            return;
        }
        for (const child of node.children) {
            visit(child, depth + 1);
        }
    }
    for (const node of nodes) {
        visit(node, 0);
    }
    return out;
}

/**
 * @param {Node[]} nodes
 * @returns {Node[]}
 */
function flatten(nodes) {
    /** @type {Node[]} */
    const out = [];
    for (const row of rows(nodes, null)) {
        out.push(row.node);
    }
    return out;
}

/**
 * @param {Node[]} nodes
 * @returns {number}
 */
function countActive(nodes) {
    let total = 0;
    for (const node of flatten(nodes)) {
        if (node.status === "running" || node.status === "waiting") {
            total += 1;
        }
    }
    return total;
}

/**
 * @param {Node} node
 * @returns {number}
 */
function countDescendants(node) {
    let total = 0;
    for (const child of node.children) {
        total += 1 + countDescendants(child);
    }
    return total;
}

/**
 * Headline counts over every entry, before a view hides anything.
 * @param {EntryMap | null | undefined} entries
 * @returns {Summary}
 */
function summary(entries) {
    let active = 0;
    let pending = 0;
    let done = 0;
    let dismissed = 0;
    for (const entry of Object.values(collect(entries))) {
        const status = entry.status;
        if (status === "running" || status === "waiting") {
            active += 1;
        } else if (status === "pending") {
            pending += 1;
        } else if (status === "done") {
            done += 1;
        }
        if (entry.dismissed !== undefined) {
            dismissed += 1;
        }
    }
    return { active, pending, done, dismissed };
}

/**
 * @param {string} status
 * @returns {Tone}
 */
function tone(status) {
    if (status === "done") {
        return "success";
    } else if (status === "error") {
        return "danger";
    } else if (status === "waiting") {
        return "warning";
    }
    return "accent";
}

/**
 * The semantic color of a status dot.
 * @param {string} status
 * @returns {"status-success" | "status-danger" | "status-warning" | "icon-weaker" | "accent"}
 */
function statusColor(status) {
    if (status === "done") {
        return "status-success";
    } else if (status === "error") {
        return "status-danger";
    } else if (status === "waiting") {
        return "status-warning";
    } else if (status === "pending") {
        return "icon-weaker";
    }
    return "accent";
}

/**
 * A text status mark, for the emoji indicator styles and for a row that wants a character.
 * @param {string} style
 * @param {string} status
 * @returns {string}
 */
function glyph(style, status) {
    if (style === "circles") {
        if (status === "done") {
            return "🟢";
        } else if (status === "error") {
            return "🔴";
        } else if (status === "waiting") {
            return "🟡";
        } else if (status === "pending") {
            return "⚪";
        }
        return "🔵";
    } else if (style === "checkbox") {
        if (status === "done") {
            return "✅";
        } else if (status === "error") {
            return "❌";
        } else if (status === "waiting") {
            return "⏳";
        } else if (status === "pending") {
            return "⬜";
        }
        return "🔄";
    }
    if (status === "done") {
        return "✓";
    } else if (status === "error") {
        return "✗";
    } else if (status === "waiting") {
        return "◐";
    } else if (status === "pending") {
        return "○";
    }
    return "●";
}

/**
 * "60%" for a fraction, null when the reporter gave none.
 * @param {number | null | undefined} progress
 * @returns {string | null}
 */
function pct(progress) {
    if (progress === null || progress === undefined) {
        return null;
    }
    return Math.round(progress * 100) + "%";
}

/**
 * A block bar, six filled and four empty for 0.6 over ten segments.
 * @param {number | null | undefined} progress
 * @param {number} [segments]
 * @returns {string}
 */
function bar(progress, segments) {
    const count = segments === undefined || segments === null ? 10 : segments;
    const value = progress !== null && progress !== undefined ? Math.min(1, Math.max(0, progress)) : 0;
    const filled = Math.round(value * count);
    return "█".repeat(filled) + "░".repeat(count - filled);
}

/**
 * " · 60% · & 3 more" style suffix for a compact row, "" when neither applies.
 * @param {number | null | undefined} progress
 * @param {number} hidden
 * @returns {string}
 */
function compactSuffix(progress, hidden) {
    /** @type {string[]} */
    const parts = [];
    const percent = pct(progress);
    if (percent !== null) {
        parts.push(percent);
    }
    if (hidden > 0) {
        parts.push("& " + hidden + " more");
    }
    return parts.join(" · ");
}

/**
 * "just now", "42s ago", "5m ago", "2h ago", "3d ago".
 * @param {number} at
 * @param {number} now
 * @returns {string}
 */
function ago(at, now) {
    const delta = Math.max(0, now - at) / 1000;
    if (delta < 10) {
        return "just now";
    } else if (delta < 60) {
        return Math.floor(delta) + "s ago";
    } else if (delta < 3600) {
        return Math.floor(delta / 60) + "m ago";
    } else if (delta < 86400) {
        return Math.floor(delta / 3600) + "h ago";
    }
    return Math.floor(delta / 86400) + "d ago";
}

/**
 * The first limit characters of text with an ellipsis. The Luau cut on a byte boundary
 * because it counted UTF-8 bytes; JavaScript strings are code units, so this counts code points
 * instead and never splits a surrogate pair. For ASCII names the two agree.
 * @param {string} text
 * @param {number} limit
 * @returns {string}
 */
function shorten(text, limit) {
    const chars = Array.from(text);
    if (chars.length <= limit) {
        return text;
    }
    const head = trim(chars.slice(0, Math.max(0, limit)).join(""));
    return head + "…";
}

/**
 * The branch prefix a flattened row's title gets, by depth.
 * @param {number} depth
 * @returns {string}
 */
function indent(depth) {
    if (depth <= 0) {
        return "";
    }
    return NBSP.repeat(depth * 2) + "└─ ";
}

/**
 * "1.4 KiB", "820 B".
 * @param {number} count
 * @returns {string}
 */
function bytes(count) {
    if (count !== count || count <= 0) {
        return "0 B";
    } else if (count < 1024) {
        return count + " B";
    } else if (count < 1024 * 1024) {
        return (count / 1024).toFixed(1) + " KiB";
    }
    return (count / (1024 * 1024)).toFixed(1) + " MiB";
}

module.exports = {
    normalize,
    oneLine,
    statusOf,
    entryOf,
    collect,
    build,
    isDismissed,
    pruned,
    settled,
    rows,
    flatten,
    countActive,
    countDescendants,
    summary,
    tone,
    statusColor,
    glyph,
    pct,
    bar,
    compactSuffix,
    shorten,
    ago,
    indent,
    bytes,
};
