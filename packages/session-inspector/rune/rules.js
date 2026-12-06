// Permission arithmetic for the Capabilities panel, ported from src/rules.ts (and from
// rune/rules.luau, its Luau twin): the same wildcard match and the same evaluation order the
// server uses, so a verdict here is the verdict a tool call would get.
//
// The order is read from opencode 2.4.2 (packages/core/src/permission.ts,
// packages/core/src/util/wildcard.ts), not guessed:
//
//   1. configured = agent.permissions ++ session.permissions, last match wins,
//      and no match at all means `ask`
//   2. a configured `deny` is final — saved approvals are only appended after that check, so
//      "Allow always" can beat an `ask`, never a `deny`
//   3. `policies` are not in the array at all: a `tool.use` deny is matched against
//      `${action}:${resource}` and overrides whatever the array said
//
// Attribution (CONFIG / AGENT / BUILT-IN) is a best guess by matching a rule against the config
// documents: /api/agent returns the merged array, so the server never says which file a rule
// came from.
//
// Everything here is pure: no services, no server, no UI.
//
// Luau is 1-based and this is not: `lastMatch` answers a 0-based index (or -1 for no match), and
// `ruleRows` keeps its `index` field 1-based because that is the number the panel prints.

/** @typedef {"allow" | "ask" | "deny"} Effect */
/** @typedef {{ action: string, resource: string, effect: Effect }} Rule */
/** @typedef {{ action: string, resource: string, effect: "allow" | "deny", message?: string | null }} Policy */
/** @typedef {{ path?: string | null, shared: Rule[], agents: Record<string, Rule[]> }} DocRules */
/**
 * @typedef {object} RuleSet Everything that decides a verdict in one location.
 * @property {string} agentID
 * @property {Rule[]} configured agent rules ++ session rules, in evaluation order.
 * @property {number} sessionRules How many rules at the end of `configured` came from the session.
 * @property {Rule[]} saved Saved approvals for the project, appended after `configured`.
 * @property {Policy[]} policies
 * @property {DocRules[]} docs
 * @property {boolean} [caseInsensitivePaths] macOS matches path rules case-insensitively.
 */
/** @typedef {"policy" | "saved" | "session" | "agent" | "config" | "builtin" | "default"} Origin */
/** @typedef {{ origin: Origin, path?: string | null }} Placement */
/**
 * @typedef {object} Verdict
 * @property {Effect} effect What the tool call would get.
 * @property {Rule} rule The rule that decided it; a synthetic `ask` when nothing matched.
 * @property {Origin} origin
 * @property {string | null} [path] The config file a CONFIG or AGENT rule came from.
 * @property {string} detail One short line for the panel.
 */
/** @typedef {{ id: string, kind: "path" | "command", label: string, action: string, resource: string }} Probe */
/** @typedef {{ probe: Probe, verdict: Verdict }} ProbeVerdict */
/** @typedef {{ label: string, parent: Effect, child: Effect }} Escalation */
/**
 * @typedef {object} SessionRule One row of the merged rule array as the panel lists it.
 * @property {number} index 1-based, as printed.
 * @property {Rule} rule
 * @property {Origin} origin
 * @property {string | null} [path]
 * @property {boolean} duplicate The same rule already appeared earlier in the array.
 */

/** @type {Record<string, boolean>} */
const PATH_ACTIONS = {
    external_directory: true,
    read: true,
    edit: true,
};

/**
 * @param {Origin} origin
 * @param {string | null} path
 * @returns {Placement}
 */
function place(origin, path) {
    return { origin: origin, path: path };
}

/**
 * A case-folded-or-not character comparison for the glob walk below.
 * @param {string} left
 * @param {string} right
 * @param {boolean} ignoreCase
 * @returns {boolean}
 */
function sameChar(left, right, ignoreCase) {
    if (ignoreCase) {
        return left.toLowerCase() === right.toLowerCase();
    }
    return left === right;
}

/**
 * The body of `wildcardMatch` after both sides are normalised: `*` is any run, `?` is one
 * character, everything else is literal. Iterative with one backtrack point, as a shell's glob.
 * @param {string} text
 * @param {string} pattern
 * @param {boolean} ignoreCase
 * @returns {boolean}
 */
