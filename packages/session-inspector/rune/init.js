// Capabilities: for the routed session, what the agent can actually do.
//
// Three answers, one panel:
//   - the verdict for representative paths and commands, with the rule that decided each one
//     and where that rule came from;
//   - the agent's fully merged, ordered rule array, which is the resolution;
//   - the project's saved approvals, and which subagents end up with more than the agent that
//     can launch them.
//
// Rune half of packages/session-inspector. The Electron half is src/gui.tsx + src/collect.ts,
// and the permission arithmetic is a line-by-line port of src/rules.ts in rules.js.
//
// Read-only: it never writes a permission, and never asks a model anything.
//
// The data comes from the session's own server, so no port is hardcoded:
//   GET /api/agent                         -> { location, data: [{ id, mode, permissions }] }
//   GET /api/config                        -> [{ type: "document", path?, info: { permissions?, policies?, agents? } }]
//   GET /api/permission/saved?projectID=   -> { data: [{ id, projectID, action, resource, time }] }
//   GET /api/permission/session?sessionID  -> pending requests, which are session-scoped

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const rules = require("./rules");

/** @typedef {import("./rules").DocRules} DocRules */
/** @typedef {import("./rules").Escalation} Escalation */
/** @typedef {import("./rules").Policy} Policy */
/** @typedef {import("./rules").ProbeVerdict} ProbeVerdict */
/** @typedef {import("./rules").Rule} Rule */
/** @typedef {import("./rules").RuleSet} RuleSet */
/** @typedef {import("./rules").SessionRule} SessionRule */

const POLL_SECONDS = 20;
const INITIAL_RULES = 14;

/** @typedef {{ id: string, mode: string, hidden: boolean, rules: Rule[] }} AgentRow */
/** @typedef {{ id: string, action: string, resource: string, created: number, updated: number, flags: string[] }} SavedRow */
/** @typedef {{ id: string, mode: string, hidden: boolean, ruleCount: number, escalations: Escalation[] }} SubagentRow */
/**
 * TypeScript: interface Inspection in src/collect.ts, minus the fields only the Electron client
 * can fill (it reads the session's own rules off client.session.get).
 * @typedef {object} Inspection
 * @property {string} sessionID
 * @property {string} directory
 * @property {string | null} projectID
 * @property {string} agentID
 * @property {string} agentMode
 * @property {number} sessionRuleCount
 * @property {SessionRule[]} rules
 * @property {ProbeVerdict[]} verdicts
 * @property {SavedRow[]} saved
 * @property {SubagentRow[]} subagents
 * @property {number} pending
 * @property {"http" | "unavailable"} surface
 * @property {string[]} notes
 * @property {number} at
 */

/** @type {UiTextProps} */
const WEAK = Object.freeze({ size: 11.5, color: "text-weak" });
/** @type {UiTextProps} */
const MUTED = Object.freeze({ size: 12, color: "text-weak" });
/** @type {UiTextProps} */
const SECTION = Object.freeze({ size: 12, weight: "semibold" });
/** @type {UiTextProps} */
const NOTE = Object.freeze({ size: 11, color: "text-weak" });
/** @type {UiTextProps} */
const EFFECT = Object.freeze({ size: 10.5, weight: "semibold" });

/** @type {Record<string, string>} */
const ORIGIN_LABEL = {
    policy: "FLOOR",
    saved: "SAVED",
    session: "SESSION",
    agent: "AGENT",
    config: "CONFIG",
    builtin: "BUILT-IN",
    default: "DEFAULT",
};

/**
 * @param {import("./rules").Origin} origin
 * @returns {string}
 */
function originLabel(origin) {
    return ORIGIN_LABEL[origin] ?? origin.toUpperCase();
}

/**
 * @param {import("./rules").Effect} effect
 * @returns {Color}
 */
function effectColor(effect) {
    if (effect === "allow") {
        return "status-success";
    }
    if (effect === "deny") {
        return "status-danger";
    }
    return "status-warning";
}

/**
 * @param {import("./rules").Origin} origin
 * @returns {string}
 */
