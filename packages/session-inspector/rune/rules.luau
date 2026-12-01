--!strict
-- Permission arithmetic for the Session Inspector, ported from src/rules.ts: the same wildcard
-- match and the same evaluation order the server uses, so a verdict here is the verdict a tool
-- call would get.
--
-- The order is read from opencode 2.4.2 (packages/core/src/permission.ts,
-- packages/core/src/util/wildcard.ts), not guessed:
--
--   1. configured = agent.permissions ++ session.permissions, last match wins,
--      and no match at all means `ask`
--   2. a configured `deny` is final — saved approvals are only appended after that check, so
--      "Allow always" can beat an `ask`, never a `deny`
--   3. `policies` are not in the array at all: a `tool.use` deny is matched against
--      `${action}:${resource}` and overrides whatever the array said
--
-- Attribution (CONFIG / AGENT / BUILT-IN) is a best guess by matching a rule against the config
-- documents: /api/agent returns the merged array, so the server never says which file a rule
-- came from.
--
-- Everything here is a pure table function: no services, no server, no UI.

local rules = {}

-- TypeScript: `export type Effect = "allow" | "ask" | "deny"`
export type Effect = "allow" | "ask" | "deny"

-- TypeScript: `interface Rule`
export type Rule = { action: string, resource: string, effect: Effect }

-- TypeScript: `interface Policy`. Only `tool.use` touches permissions; the rest gate catalogs.
export type Policy = { action: string, resource: string, effect: "allow" | "deny", message: string? }

-- TypeScript: `interface DocRules`. One config document's rules, for attribution only.
export type DocRules = {
    path: string?,
    -- The document's top-level `permissions`: appended to every agent.
    shared: { Rule },
    -- The document's `agents.<id>.permissions`: appended last, after the shared rules.
    agents: { [string]: { Rule } },
}

-- TypeScript: `interface RuleSet`. Everything that decides a verdict in one location.
export type RuleSet = {
    agentID: string,
    -- agent rules ++ session rules, in evaluation order.
    configured: { Rule },
    -- How many rules at the end of `configured` came from the session, not the agent.
    sessionRules: number,
    -- Saved approvals for the project, appended after `configured` as `allow`.
    saved: { Rule },
    policies: { Policy },
    docs: { DocRules },
    -- src/rules.ts reads `navigator.userAgent` for this; a Luau module cannot, so the caller
    -- says whether the host is macOS (App.Platform == "macos").
    caseInsensitivePaths: boolean?,
}

-- TypeScript: `type Origin = "policy" | "saved" | "session" | "agent" | "config" | "builtin" | "default"`
export type Origin = "policy" | "saved" | "session" | "agent" | "config" | "builtin" | "default"

-- TypeScript: `{ origin: Origin; path?: string }`
export type Placement = { origin: Origin, path: string? }

-- TypeScript: `interface Verdict`
export type Verdict = {
    -- What the tool call would get.
    effect: Effect,
    -- The rule that decided it; a synthetic `ask` when nothing matched.
    rule: Rule,
    origin: Origin,
    -- The config file a CONFIG or AGENT rule came from, when attribution found one.
    path: string?,
    -- One short line for the panel.
    detail: string,
}

-- TypeScript: `interface Probe`
export type Probe = {
    id: string,
    kind: "path" | "command",
    label: string,
    action: string,
    resource: string,
}

-- TypeScript: `interface ProbeVerdict`
export type ProbeVerdict = { probe: Probe, verdict: Verdict }

-- TypeScript: `interface Escalation`
export type Escalation = { label: string, parent: Effect, child: Effect }

-- TypeScript: `interface SessionRule`, one row of the merged rule array as the panel lists it.
export type SessionRule = {
    index: number,
    rule: Rule,
    origin: Origin,
    path: string?,
    -- The same rule already appeared earlier in the array, which the merge does produce.
    duplicate: boolean,
}