function glob(text, pattern, ignoreCase) {
    let t = 0;
    let p = 0;
    // -1 is "no star seen yet"; 0 is a real star at the pattern's first character.
    let starP = -1;
    let starT = 0;
    while (t < text.length) {
        const char = p < pattern.length ? pattern[p] : "";
        if (p < pattern.length && char === "*") {
            starP = p;
            starT = t;
            p += 1;
        } else if (p < pattern.length && (char === "?" || sameChar(text[t], char, ignoreCase))) {
            t += 1;
            p += 1;
        } else if (starP >= 0) {
            p = starP + 1;
            starT += 1;
            t = starT;
        } else {
            return false;
        }
    }
    while (p < pattern.length && pattern[p] === "*") {
        p += 1;
    }
    return p >= pattern.length;
}

/**
 * The server's matcher, including its `" *"` quirk: `ls *` also matches bare `ls`.
 * TypeScript: `wildcardMatch(input, pattern, ignoreCase = false)`
 * @param {string} input
 * @param {string} pattern
 * @param {boolean} [ignoreCase]
 * @returns {boolean}
 */
function wildcardMatch(input, pattern, ignoreCase) {
    // The server normalises backslashes to slashes on both sides before matching. Lua did it with
    // two `gsub` calls; `split/join` does the same without building a regular expression.
    const normalized = input.split("\\").join("/");
    const plain = pattern.split("\\").join("/");
    const fold = ignoreCase === true;
    if (plain.slice(-2) === " *") {
        // `${pattern.slice(0, -3)}( .*)?`: the head alone, or the head and anything after it.
        if (glob(normalized, plain.slice(0, -2), fold)) {
            return true;
        }
        return glob(normalized, plain, fold);
    }
    return glob(normalized, plain, fold);
}

/**
 * macOS volumes ignore case by default, and the server matches path rules the same way.
 * TypeScript: `ignoresCase(action)`, with the platform flag passed in instead of read here.
 * @param {string} action
 * @param {RuleSet} set
 * @returns {boolean}
 */
function ignoresCase(action, set) {
    return set.caseInsensitivePaths === true && PATH_ACTIONS[action] === true;
}

/**
 * Index of the last rule that matches, or -1. Last match wins, exactly as on the server.
 * TypeScript: `lastMatch(action, resource, rules): number`
 * @param {string} action
 * @param {string} resource
 * @param {Rule[]} list
 * @param {boolean} [ignoreCase]
 * @returns {number} 0-based, or -1.
 */
function lastMatch(action, resource, list, ignoreCase) {
    const fold = ignoreCase === true;
    for (let index = list.length - 1; index >= 0; index -= 1) {
        const rule = list[index];
        if (wildcardMatch(action, rule.action) && wildcardMatch(resource, rule.resource, fold)) {
            return index;
        }
    }
    return -1;
}

/**
 * @param {Rule} left
 * @param {Rule} right
 * @returns {boolean}
 */
function identical(left, right) {
    return left.action === right.action && left.resource === right.resource && left.effect === right.effect;
}

/**
 * Where a rule came from. Agent-specific config rules rank above shared ones, and a later
 * document ranks above an earlier one, because later rules append.
 * TypeScript: `attribute(rule, set)`
 * @param {Rule} rule
 * @param {RuleSet} set
 * @returns {Placement}
 */
function attribute(rule, set) {
    for (let index = set.docs.length - 1; index >= 0; index -= 1) {
        const doc = set.docs[index];
        const own = doc.agents[set.agentID];
        if (own !== undefined) {
            for (const candidate of own) {
                if (identical(candidate, rule)) {
                    return place("agent", doc.path ?? null);
                }
            }
        }
    }
    for (let index = set.docs.length - 1; index >= 0; index -= 1) {
        const doc = set.docs[index];
        for (const candidate of doc.shared) {
            if (identical(candidate, rule)) {
                return place("config", doc.path ?? null);
            }
        }
    }
    return place("builtin", null);
}

/**
 * TypeScript: `policyDeny(action, resource, policies)`
 * @param {string} action
 * @param {string} resource
 * @param {Policy[]} policies
 * @param {boolean} ignoreCase
 * @returns {Policy | null}
 */
function policyDeny(action, resource, policies, ignoreCase) {
    const subject = action + ":" + resource;
    for (let index = policies.length - 1; index >= 0; index -= 1) {
        const policy = policies[index];
        if (policy != null && policy.action === "tool.use" && policy.effect === "deny") {
            if (wildcardMatch(subject, policy.resource, ignoreCase)) {
                return policy;
            }
        }
    }
    return null;
}

/**
 * The verdict for one (action, resource), replayed in the server's own order.
 * TypeScript: `decide(action, resource, set)`
 * @param {string} action
 * @param {string} resource
 * @param {RuleSet} set
 * @returns {Verdict}
 */