function originDetail(origin) {
    if (origin === "agent") {
        return "agents.<id>.permissions";
    } else if (origin === "config") {
        return "a config document's permissions";
    } else if (origin === "session") {
        return "a rule set on this session";
    } else if (origin === "saved") {
        return "a saved approval";
    } else if (origin === "policy") {
        return "a policy";
    } else if (origin === "default") {
        return "no rule matched";
    }
    return "built-in or agent .md rules";
}

/**
 * The last path segment, for a config path that is too long to print whole.
 * @param {string} value
 * @returns {string}
 */
function tail(value) {
    const clean = value.replace(/[\\/]+$/, "");
    const cut = clean.lastIndexOf("/");
    if (cut >= 0 && cut < clean.length - 1) {
        return clean.slice(cut + 1);
    }
    return clean;
}

/**
 * A JSON object, or null. Luau's `type(value) == "table"`, where a decoded array is a table too.
 * @param {any} value
 * @returns {Record<string, any> | null}
 */
function obj(value) {
    if (value !== null && typeof value === "object") {
        return value;
    }
    return null;
}

/**
 * @param {any} value
 * @returns {any[]}
 */
function arr(value) {
    return Array.isArray(value) ? value : [];
}

/**
 * @param {any} value
 * @returns {string | null}
 */
function str(value) {
    if (typeof value === "string" && value !== "") {
        return value;
    }
    return null;
}

/**
 * @param {any} value
 * @returns {number | null}
 */
function num(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
        return value;
    }
    return null;
}

/**
 * `{ data: [...] }`, `{ location, data: [...] }` and a bare array all read the same.
 * @param {any} value
 * @returns {any[]}
 */
function listOf(value) {
    if (Array.isArray(value)) {
        return value;
    }
    const item = obj(value);
    if (item !== null && Array.isArray(item.data)) {
        return item.data;
    }
    return [];
}

/**
 * @param {any} value
 * @returns {import("./rules").Effect}
 */
function parseEffect(value) {
    if (value === "allow" || value === "deny") {
        return value;
    }
    return "ask";
}

/**
 * @param {any} value
 * @returns {Rule[]}
 */
function parseRules(value) {
    /** @type {Rule[]} */
    const out = [];
    for (const raw of arr(value)) {
        const item = obj(raw);
        if (item !== null) {
            const action = str(item.action);
            const resource = str(item.resource);
            if (action !== null && resource !== null) {
                out.push({
                    action: action,
                    resource: resource,
                    effect: parseEffect(item.effect),
                });
            }
        }
    }
    return out;
}

/**
 * @param {any} value
 * @returns {Policy[]}
 */
function parsePolicyRules(value) {
    /** @type {Policy[]} */
    const out = [];
    for (const raw of arr(value)) {
        const item = obj(raw);
        if (item !== null) {
            const action = str(item.action);
            const resource = str(item.resource);
            if (action !== null && resource !== null) {
                out.push({
                    action: action,
                    resource: resource,
                    effect: item.effect === "allow" ? "allow" : "deny",
                    message: str(item.message),
                });
            }
        }
    }
    return out;
}

/**
 * @param {any} value
 * @returns {AgentRow[]}
 */
function normalizeAgents(value) {
    /** @type {AgentRow[]} */
    const out = [];
    for (const raw of listOf(value)) {
        const item = obj(raw);
        if (item !== null) {
            const id = str(item.id);
            if (id !== null) {
                out.push({
                    id: id,
                    mode: str(item.mode) ?? "primary",
                    hidden: item.hidden === true,
                    rules: parseRules(item.permissions),
                });
            }
        }
    }
    return out;
}

/**
 * Config documents in load order, with the rules and policies each one contributes.
 * TypeScript: readConfig(raw) in src/collect.ts
 * @param {any} raw
 * @returns {{ docs: DocRules[], policies: Policy[] }} Luau returned both values; one object here.
 */