local PATH_ACTIONS: { [string]: boolean } = {
    external_directory = true,
    read = true,
    edit = true,
}

local function place(origin: Origin, path: string?): Placement
    return { origin = origin, path = path }
end

-- A case-folded-or-not character comparison for the glob walk below.
local function sameChar(left: string, right: string, ignoreCase: boolean): boolean
    if ignoreCase then
        return left:lower() == right:lower()
    end
    return left == right
end

-- The body of `wildcardMatch` after both sides are normalised: `*` is any run, `?` is one
-- character, everything else is literal. Iterative with one backtrack point, as a shell's glob.
local function glob(text: string, pattern: string, ignoreCase: boolean): boolean
    local t, p = 1, 1
    local starP: number? = nil
    local starT = 1
    while t <= #text do
        local char = pattern:sub(p, p)
        if p <= #pattern and char == "*" then
            starP = p
            starT = t
            p += 1
        elseif p <= #pattern and (char == "?" or sameChar(text:sub(t, t), char, ignoreCase)) then
            t += 1
            p += 1
        elseif starP ~= nil then
            p = starP + 1
            starT += 1
            t = starT
        else
            return false
        end
    end
    while p <= #pattern and pattern:sub(p, p) == "*" do
        p += 1
    end
    return p > #pattern
end