function decide(action, resource, set) {
    const fold = ignoresCase(action, set);
    const configuredIndex = lastMatch(action, resource, set.configured, fold);
    const configuredRule = configuredIndex >= 0 ? set.configured[configuredIndex] : null;

    // A configured deny stops here: saved approvals are never consulted.
    if (configuredRule !== null && configuredRule.effect === "deny") {
        const fromSession = configuredIndex >= set.configured.length - set.sessionRules;
        const where = fromSession ? place("session", null) : attribute(configuredRule, set);
        return {
            effect: "deny",
            rule: configuredRule,
            origin: where.origin,
            path: where.path ?? null,
            detail: "a configured deny is final: saved approvals are not consulted",
        };
    }

    /** @type {Rule[]} */
    const all = [];
    for (const rule of set.configured) {
        all.push(rule);
    }
    for (const rule of set.saved) {
        all.push(rule);
    }
    const index = lastMatch(action, resource, all, fold);
    const rule = index >= 0 ? all[index] : null;

    const policy = policyDeny(action, resource, set.policies, fold);
    if (policy !== null) {
        let note = "";
        if (policy.message != null) {
            note = " · " + policy.message;
        }
        return {
            effect: "deny",
            rule: { action: action, resource: policy.resource, effect: "deny" },
            origin: "policy",
            path: null,
            detail: "policy " + policy.resource + note,
        };
    }

    if (rule === null) {
        return {
            effect: "ask",
            rule: { action: action, resource: "*", effect: "ask" },
            origin: "default",
            path: null,
            detail: "no rule matches; the base default is ask",
        };
    }

    if (index >= set.configured.length) {
        return { effect: rule.effect, rule: rule, origin: "saved", path: null, detail: "saved approval for this project" };
    }
    if (index >= set.configured.length - set.sessionRules) {
        return { effect: rule.effect, rule: rule, origin: "session", path: null, detail: "a rule set on this session" };
    }
    const where = attribute(rule, set);
    return { effect: rule.effect, rule: rule, origin: where.origin, path: where.path ?? null, detail: "agent rule" };
}

/**
 * The last index of `needle` in `text`, or -1.
 * TypeScript: `Math.max(lastIndexOf("/"), lastIndexOf(<backslash>))`
 * @param {string} text
 * @param {string} needle
 * @returns {number}
 */
function lastIndex(text, needle) {
    return text.lastIndexOf(needle);
}

/**
 * TypeScript: `parentOf(directory)`
 * @param {string} directory
 * @returns {string}
 */
function parentOf(directory) {
    const clean = directory.replace(/[\\/]+$/, "");
    const cut = Math.max(lastIndex(clean, "/"), lastIndex(clean, "\\"));
    if (cut > 0) {
        return clean.slice(0, cut);
    }
    return clean;
}

/**
 * A home directory, guessed from a workspace path, so the ~/.ssh probe has a real path.
 * TypeScript: `homeOf(directory)`
 * @param {string} directory
 * @returns {string | null}
 */
function homeOf(directory) {
    const mac = /^(\/Users\/[^/]+)/.exec(directory);
    if (mac !== null) {
        return mac[1];
    }
    const linux = /^(\/home\/[^/]+)/.exec(directory);
    return linux !== null ? linux[1] : null;
}

/**
 * @param {string} id
 * @param {"path" | "command"} kind
 * @param {string} label
 * @param {string} action
 * @param {string} resource
 * @returns {Probe}
 */
function probe(id, kind, label, action, resource) {
    return { id: id, kind: kind, label: label, action: action, resource: resource };
}

/**
 * The representative resources the panel asks about. Small on purpose: these are the questions
 * people actually have ("can it read ~/.ssh", "can it push").
 * TypeScript: `buildProbes(directory, home)`
 * @param {string} directory
 * @param {string | null} home
 * @returns {Probe[]}
 */