function readConfig(raw) {
    /** @type {DocRules[]} */
    const docs = [];
    /** @type {Policy[][]} */
    const perDocument = [];
    for (const entry of listOf(raw)) {
        const item = obj(entry);
        const info = item !== null ? obj(item.info) : null;
        if (item !== null && info !== null) {
            /** @type {Record<string, Rule[]>} */
            const agents = {};
            const configured = obj(info.agents);
            if (configured !== null) {
                for (const [id, agent] of Object.entries(configured)) {
                    const agentRow = obj(agent);
                    agents[id] = agentRow !== null ? parseRules(agentRow.permissions) : [];
                }
            }
            docs.push({
                path: str(item.path),
                shared: parseRules(info.permissions),
                agents: agents,
            });
            perDocument.push(parsePolicyRules(info.policies));
        }
    }
    // The server reverses the documents so the earliest-loaded policy wins a findLast.
    /** @type {Policy[]} */
    const policies = [];
    for (let index = perDocument.length - 1; index >= 0; index -= 1) {
        for (const policy of perDocument[index]) {
            policies.push(policy);
        }
    }
    return { docs: docs, policies: policies };
}

/**
 * @param {Record<string, any>} item
 * @returns {[number, number]} created, updated
 */
function timestamp(item) {
    const time = obj(item.time);
    let created = 0;
    let rawCreated = time !== null ? num(time.created) : null;
    if (rawCreated === null) {
        rawCreated = num(item.created);
    }
    if (rawCreated !== null) {
        created = rawCreated;
    }
    let updated = created;
    if (time !== null) {
        const rawUpdated = num(time.updated);
        if (rawUpdated !== null) {
            updated = rawUpdated;
        }
    }
    return [created, updated];
}

/**
 * @param {any} raw
 * @returns {SavedRow[]}
 */
function readSaved(raw) {
    /** @type {SavedRow[]} */
    const out = [];
    for (const entry of listOf(raw)) {
        const item = obj(entry);
        if (item !== null) {
            const id = str(item.id);
            const action = str(item.action);
            if (id !== null && action !== null) {
                const resource = str(item.resource) ?? "";
                const [created, updated] = timestamp(item);
                out.push({
                    id: id,
                    action: action,
                    resource: resource,
                    created: created,
                    updated: updated,
                    flags: rules.riskFlags(action, resource),
                });
            }
        }
    }
    out.sort((left, right) => right.created - left.created);
    return out;
}

/**
 * Oldest first, which is the order the server appends them in.
 * @param {SavedRow[]} rows
 * @returns {Rule[]}
 */
function savedRules(rows) {
    /** @type {Rule[]} */
    const out = [];
    for (let index = rows.length - 1; index >= 0; index -= 1) {
        const row = rows[index];
        out.push({ action: row.action, resource: row.resource, effect: "allow" });
    }
    return out;
}

/**
 * @param {number} at
 * @param {number} now
 * @param {I18nService} i18n
 * @returns {string}
 */
function relativeAge(at, now, i18n) {
    if (at === 0) {
        return "unknown";
    }
    const elapsed = Math.max(0, now - at);
    if (elapsed < 45000) {
        return "just now";
    } else if (elapsed < 3600000) {
        return String(Math.max(1, Math.floor(elapsed / 60000))) + "m ago";
    } else if (elapsed < 86400000) {
        return String(Math.floor(elapsed / 3600000)) + "h ago";
    } else if (elapsed < 604800000) {
        return String(Math.floor(elapsed / 86400000)) + "d ago";
    }
    return i18n.Date(at, "monthDayYear");
}

/**
 * @param {ProbeVerdict} item
 * @returns {UiNode}
 */
function verdictRow(item) {
    const verdict = item.verdict;
    let description = verdict.rule.action + " · " + verdict.rule.resource;
    if (verdict.path != null) {
        description = description + " · " + tail(verdict.path);
    }
    description = description + " · " + verdict.detail;
    return ui.settingsRow(
        {
            id: "verdict-" + item.probe.id,
            title: item.probe.label,
            description: description,
        },
        ui.row({ gap: 6, align: "center" }, [
            ui.text(verdict.effect, EFFECT, { color: effectColor(verdict.effect) }),
            ui.badge({ text: originLabel(verdict.origin) }),
        ])
    );
}