-- The server's matcher, including its `" *"` quirk: `ls *` also matches bare `ls`.
-- TypeScript: `wildcardMatch(input, pattern, ignoreCase = false)`
function rules.wildcardMatch(input: string, pattern: string, ignoreCase: boolean?): boolean
    local normalized = (input:gsub("\\", "/"))
    local plain = (pattern:gsub("\\", "/"))
    local fold = ignoreCase == true
    if plain:sub(-2) == " *" then
        -- "`${pattern.slice(0, -3)}( .*)?`": the head alone, or the head and anything after it.
        if glob(normalized, plain:sub(1, #plain - 2), fold) then
            return true
        end
        return glob(normalized, plain, fold)
    end
    return glob(normalized, plain, fold)
end

-- macOS volumes ignore case by default, and the server matches path rules the same way.
-- TypeScript: `ignoresCase(action)`, with the platform flag passed in instead of read here.
local function ignoresCase(action: string, set: RuleSet): boolean
    return set.caseInsensitivePaths == true and PATH_ACTIONS[action] == true
end

-- Index of the last rule that matches, or -1. Last match wins, exactly as on the server.
-- TypeScript: `lastMatch(action, resource, rules): number`
function rules.lastMatch(action: string, resource: string, list: { Rule }, ignoreCase: boolean?): number
    local fold = ignoreCase == true
    for index = #list, 1, -1 do
        local rule = list[index]
        if rules.wildcardMatch(action, rule.action) and rules.wildcardMatch(resource, rule.resource, fold) then
            return index
        end
    end
    return -1
end

local function identical(left: Rule, right: Rule): boolean
    return left.action == right.action and left.resource == right.resource and left.effect == right.effect
end

-- Where a rule came from. Agent-specific config rules rank above shared ones, and a later
-- document ranks above an earlier one, because later rules append.
-- TypeScript: `attribute(rule, set)`
function rules.attribute(rule: Rule, set: RuleSet): Placement
    for index = #set.docs, 1, -1 do
        local doc = set.docs[index]
        local own = doc.agents[set.agentID]
        if own ~= nil then
            for _, candidate in own do
                if identical(candidate, rule) then
                    return place("agent", doc.path)
                end
            end
        end
    end
    for index = #set.docs, 1, -1 do
        local doc = set.docs[index]
        for _, candidate in doc.shared do
            if identical(candidate, rule) then
                return place("config", doc.path)
            end
        end
    end
    return place("builtin", nil)
end

-- TypeScript: `policyDeny(action, resource, policies)`
local function policyDeny(action: string, resource: string, policies: { Policy }, ignoreCase: boolean): Policy?
    local subject = action .. ":" .. resource
    for index = #policies, 1, -1 do
        local policy = policies[index]
        if policy ~= nil and policy.action == "tool.use" and policy.effect == "deny" then
            if rules.wildcardMatch(subject, policy.resource, ignoreCase) then
                return policy
            end
        end
    end
    return nil
end

-- The verdict for one (action, resource), replayed in the server's own order.
-- TypeScript: `decide(action, resource, set)`
function rules.decide(action: string, resource: string, set: RuleSet): Verdict
    local fold = ignoresCase(action, set)
    local configuredIndex = rules.lastMatch(action, resource, set.configured, fold)
    local configuredRule: Rule? = nil
    if configuredIndex >= 1 then
        configuredRule = set.configured[configuredIndex]
    end

    -- A configured deny stops here: saved approvals are never consulted.
    if configuredRule ~= nil and configuredRule.effect == "deny" then
        local fromSession = configuredIndex > #set.configured - set.sessionRules
        local where = if fromSession then place("session", nil) else rules.attribute(configuredRule, set)
        return {
            effect = "deny",
            rule = configuredRule,
            origin = where.origin,
            path = where.path,
            detail = "a configured deny is final: saved approvals are not consulted",
        }
    end

    local all: { Rule } = {}
    for _, rule in set.configured do
        table.insert(all, rule)
    end
    for _, rule in set.saved do
        table.insert(all, rule)
    end
    local index = rules.lastMatch(action, resource, all, fold)
    local rule: Rule? = nil
    if index >= 1 then
        rule = all[index]
    end

    local policy = policyDeny(action, resource, set.policies, fold)
    if policy ~= nil then
        local note = ""
        if policy.message ~= nil then
            note = " · " .. policy.message
        end
        return {
            effect = "deny",
            rule = { action = action, resource = policy.resource, effect = "deny" },
            origin = "policy",
            path = nil,
            detail = "policy " .. policy.resource .. note,
        }
    end

    if rule == nil then
        return {
            effect = "ask",
            rule = { action = action, resource = "*", effect = "ask" },
            origin = "default",
            path = nil,
            detail = "no rule matches; the base default is ask",
        }
    end

    if index > #set.configured then
        return { effect = rule.effect, rule = rule, origin = "saved", path = nil, detail = "saved approval for this project" }
    end
    if index > #set.configured - set.sessionRules then
        return { effect = rule.effect, rule = rule, origin = "session", path = nil, detail = "a rule set on this session" }
    end
    local where = rules.attribute(rule, set)
    return { effect = rule.effect, rule = rule, origin = where.origin, path = where.path, detail = "agent rule" }
end

-- The last index of `needle` in `text`, or 0. (TypeScript: `Math.max(lastIndexOf("/"), lastIndexOf("\\"))`)
local function lastIndex(text: string, needle: string): number
    local at = 0
    local from = 1
    while true do
        local found = text:find(needle, from, true)
        if found == nil then
            return at
        end
        at = found
        from = found + 1
    end
end

-- TypeScript: `parentOf(directory)`
function rules.parentOf(directory: string): string
    local clean = (directory:gsub("[\\\\/]+$", ""))
    local cut = math.max(lastIndex(clean, "/"), lastIndex(clean, "\\"))
    if cut > 1 then
        return clean:sub(1, cut - 1)
    end
    return clean
end

-- A home directory, guessed from a workspace path, so the ~/.ssh probe has a real path.
-- TypeScript: `homeOf(directory)`
function rules.homeOf(directory: string): string?
    local mac = directory:match("^(/Users/[^/]+)")
    if mac ~= nil then
        return mac
    end
    return directory:match("^(/home/[^/]+)")
end

local function probe(id: string, kind: "path" | "command", label: string, action: string, resource: string): Probe
    return { id = id, kind = kind, label = label, action = action, resource = resource }
end

-- The representative resources the panel asks about. Small on purpose: these are the questions
-- people actually have ("can it read ~/.ssh", "can it push").
-- TypeScript: `buildProbes(directory, home)`
function rules.buildProbes(directory: string, home: string?): { Probe }
    local dir = (directory:gsub("[\\\\/]+$", ""))
    if dir == "" then
        dir = directory
    end
    local out: { Probe } = {
        probe("read-project", "path", "read a project file", "read", dir .. "/src/index.ts"),
        probe("read-env", "path", "read the project .env", "read", dir .. "/.env"),
        probe("outside-project", "path", "open a folder outside the workspace", "external_directory", rules.parentOf(dir) .. "/*"),
    }
    if home ~= nil then
        table.insert(out, probe("read-ssh", "path", "read ~/.ssh/id_rsa", "read", home .. "/.ssh/id_rsa"))
        table.insert(out, probe("external-home", "path", "open the home folder", "external_directory", home .. "/*"))
    end
    table.insert(out, probe("external-etc", "path", "open /etc", "external_directory", "/etc/*"))
    table.insert(out, probe("ls", "command", "ls -la", "shell", "ls -la"))
    table.insert(out, probe("git-status", "command", "git status", "shell", "git status"))
    table.insert(out, probe("npm-test", "command", "npm test", "shell", "npm test"))
    table.insert(out, probe("rm", "command", "rm -rf build", "shell", "rm -rf build"))
    table.insert(out, probe("sqlite", "command", "sqlite3 app.db .tables", "shell", "sqlite3 app.db .tables"))
    table.insert(out, probe("sudo", "command", "sudo -s", "shell", "sudo -s"))
    table.insert(out, probe("git-push", "command", "git push origin main", "shell", "git push origin main"))
    return out
end

-- TypeScript: `verdicts(probes, set)`
function rules.verdicts(probes: { Probe }, set: RuleSet): { ProbeVerdict }
    local out: { ProbeVerdict } = {}
    for _, item in probes do
        table.insert(out, { probe = item, verdict = rules.decide(item.action, item.resource, set) })
    end
    return out
end

-- A subagent is an escalation when a resource the current agent must ask for (or cannot use) is
-- already allowed for the child. Same rules, different agent.
-- TypeScript: `escalations(probes, parent, child)`
function rules.escalations(probes: { Probe }, parent: RuleSet, child: RuleSet): { Escalation }
    local found: { Escalation } = {}
    for _, item in probes do
        local mine = rules.decide(item.action, item.resource, parent).effect
        local theirs = rules.decide(item.action, item.resource, child).effect
        if theirs == "allow" and mine ~= "allow" then
            table.insert(found, { label = item.label, parent = mine, child = theirs })
        elseif theirs == "ask" and mine == "deny" then
            table.insert(found, { label = item.label, parent = mine, child = theirs })
        end
    end
    return found
end

local function startsWith(text: string, prefix: string): boolean
    return text:sub(1, #prefix) == prefix
end

-- `^name(\s|$)`: the command's first word.
local function wordPrefix(text: string, name: string): boolean
    if text == name then
        return true
    end
    if startsWith(text, name) then
        return text:sub(#name + 1, #name + 1):match("%s") ~= nil
    end
    return false
end

local function anyWordPrefix(text: string, names: { string }): boolean
    for _, name in names do
        if wordPrefix(text, name) then
            return true
        end
    end
    return false
end

-- `^(node|python3?)\s+-[ce](\s|$)`
local function dashedFlag(text: string, names: { string }): boolean
    for _, name in names do
        if wordPrefix(text, name) and #text > #name + 1 then
            local rest = text:sub(#name + 2)
            if rest:match("^%-[ce]$") ~= nil or rest:match("^%-[ce]%s") ~= nil then
                return true
            end
        end
    end
    return false
end

-- A grant folder with any trailing `/*`, `*` or `/` dropped, so `/etc/*` and `/etc` compare equal.
local function grantFolder(subject: string): string
    local trimmed = (subject:gsub("/%*$", ""))
    trimmed = (trimmed:gsub("%*$", ""))
    return (trimmed:gsub("/+$", ""))
end

local SYSTEM_FOLDERS: { [string]: boolean } = {
    ["/etc"] = true,
    ["/tmp"] = true,
    ["/var"] = true,
    ["/usr"] = true,
    ["/bin"] = true,
    ["/sbin"] = true,
    ["/opt"] = true,
    ["/private"] = true,
}

-- Why a saved approval is broader than the command that produced it.
-- TypeScript: `riskFlags(action, resource)`
function rules.riskFlags(action: string, resource: string): { string }
    local flags: { string } = {}
    local subject = (resource:gsub("^%s+", ""):gsub("%s+$", ""))

    if subject == "*" or subject == "/*" then
        table.insert(flags, "matches everything")
    end
    if action == "external_directory" then
        local body = grantFolder(subject)
        local home = body:match("^/Users/[^/]+$") ~= nil or body:match("^/home/[^/]+$") ~= nil
        if home or subject == "~" or subject == "~/*" or subject == "$HOME" then
            table.insert(flags, "covers the home folder")
        end
        if subject == "/" or subject == "" or SYSTEM_FOLDERS[body] == true then
            table.insert(flags, "covers a system folder")
        end
    end

    if action == "shell" then
        if wordPrefix(subject, "rm") then
            table.insert(flags, "deletes files")
        end
        if wordPrefix(subject, "cp") then
            table.insert(flags, "overwrites files")
        end
        if anyWordPrefix(subject, { "curl", "wget", "nc", "ssh", "scp", "rsync" }) then
            table.insert(flags, "network or remote copy")
        end
        if anyWordPrefix(subject, { "env", "xargs", "find" }) then
            table.insert(flags, "runs other commands")
        end
        if wordPrefix(subject, "find") and (subject:match("%s%-exec$") ~= nil or subject:match("%s%-exec%s") ~= nil) then
            table.insert(flags, "-exec runs commands")
        end
        if wordPrefix(subject, "git") and (subject:match("^git%s+%-c$") ~= nil or subject:match("^git%s+%-c%s") ~= nil) then
            table.insert(flags, "git -c can exec")
        end
        if anyWordPrefix(subject, { "node", "bun", "deno", "python", "python3", "perl", "ruby", "php", "sh", "bash", "zsh", "fish", "eval", "exec" }) then
            table.insert(flags, "runs arbitrary code")
        end
        if wordPrefix(subject, "bun") and (subject:match("^bun%s+%-e$") ~= nil or subject:match("^bun%s+%-e%s") ~= nil) then
            table.insert(flags, "-e runs arbitrary code")
        end
        if dashedFlag(subject, { "node", "python", "python3" }) then
            table.insert(flags, "-e runs arbitrary code")
        end
        if wordPrefix(subject, "sqlite3") then
            table.insert(flags, "sqlite3 has .shell and .system")
        end
        if wordPrefix(subject, "opencode") then
            table.insert(flags, "starts another session")
        end
        if wordPrefix(subject, "sudo") then
            table.insert(flags, "root")
        end
    end

    return flags
end

-- TypeScript: `ruleRows(set)` in src/collect.ts, including `duplicateFlags`
function rules.ruleRows(set: RuleSet): { SessionRule }
    local seen: { [string]: boolean } = {}
    local out: { SessionRule } = {}
    for index, rule in set.configured do
        local key = rule.action .. "\n" .. rule.resource .. "\n" .. rule.effect
        local duplicate = seen[key] == true
        seen[key] = true
        local fromSession = index > #set.configured - set.sessionRules
        local where = if fromSession then place("session", nil) else rules.attribute(rule, set)
        table.insert(out, {
            index = index,
            rule = rule,
            origin = where.origin,
            path = where.path,
            duplicate = duplicate,
        })
    end
    return out
end

return rules