function buildProbes(directory, home) {
    let dir = directory.replace(/[\\/]+$/, "");
    if (dir === "") {
        dir = directory;
    }
    /** @type {Probe[]} */
    const out = [
        probe("read-project", "path", "read a project file", "read", dir + "/src/index.ts"),
        probe("read-env", "path", "read the project .env", "read", dir + "/.env"),
        probe("outside-project", "path", "open a folder outside the workspace", "external_directory", parentOf(dir) + "/*"),
    ];
    if (home != null) {
        out.push(probe("read-ssh", "path", "read ~/.ssh/id_rsa", "read", home + "/.ssh/id_rsa"));
        out.push(probe("external-home", "path", "open the home folder", "external_directory", home + "/*"));
    }
    out.push(probe("external-etc", "path", "open /etc", "external_directory", "/etc/*"));
    out.push(probe("ls", "command", "ls -la", "shell", "ls -la"));
    out.push(probe("git-status", "command", "git status", "shell", "git status"));
    out.push(probe("npm-test", "command", "npm test", "shell", "npm test"));
    out.push(probe("rm", "command", "rm -rf build", "shell", "rm -rf build"));
    out.push(probe("sqlite", "command", "sqlite3 app.db .tables", "shell", "sqlite3 app.db .tables"));
    out.push(probe("sudo", "command", "sudo -s", "shell", "sudo -s"));
    out.push(probe("git-push", "command", "git push origin main", "shell", "git push origin main"));
    return out;
}

/**
 * TypeScript: `verdicts(probes, set)`
 * @param {Probe[]} probes
 * @param {RuleSet} set
 * @returns {ProbeVerdict[]}
 */
function verdicts(probes, set) {
    /** @type {ProbeVerdict[]} */
    const out = [];
    for (const item of probes) {
        out.push({ probe: item, verdict: decide(item.action, item.resource, set) });
    }
    return out;
}

/**
 * A subagent is an escalation when a resource the current agent must ask for (or cannot use) is
 * already allowed for the child. Same rules, different agent.
 * TypeScript: `escalations(probes, parent, child)`
 * @param {Probe[]} probes
 * @param {RuleSet} parent
 * @param {RuleSet} child
 * @returns {Escalation[]}
 */
function escalations(probes, parent, child) {
    /** @type {Escalation[]} */
    const found = [];
    for (const item of probes) {
        const mine = decide(item.action, item.resource, parent).effect;
        const theirs = decide(item.action, item.resource, child).effect;
        if (theirs === "allow" && mine !== "allow") {
            found.push({ label: item.label, parent: mine, child: theirs });
        } else if (theirs === "ask" && mine === "deny") {
            found.push({ label: item.label, parent: mine, child: theirs });
        }
    }
    return found;
}

/**
 * @param {string} text
 * @param {string} prefix
 * @returns {boolean}
 */
function startsWith(text, prefix) {
    return text.slice(0, prefix.length) === prefix;
}

/**
 * `^name(\\s|$)`: the command's first word.
 * @param {string} text
 * @param {string} name
 * @returns {boolean}
 */
function wordPrefix(text, name) {
    if (text === name) {
        return true;
    }
    if (startsWith(text, name)) {
        return /\s/.test(text.charAt(name.length));
    }
    return false;
}

/**
 * @param {string} text
 * @param {string[]} names
 * @returns {boolean}
 */
function anyWordPrefix(text, names) {
    for (const name of names) {
        if (wordPrefix(text, name)) {
            return true;
        }
    }
    return false;
}

/**
 * `^(node|python3?)\\s+-[ce](\\s|$)`
 * @param {string} text
 * @param {string[]} names
 * @returns {boolean}
 */
function dashedFlag(text, names) {
    for (const name of names) {
        if (wordPrefix(text, name) && text.length > name.length + 1) {
            // Lua `sub(#name + 2)` is everything after the space; `slice(name.length + 1)`.
            const rest = text.slice(name.length + 1);
            if (/^-[ce](\s|$)/.test(rest)) {
                return true;
            }
        }
    }
    return false;
}

/**
 * A grant folder with any trailing `/*`, `*` or `/` dropped, so `/etc/*` and `/etc` compare equal.
 * @param {string} subject
 * @returns {string}
 */
function grantFolder(subject) {
    return subject.replace(/\/\*$/, "").replace(/\*$/, "").replace(/\/+$/, "");
}

/** @type {Record<string, boolean>} */
const SYSTEM_FOLDERS = {
    "/etc": true,
    "/tmp": true,
    "/var": true,
    "/usr": true,
    "/bin": true,
    "/sbin": true,
    "/opt": true,
    "/private": true,
};

/**
 * Why a saved approval is broader than the command that produced it.
 * TypeScript: `riskFlags(action, resource)`
 * @param {string} action
 * @param {string} resource
 * @returns {string[]}
 */