/**
 * @param {SessionRule} row
 * @returns {UiNode}
 */
function ruleRow(row) {
    let note = originDetail(row.origin);
    if (row.path != null) {
        note = note + " · " + tail(row.path);
    }
    if (row.duplicate) {
        note = "duplicate · " + note;
    }
    return ui.settingsRow(
        {
            id: "rule-" + String(row.index),
            title: String(row.index) + ". " + row.rule.action + " · " + row.rule.resource,
            description: note,
        },
        ui.row({ gap: 6, align: "center" }, [
            ui.text(row.rule.effect, EFFECT, { color: effectColor(row.rule.effect) }),
            ui.badge({ text: originLabel(row.origin) }),
        ])
    );
}

/**
 * @param {SavedRow} row
 * @param {number} now
 * @param {I18nService} i18n
 * @returns {UiNode}
 */
function savedRow(row, now, i18n) {
    let note = relativeAge(row.created, now, i18n);
    if (row.flags.length > 0) {
        note = note + " · " + row.flags.join(" · ");
    }
    /** @type {UiNode | undefined} */
    let control = undefined;
    if (row.flags.length > 0) {
        control = ui.badge({ text: "BROAD" });
    }
    return ui.settingsRow(
        {
            id: "saved-" + row.id,
            title: row.action + " · " + row.resource,
            description: note,
        },
        control
    );
}

/**
 * @param {SubagentRow} row
 * @returns {UiNode}
 */
function subagentRow(row) {
    let note = row.mode + " · ";
    if (row.escalations.length === 0) {
        note = note + "same or stricter";
    } else {
        /** @type {string[]} */
        const labels = [];
        for (let index = 0; index < row.escalations.length; index += 1) {
            if (index < 3) {
                labels.push(row.escalations[index].label);
            }
        }
        note = note + labels.join(", ");
        if (row.escalations.length > 3) {
            note = note + " +" + String(row.escalations.length - 3);
        }
    }
    /** @type {UiNode | undefined} */
    let control = undefined;
    if (row.escalations.length > 0) {
        control = ui.badge({ text: String(row.escalations.length) + " looser" });
    }
    return ui.settingsRow({ id: "subagent-" + row.id, title: row.id, description: note }, control);
}

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Layout = ctx.GetService("Layout");
    const App = ctx.GetService("App");
    const System = ctx.GetService("System");
    const I18n = ctx.GetService("I18n");
    const Toast = ctx.GetService("Toast");

    const changed = ctx.CreateSignal();
    /** @type {Inspection | null} */
    let state = null;
    /** @type {string | null} */
    let failure = null;
    let loading = false;
    let showAll = false;
    /** @type {string} */
    let openSection = "";

    /**
     * One collapsible main section. Every section starts closed and opening one
     * closes the last, the same accordion the Electron panel uses. Only this
     * header has onPress, so pressing a row inside never collapses it.
     * @param {View} view
     * @param {string} key
     * @param {string} title
     * @param {string | null} [note]
     * @returns {UiNode}
     */
    function section(view, key, title, note) {
        const open = openSection === key;
        /** @type {UiNode[]} */
        const children = [
            ui.text(open ? "▾" : "▸", { size: 10, color: "text-weak" }),
            ui.text(title, SECTION),
        ];
        if (note != null) {
            children.push(ui.text(note, NOTE));
        }
        // Luau's side region accepted `align = "baseline"`; contract 1.15's UiAlign has no
        // baseline, so the title and its note centre on each other.
        return ui.box(
            {
                key: "section-" + key,
                role: "button",
                focusable: true,
                label: title,
                hover: "surface-hover",
                radius: 6,
                pad: 4,
                mt: 8,
                mb: 1,
                cursor: "pointer",
                onPress: view.Handler(() => {
                    openSection = open ? "" : key;
                    changed.Fire();
                }),
            },
            [ui.row({ align: "center", gap: 6 }, children)]
        );
    }

    let running = true;

    ctx.Disposing.Connect(() => {
        running = false;
    });

    /**
     * One GET, decoded. Luau returned `json, error`; a 2-tuple here.
     * @param {string} path
     * @returns {Promise<[any, string | null]>}
     */
    async function getJson(path) {
        const response = await Server.RequestAsync("GET", path);
        if (!response.ok) {
            // Lua's `a or b` falls through only on nil/false, which `??` matches: "" stays "".
            return [null, response.error ?? "HTTP " + String(response.status)];
        }
        return [response.json, null];
    }

    // The server takes the workspace as a query parameter; RequestAsync takes a whole path,
    // query string included.
    /**
     * @param {string} base
     * @param {string} directory
     * @returns {string}
     */
    function located(base, directory) {
        return base + "?location%5Bdirectory%5D=" + Server.EncodeUri(directory);
    }

    async function load() {
        const session = Sessions.Routed();
        if (session == null) {
            state = null;
            failure = null;
            changed.Fire();
            return;
        }

        const sessionID = session.id;
        const directory = session.directory;
        const preferred = session.agent;
        const projectID = session.projectId;
        /** @type {string[]} */
        const notes = [];

        const [agentRaw, agentError] = await getJson(located("/api/agent", directory));
        if (agentError !== null) {
            notes.push("Could not read /api/agent: " + agentError);
        }
        const [configRaw, configError] = await getJson(located("/api/config", directory));
        if (configError !== null) {
            notes.push("Could not read /api/config: " + configError);
        }

        /** @type {SavedRow[]} */
        let savedRows = [];
        /** @type {"http" | "unavailable"} */
        let surface = "unavailable";
        if (projectID == null) {
            notes.push("No project id for this session, so saved approvals could not be asked for.");
        } else {
            const [savedRaw, savedError] = await getJson(
                "/api/permission/saved?projectID=" + Server.EncodeUri(projectID)
            );
            if (savedError !== null) {
                notes.push("Could not read saved approvals: " + savedError);
            } else {
                savedRows = readSaved(savedRaw);
                surface = "http";
            }
        }

        // Luau `local pendingRaw = getJson(...)` kept only the first value.
        const [pendingRaw] = await getJson("/api/permission/session?sessionID=" + Server.EncodeUri(sessionID));
        const pendingCount = listOf(pendingRaw).length;

        // The window may have routed another session while those requests were in flight.
        const routed = Sessions.Routed();
        if (routed == null || routed.id !== sessionID) {
            return;
        }

        const agents = normalizeAgents(agentRaw);
        if (agentError !== null && agentRaw == null) {
            failure = "Could not read /api/agent: " + agentError;
            changed.Fire();
            return;
        }
        const config = readConfig(configRaw);
        const docs = config.docs;
        const policies = config.policies;

        /** @type {AgentRow | null} */
        let current = null;
        for (const agent of agents) {
            if (agent.id === preferred) {
                current = agent;
                break;
            }
        }
        if (current === null && agents.length > 0) {
            current = agents[0];
        }

        let agentID = "build";
        if (current !== null) {
            agentID = current.id;
        } else if (preferred != null) {
            agentID = preferred;
        }

        // The server's own fallback for an agent it cannot resolve is deny-everything.
        /** @type {Rule[]} */
        const configured = [];
        if (current !== null) {
            for (const rule of current.rules) {
                configured.push(rule);
            }
        } else {
            configured.push({ action: "*", resource: "*", effect: "deny" });
        }
        if (current === null) {
            notes.push("The server listed no agents for this location, so the rule list is empty.");
        }

        /** @type {RuleSet} */
        const set = {
            agentID: agentID,
            configured: configured,
            // This half does not read GET /api/session/{id}, so it has no session-level rules
            // to append; the Electron half does.
            sessionRules: 0,
            saved: savedRules(savedRows),
            policies: policies,
            docs: docs,
            caseInsensitivePaths: App.Platform === "macos",
        };

        const probes = rules.buildProbes(directory, rules.homeOf(directory));
        const verdictList = rules.verdicts(probes, set);

        /** @type {SubagentRow[]} */
        const subagents = [];
        for (const agent of agents) {
            if (agent.id !== agentID && (agent.mode === "subagent" || agent.mode === "all")) {
                /** @type {RuleSet} */
                const child = {
                    agentID: agent.id,
                    configured: agent.rules,
                    sessionRules: 0,
                    saved: set.saved,
                    policies: set.policies,
                    docs: set.docs,
                    caseInsensitivePaths: set.caseInsensitivePaths,
                };
                subagents.push({
                    id: agent.id,
                    mode: agent.mode,
                    hidden: agent.hidden,
                    ruleCount: agent.rules.length,
                    escalations: rules.escalations(probes, set, child),
                });
            }
        }
        subagents.sort((left, right) => {
            if (left.escalations.length !== right.escalations.length) {
                return right.escalations.length - left.escalations.length;
            }
            return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
        });

        let mode = "unknown";
        if (current !== null) {
            mode = current.mode;
        }

        state = {
            sessionID: sessionID,
            directory: directory,
            projectID: projectID ?? null,
            agentID: agentID,
            agentMode: mode,
            sessionRuleCount: 0,
            rules: rules.ruleRows(set),
            verdicts: verdictList,
            saved: savedRows,
            subagents: subagents,
            pending: pendingCount,
            surface: surface,
            notes: notes,
            at: System.Now(),
        };
        failure = null;
        changed.Fire();
    }

    async function refresh() {
        if (loading) {
            return;
        }
        loading = true;
        changed.Fire();
        // RequestAsync answers with ok = false rather than raising, but one unexpected error
        // must not stop every later poll: the Luau `pcall` becomes try/catch around the await.
        try {
            await load();
        } catch (problem) {
            failure = String(problem);
        }
        loading = false;
        changed.Fire();
    }

    // Fetch on open and on a timer, never in a render: RequestAsync is async, a render is not.
    task.spawn(async () => {
        while (running) {
            const session = Sessions.Routed();
            if (session != null) {
                let stale = true;
                const shown = state;
                if (shown != null) {
                    stale = shown.sessionID !== session.id;
                }
                if (stale || Layout.PanelState("main", session.id) !== "closed") {
                    task.spawn(refresh);
                }
            }
            await task.wait(POLL_SECONDS);
        }
    });

    Sessions.RoutedChanged.Connect(() => {
        showAll = false;
        task.spawn(refresh);
    });

    function open() {
        if (Sessions.Routed() == null) {
            Toast.Info("Capabilities", "Open a session first");
            return;
        }
        Layout.TogglePanel("main");
        task.spawn(refresh);
    }

    ctx.AddCommand({
        id: "open",
        title: "Capabilities: inspect permissions",
        description: "What this session can read, write and run, and which rule decides it",
        keywords: "capabilities permissions rules saved approvals security inspect",
        group: "Capabilities",
        section: "navigation",
        bind: "mod+shift+k",
        run: open,
    });


    ctx.AddPanel({
        id: "main",
        title: "Capabilities",
        description: "What this session can read, write and run",
        icon: "shield",
        order: 130,
        width: 380,
        render: (view, props) => {
            const version = `${changed.Version()}:${props.sessionId}:${showAll}:${loading}`;
            return view.Memo("capabilities", version, () => {
                const inspection = state;
                /** @type {UiNode[]} */
                const children = [];

                let agentLabel = "…";
                let counts = "";
                if (inspection !== null) {
                    agentLabel = inspection.agentID;
                    counts = String(inspection.rules.length) + " rules";
                    if (inspection.sessionRuleCount > 0) {
                        counts = counts + " · +" + String(inspection.sessionRuleCount) + " session";
                    }
                }

                children.push(
                    ui.row({ align: "center", gap: 8 }, [
                        ui.col({ gap: 2, grow: 1, minW: 0 }, [
                            ui.row({ align: "center", gap: 6 }, [
                                ui.text("Capabilities", { size: 15, weight: "semibold" }),
                                ui.text(agentLabel, WEAK),
                            ]),
                            ui.text(counts, MUTED),
                        ]),
                        ui.button({
                            text: loading ? "Reading…" : "Refresh",
                            size: "small",
                            variant: "ghost",
                            disabled: loading,
                            onPress: view.Handler(() => {
                                task.spawn(refresh);
                            }),
                        }),
                    ])
                );
                children.push(ui.divider({}));

                if (failure !== null) {
                    children.push(
                        ui.text("Couldn't read permissions. " + failure, {
                            size: 12,
                            color: "status-danger",
                        })
                    );
                } else if (inspection === null) {
                    children.push(ui.text("Reading permissions…", MUTED));
                } else {
                    for (const note of inspection.notes) {
                        children.push(ui.text(note, { size: 11.5, color: "status-warning" }));
                    }

                    children.push(section(view, "paths", "Paths", inspection.directory));
                    if (openSection === "paths") {
                        for (const item of inspection.verdicts) {
                            if (item.probe.kind === "path") {
                                children.push(verdictRow(item));
                            }
                        }
                    }

                    children.push(section(view, "commands", "Commands", null));
                    if (openSection === "commands") {
                        for (const item of inspection.verdicts) {
                            if (item.probe.kind === "command") {
                                children.push(verdictRow(item));
                            }
                        }
                    }

                    children.push(
                        section(view, "rules", "Session rules", String(inspection.rules.length) + " in order")
                    );
                    if (openSection === "rules") {
                        if (inspection.rules.length > INITIAL_RULES) {
                            children.push(
                                ui.button({
                                    text: showAll ? "Show fewer" : "Show all " + String(inspection.rules.length),
                                    size: "small",
                                    variant: "ghost",
                                    onPress: view.Handler(() => {
                                        showAll = !showAll;
                                        changed.Fire();
                                    }),
                                })
                            );
                        }
                        for (const row of inspection.rules) {
                            if (showAll || row.index <= INITIAL_RULES) {
                                children.push(ruleRow(row));
                            }
                        }
                    }

                    let flagged = 0;
                    for (const row of inspection.saved) {
                        if (row.flags.length > 0) {
                            flagged += 1;
                        }
                    }
                    let savedNote = String(inspection.saved.length) + " for this project";
                    if (flagged > 0) {
                        savedNote = savedNote + " · " + String(flagged) + " broad";
                    }
                    if (inspection.pending > 0) {
                        savedNote = savedNote + " · " + String(inspection.pending) + " pending now";
                    }
                    children.push(section(view, "saved", "Saved approvals", savedNote));

                    if (openSection === "saved") {
                        if (inspection.saved.length === 0) {
                            let empty = "None: nothing is pre-approved for this project yet.";
                            if (inspection.surface === "unavailable") {
                                empty = "Not readable from this plugin on this build.";
                            }
                            children.push(ui.text(empty, MUTED));
                        } else {
                            const now = System.Now();
                            for (const row of inspection.saved) {
                                children.push(savedRow(row, now, I18n));
                            }
                        }
                    }

                    let weaker = 0;
                    for (const row of inspection.subagents) {
                        if (row.escalations.length > 0) {
                            weaker += 1;
                        }
                    }
                    let subNote = String(inspection.subagents.length);
                    if (weaker > 0) {
                        subNote = subNote + " · " + String(weaker) + " with more than this agent";
                    }
                    children.push(section(view, "subagents", "Subagents", subNote));
                    if (openSection === "subagents") {
                        if (inspection.subagents.length === 0) {
                            children.push(ui.text("This agent can launch no subagents.", MUTED));
                        } else {
                            for (const row of inspection.subagents) {
                                children.push(subagentRow(row));
                            }
                        }
                    }
                }

                return ui.col({ w: "full", h: "full", gap: 6, pad: 10, scrollY: true }, children);
            });
        },
    });
});