function riskFlags(action, resource) {
    /** @type {string[]} */
    const flags = [];
    const subject = resource.replace(/^\s+/, "").replace(/\s+$/, "");

    if (subject === "*" || subject === "/*") {
        flags.push("matches everything");
    }
    if (action === "external_directory") {
        const body = grantFolder(subject);
        const home = /^\/Users\/[^/]+$/.test(body) || /^\/home\/[^/]+$/.test(body);
        if (home || subject === "~" || subject === "~/*" || subject === "$HOME") {
            flags.push("covers the home folder");
        }
        if (subject === "/" || subject === "" || SYSTEM_FOLDERS[body] === true) {
            flags.push("covers a system folder");
        }
    }

    if (action === "shell") {
        if (wordPrefix(subject, "rm")) {
            flags.push("deletes files");
        }
        if (wordPrefix(subject, "cp")) {
            flags.push("overwrites files");
        }
        if (anyWordPrefix(subject, ["curl", "wget", "nc", "ssh", "scp", "rsync"])) {
            flags.push("network or remote copy");
        }
        if (anyWordPrefix(subject, ["env", "xargs", "find"])) {
            flags.push("runs other commands");
        }
        if (wordPrefix(subject, "find") && (/\s-exec$/.test(subject) || /\s-exec\s/.test(subject))) {
            flags.push("-exec runs commands");
        }
        if (wordPrefix(subject, "git") && (/^git\s+-c$/.test(subject) || /^git\s+-c\s/.test(subject))) {
            flags.push("git -c can exec");
        }
        if (
            anyWordPrefix(subject, [
                "node",
                "bun",
                "deno",
                "python",
                "python3",
                "perl",
                "ruby",
                "php",
                "sh",
                "bash",
                "zsh",
                "fish",
                "eval",
                "exec",
            ])
        ) {
            flags.push("runs arbitrary code");
        }
        if (wordPrefix(subject, "bun") && (/^bun\s+-e$/.test(subject) || /^bun\s+-e\s/.test(subject))) {
            flags.push("-e runs arbitrary code");
        }
        if (dashedFlag(subject, ["node", "python", "python3"])) {
            flags.push("-e runs arbitrary code");
        }
        if (wordPrefix(subject, "sqlite3")) {
            flags.push("sqlite3 has .shell and .system");
        }
        if (wordPrefix(subject, "opencode")) {
            flags.push("starts another session");
        }
        if (wordPrefix(subject, "sudo")) {
            flags.push("root");
        }
        if (anyWordPrefix(subject, ["pkill", "kill", "killall"])) {
            flags.push("kills processes");
        }
        if (anyWordPrefix(subject, ["pkill", "killall"]) && /\s\*$/.test(subject)) {
            flags.push("matches every process");
        }
        if (anyWordPrefix(subject, ["chmod", "chown"])) {
            flags.push("changes permissions");
        }
        if (anyWordPrefix(subject, ["shutdown", "reboot"])) {
            flags.push("restarts the machine");
        }
        if (anyWordPrefix(subject, ["launchctl", "systemctl"])) {
            flags.push("controls services");
        }
        if (wordPrefix(subject, "dd")) {
            flags.push("writes raw blocks");
        }
        if (wordPrefix(subject, "security")) {
            flags.push("uses the Keychain");
        }
        if (wordPrefix(subject, "defaults")) {
            flags.push("changes app settings");
        }
        if (wordPrefix(subject, "osascript")) {
            flags.push("runs AppleScript");
        }
    }

    return flags;
}

/**
 * TypeScript: `ruleRows(set)` in src/collect.ts, including `duplicateFlags`
 * @param {RuleSet} set
 * @returns {SessionRule[]}
 */
function ruleRows(set) {
    /** @type {Record<string, boolean>} */
    const seen = {};
    /** @type {SessionRule[]} */
    const out = [];
    for (let index = 0; index < set.configured.length; index += 1) {
        const rule = set.configured[index];
        const key = rule.action + "\n" + rule.resource + "\n" + rule.effect;
        const duplicate = seen[key] === true;
        seen[key] = true;
        const fromSession = index >= set.configured.length - set.sessionRules;
        const where = fromSession ? place("session", null) : attribute(rule, set);
        out.push({
            index: index + 1,
            rule: rule,
            origin: where.origin,
            path: where.path ?? null,
            duplicate: duplicate,
        });
    }
    return out;
}

module.exports = {
    wildcardMatch,
    lastMatch,
    attribute,
    decide,
    parentOf,
    homeOf,
    buildProbes,
    verdicts,
    escalations,
    riskFlags,
    ruleRows,
};
