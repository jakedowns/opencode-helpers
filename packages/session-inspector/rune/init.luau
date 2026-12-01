--!strict
-- Capabilities: for the routed session, what the agent can actually do.
--
-- Three answers, one panel:
--   - the verdict for representative paths and commands, with the rule that decided each one
--     and where that rule came from;
--   - the agent's fully merged, ordered rule array, which is the resolution;
--   - the project's saved approvals, and which subagents end up with more than the agent that
--     can launch them.
--
-- Rune half of packages/session-inspector. The Electron half is src/gui.tsx + src/collect.ts,
-- and the permission arithmetic is a line-by-line port of src/rules.ts in rules.luau.
--
-- Read-only: it never writes a permission, and never asks a model anything.
--
-- The data comes from the session's own server, so no port is hardcoded:
--   GET /api/agent                         -> { location, data: [{ id, mode, permissions }] }
--   GET /api/config                        -> [{ type = "document", path?, info = { permissions?, policies?, agents? } }]
--   GET /api/permission/saved?projectID=   -> { data: [{ id, projectID, action, resource, time }] }
--   GET /api/permission/session?sessionID  -> pending requests, which are session-scoped

local plugin = require("@opencode/plugin")
local ui = require("@opencode/ui")
local rules = require("@self/rules")

local POLL_SECONDS = 20
local INITIAL_RULES = 14

type AgentRow = {
    id: string,
    mode: string,
    hidden: boolean,
    rules: { rules.Rule },
}

type SavedRow = {
    id: string,
    action: string,
    resource: string,
    created: number,
    updated: number,
    flags: { string },
}

type SubagentRow = {
    id: string,
    mode: string,
    hidden: boolean,
    ruleCount: number,
    escalations: { rules.Escalation },
}

-- TypeScript: interface Inspection in src/collect.ts, minus the fields only the Electron
-- client can fill (it reads the session's own rules off client.session.get).
type Inspection = {
    sessionID: string,
    directory: string,
    projectID: string?,
    agentID: string,
    agentMode: string,
    sessionRuleCount: number,
    rules: { rules.SessionRule },
    verdicts: { rules.ProbeVerdict },
    saved: { SavedRow },
    subagents: { SubagentRow },
    pending: number,
    surface: "http" | "unavailable",
    notes: { string },
    at: number,
}

local WEAK: UiTextProps = { size = 11.5, color = "text-weak" }
local MUTED: UiTextProps = { size = 12, color = "text-weak" }
local SECTION: UiTextProps = { size = 12, weight = "semibold" }

local ORIGIN_LABEL: { [string]: string } = {
    policy = "FLOOR",
    saved = "SAVED",
    session = "SESSION",
    agent = "AGENT",
    config = "CONFIG",
    builtin = "BUILT-IN",
    default = "DEFAULT",
}

local function originLabel(origin: rules.Origin): string
    return ORIGIN_LABEL[origin] or string.upper(origin)
end

local function effectColor(effect: rules.Effect): Color
    if effect == "allow" then
        return "status-success"
    end
    if effect == "deny" then
        return "status-danger"
    end
    return "status-warning"
end

local function originDetail(origin: rules.Origin): string
    if origin == "agent" then
        return "agents.<id>.permissions"
    elseif origin == "config" then
        return "a config document's permissions"
    elseif origin == "session" then
        return "a rule set on this session"
    elseif origin == "saved" then
        return "a saved approval"
    elseif origin == "policy" then
        return "a policy"
    elseif origin == "default" then
        return "no rule matched"
    end
    return "built-in or agent .md rules"
end

local function tail(value: string): string
    local clean = (value:gsub("[\\\\/]+$", ""))
    local cut = 0
    local at = clean:find("/", 1, true)
    while at ~= nil do
        cut = at
        at = clean:find("/", cut + 1, true)
    end
    if cut >= 1 and cut < #clean then
        return clean:sub(cut + 1)
    end
    return clean
end

local function obj(value: any): { [string]: any }?
    if type(value) == "table" then
        return value
    end
    return nil
end

local function arr(value: any): { any }
    if type(value) == "table" then
        return value
    end
    return {}
end

local function str(value: any): string?
    if type(value) == "string" and value ~= "" then
        return value
    end
    return nil
end

local function num(value: any): number?
    if type(value) == "number" and value == value and math.abs(value) ~= math.huge then
        return value
    end
    return nil
end

-- { data: [...] }, { location, data: [...] }, and a bare array all read the same.
local function listOf(value: any): { any }
    if type(value) ~= "table" then
        return {}
    end
    if next(value) == nil or value[1] ~= nil then
        return value
    end
    if type(value.data) == "table" then
        return value.data
    end
    return {}
end

local function parseEffect(value: any): rules.Effect
    if value == "allow" or value == "deny" then
        return value
    end
    return "ask"
end

local function parseRules(value: any): { rules.Rule }
    local out: { rules.Rule } = {}
    for _, raw in arr(value) do
        local item = obj(raw)
        if item ~= nil then
            local action = str(item.action)
            local resource = str(item.resource)
            if action ~= nil and resource ~= nil then
                local rule: rules.Rule = {
                    action = action,
                    resource = resource,
                    effect = parseEffect(item.effect),
                }
                table.insert(out, rule)
            end
        end
    end
    return out
end

local function parsePolicyRules(value: any): { rules.Policy }
    local out: { rules.Policy } = {}
    for _, raw in arr(value) do
        local item = obj(raw)
        if item ~= nil then
            local action = str(item.action)
            local resource = str(item.resource)
            if action ~= nil and resource ~= nil then
                local policy: rules.Policy = {
                    action = action,
                    resource = resource,
                    effect = if item.effect == "allow" then "allow" else "deny",
                    message = str(item.message),
                }
                table.insert(out, policy)
            end
        end
    end
    return out
end

local function normalizeAgents(value: any): { AgentRow }
    local out: { AgentRow } = {}
    for _, raw in listOf(value) do
        local item = obj(raw)
        if item ~= nil then
            local id = str(item.id)
            if id ~= nil then
                table.insert(out, {
                    id = id,
                    mode = str(item.mode) or "primary",
                    hidden = item.hidden == true,
                    rules = parseRules(item.permissions),
                })
            end
        end
    end
    return out
end

-- Config documents in load order, with the rules and policies each one contributes.
-- TypeScript: readConfig(raw) in src/collect.ts
local function readConfig(raw: any): ({ rules.DocRules }, { rules.Policy })
    local docs: { rules.DocRules } = {}
    local perDocument: { { rules.Policy } } = {}
    for _, entry in listOf(raw) do
        local item = obj(entry)
        local info = if item ~= nil then obj(item.info) else nil
        if item ~= nil and info ~= nil then
            local agents: { [string]: { rules.Rule } } = {}
            local configured = obj(info.agents)
            if configured ~= nil then
                for id, agent in configured do
                    local agentRow = obj(agent)
                    agents[id] = if agentRow ~= nil then parseRules(agentRow.permissions) else {}
                end
            end
            table.insert(docs, {
                path = str(item.path),
                shared = parseRules(info.permissions),
                agents = agents,
            })
            table.insert(perDocument, parsePolicyRules(info.policies))
        end
    end
    -- The server reverses the documents so the earliest-loaded policy wins a findLast.
    local policies: { rules.Policy } = {}
    for index = #perDocument, 1, -1 do
        for _, policy in perDocument[index] do
            table.insert(policies, policy)
        end
    end
    return docs, policies
end

local function timestamp(item: { [string]: any }): (number, number)
    local time = obj(item.time)
    local created: number = 0
    local rawCreated = if time ~= nil then num(time.created) else nil
    if rawCreated == nil then
        rawCreated = num(item.created)
    end
    if rawCreated ~= nil then
        created = rawCreated
    end
    local updated = created
    if time ~= nil then
        local rawUpdated = num(time.updated)
        if rawUpdated ~= nil then
            updated = rawUpdated
        end
    end
    return created, updated
end

local function readSaved(raw: any): { SavedRow }
    local out: { SavedRow } = {}
    for _, entry in listOf(raw) do
        local item = obj(entry)
        if item ~= nil then
            local id = str(item.id)
            local action = str(item.action)
            if id ~= nil and action ~= nil then
                local resource = str(item.resource) or ""
                local created, updated = timestamp(item)
                table.insert(out, {
                    id = id,
                    action = action,
                    resource = resource,
                    created = created,
                    updated = updated,
                    flags = rules.riskFlags(action, resource),
                })
            end
        end
    end
    table.sort(out, function(left: SavedRow, right: SavedRow): boolean
        return left.created > right.created
    end)
    return out
end

-- Oldest first, which is the order the server appends them in.
local function savedRules(rows: { SavedRow }): { rules.Rule }
    local out: { rules.Rule } = {}
    for index = #rows, 1, -1 do
        local row = rows[index]
        local rule: rules.Rule = { action = row.action, resource = row.resource, effect = "allow" }
        table.insert(out, rule)
    end
    return out
end

local function relativeAge(at: number, now: number, i18n: I18n): string
    if at == 0 then
        return "unknown"
    end
    local elapsed = math.max(0, now - at)
    if elapsed < 45000 then
        return "just now"
    elseif elapsed < 3600000 then
        return tostring(math.max(1, math.floor(elapsed / 60000))) .. "m ago"
    elseif elapsed < 86400000 then
        return tostring(math.floor(elapsed / 3600000)) .. "h ago"
    elseif elapsed < 604800000 then
        return tostring(math.floor(elapsed / 86400000)) .. "d ago"
    end
    return i18n:Date(at, "monthDayYear")
end

local function section(title: string, note: string?): ui.Node
    local children: { ui.Node } = { ui.text(title, SECTION) }
    if note ~= nil then
        table.insert(children, ui.text(note, { size = 11, color = "text-weak" }))
    end
    return ui.row({ align = "baseline", gap = 6, mt = 10, mb = 2 }, children)
end

local function verdictRow(item: rules.ProbeVerdict): ui.Node
    local verdict = item.verdict
    local description = verdict.rule.action .. " · " .. verdict.rule.resource
    if verdict.path ~= nil then
        description = description .. " · " .. tail(verdict.path)
    end
    description = description .. " · " .. verdict.detail
    return ui.settingsRow({
        id = "verdict-" .. item.probe.id,
        title = item.probe.label,
        description = description,
    }, ui.row({ gap = 6, align = "center" }, {
        ui.text(verdict.effect, { size = 10.5, weight = "semibold", color = effectColor(verdict.effect) }),
        ui.badge({ text = originLabel(verdict.origin) }),
    }))
end

local function ruleRow(row: rules.SessionRule): ui.Node
    local note = originDetail(row.origin)
    if row.path ~= nil then
        note = note .. " · " .. tail(row.path)
    end
    if row.duplicate then
        note = "duplicate · " .. note
    end
    return ui.settingsRow({
        id = "rule-" .. tostring(row.index),
        title = tostring(row.index) .. ". " .. row.rule.action .. " · " .. row.rule.resource,
        description = note,
    }, ui.row({ gap = 6, align = "center" }, {
        ui.text(row.rule.effect, { size = 10.5, weight = "semibold", color = effectColor(row.rule.effect) }),
        ui.badge({ text = originLabel(row.origin) }),
    }))
end

local function savedRow(row: SavedRow, now: number, i18n: I18n): ui.Node
    local note = relativeAge(row.created, now, i18n)
    if #row.flags > 0 then
        note = note .. " · " .. table.concat(row.flags, " · ")
    end
    local control: ui.Node? = nil
    if #row.flags > 0 then
        control = ui.badge({ text = "BROAD" })
    end
    return ui.settingsRow({
        id = "saved-" .. row.id,
        title = row.action .. " · " .. row.resource,
        description = note,
    }, control)
end

local function subagentRow(row: SubagentRow): ui.Node
    local note = row.mode .. " · "
    if #row.escalations == 0 then
        note = note .. "same or stricter"
    else
        local labels: { string } = {}
        for index, item in row.escalations do
            if index <= 3 then
                table.insert(labels, item.label)
            end
        end
        note = note .. table.concat(labels, ", ")
        if #row.escalations > 3 then
            note = note .. " +" .. tostring(#row.escalations - 3)
        end
    end
    local control: ui.Node? = nil
    if #row.escalations > 0 then
        control = ui.badge({ text = tostring(#row.escalations) .. " looser" })
    end
    return ui.settingsRow({ id = "subagent-" .. row.id, title = row.id, description = note }, control)
end

return plugin.defineWindow(function(ctx)
    local Server = ctx:GetService("Server")
    local Sessions = ctx:GetService("Sessions")
    local Layout = ctx:GetService("Layout")
    local App = ctx:GetService("App")
    local System = ctx:GetService("System")
    local I18n = ctx:GetService("I18n")
    local Toast = ctx:GetService("Toast")

    local changed = ctx:CreateSignal()
    local state: Inspection? = nil
    local failure: string? = nil
    local loading = false
    local showAll = false
    local running = true

    ctx.Disposing:Connect(function()
        running = false
    end)

    local function getJson(path: string): (any?, string?)
        local response = Server:RequestAsync("GET", path)
        if not response.ok then
            return nil, response.error or ("HTTP " .. tostring(response.status))
        end
        return response.json, nil
    end

    -- The server takes the workspace as a query parameter; RequestAsync takes a whole path,
    -- query string included.
    local function located(base: string, directory: string): string
        return base .. "?location%5Bdirectory%5D=" .. Server:EncodeUri(directory)
    end

    local function load()
        local session = Sessions:Routed()
        if session == nil then
            state = nil
            failure = nil
            changed:Fire()
            return
        end

        local sessionID = session.id
        local directory = session.directory
        local preferred = session.agent
        local projectID = session.projectId
        local notes: { string } = {}

        local agentRaw, agentError = getJson(located("/api/agent", directory))
        if agentError ~= nil then
            table.insert(notes, "Could not read /api/agent: " .. agentError)
        end
        local configRaw, configError = getJson(located("/api/config", directory))
        if configError ~= nil then
            table.insert(notes, "Could not read /api/config: " .. configError)
        end

        local savedRows: { SavedRow } = {}
        local surface: "http" | "unavailable" = "unavailable"
        if projectID == nil then
            table.insert(notes, "No project id for this session, so saved approvals could not be asked for.")
        else
            local savedRaw, savedError = getJson("/api/permission/saved?projectID=" .. Server:EncodeUri(projectID))
            if savedError ~= nil then
                table.insert(notes, "Could not read saved approvals: " .. savedError)
            else
                savedRows = readSaved(savedRaw)
                surface = "http"
            end
        end

        local pendingRaw = getJson("/api/permission/session?sessionID=" .. Server:EncodeUri(sessionID))
        local pendingCount = #listOf(pendingRaw)

        -- The window may have routed another session while those requests were in flight.
        local routed = Sessions:Routed()
        if routed == nil or routed.id ~= sessionID then
            return
        end

        local agents = normalizeAgents(agentRaw)
        if agentError ~= nil and agentRaw == nil then
            failure = "Could not read /api/agent: " .. agentError
            changed:Fire()
            return
        end
        local docs, policies = readConfig(configRaw)

        local current: AgentRow? = nil
        for _, agent in agents do
            if agent.id == preferred then
                current = agent
                break
            end
        end
        if current == nil and #agents > 0 then
            current = agents[1]
        end

        local agentID = "build"
        if current ~= nil then
            agentID = current.id
        elseif preferred ~= nil then
            agentID = preferred
        end

        -- The server's own fallback for an agent it cannot resolve is deny-everything.
        local configured: { rules.Rule } = {}
        if current ~= nil then
            for _, rule in current.rules do
                table.insert(configured, rule)
            end
        else
            local denied: rules.Rule = { action = "*", resource = "*", effect = "deny" }
            table.insert(configured, denied)
        end
        if current == nil then
            table.insert(notes, "The server listed no agents for this location, so the rule list is empty.")
        end

        local set: rules.RuleSet = {
            agentID = agentID,
            configured = configured,
            -- This half does not read GET /api/session/{id}, so it has no session-level rules
            -- to append; the Electron half does.
            sessionRules = 0,
            saved = savedRules(savedRows),
            policies = policies,
            docs = docs,
            caseInsensitivePaths = App.Platform == "macos",
        }

        local probes = rules.buildProbes(directory, rules.homeOf(directory))
        local verdicts = rules.verdicts(probes, set)

        local subagents: { SubagentRow } = {}
        for _, agent in agents do
            if agent.id ~= agentID and (agent.mode == "subagent" or agent.mode == "all") then
                local child: rules.RuleSet = {
                    agentID = agent.id,
                    configured = agent.rules,
                    sessionRules = 0,
                    saved = set.saved,
                    policies = set.policies,
                    docs = set.docs,
                    caseInsensitivePaths = set.caseInsensitivePaths,
                }
                table.insert(subagents, {
                    id = agent.id,
                    mode = agent.mode,
                    hidden = agent.hidden,
                    ruleCount = #agent.rules,
                    escalations = rules.escalations(probes, set, child),
                })
            end
        end
        table.sort(subagents, function(left: SubagentRow, right: SubagentRow): boolean
            local leftCount = #left.escalations
            local rightCount = #right.escalations
            if leftCount ~= rightCount then
                return leftCount > rightCount
            end
            return left.id < right.id
        end)

        local mode = "unknown"
        if current ~= nil then
            mode = current.mode
        end

        state = {
            sessionID = sessionID,
            directory = directory,
            projectID = projectID,
            agentID = agentID,
            agentMode = mode,
            sessionRuleCount = 0,
            rules = rules.ruleRows(set),
            verdicts = verdicts,
            saved = savedRows,
            subagents = subagents,
            pending = pendingCount,
            surface = surface,
            notes = notes,
            at = System:Now(),
        }
        failure = nil
        changed:Fire()
    end

    local function refresh()
        if loading then
            return
        end
        loading = true
        changed:Fire()
        -- RequestAsync answers with ok = false rather than raising, but one unexpected error
        -- must not stop every later poll: Luau's pcall is yieldable.
        local ok, problem = pcall(load)
        loading = false
        if not ok then
            failure = tostring(problem)
        end
        changed:Fire()
    end

    -- Fetch on open and on a timer, never in a render: RequestAsync yields, a render may not.
    task.spawn(function()
        while running do
            local session = Sessions:Routed()
            if session ~= nil then
                local stale = true
                local shown = state
                if shown ~= nil then
                    stale = shown.sessionID ~= session.id
                end
                if stale or Layout:PanelState("main", session.id) ~= "closed" then
                    task.spawn(refresh)
                end
            end
            task.wait(POLL_SECONDS)
        end
    end)

    Sessions.RoutedChanged:Connect(function()
        showAll = false
        task.spawn(refresh)
    end)

    local function open()
        if Sessions:Routed() == nil then
            Toast:Info("Capabilities", "Open a session first")
            return
        end
        Layout:TogglePanel("main")
        task.spawn(refresh)
    end

    ctx:AddCommand({
        id = "open",
        title = "Capabilities: inspect permissions",
        description = "What this session can read, write and run, and which rule decides it",
        keywords = "capabilities permissions rules saved approvals security inspect",
        group = "Capabilities",
        section = "navigation",
        bind = "mod+shift+k",
        run = open,
    })

    ctx:AddMenuItem({
        menu = "session.panel",
        id = "capabilities",
        title = "Capabilities",
        icon = "shield",
        order = 130,
        run = open,
    })

    ctx:AddPanel({
        id = "main",
        title = "Capabilities",
        description = "What this session can read, write and run",
        icon = "shield",
        order = 130,
        width = 380,
        render = function(view, props)
            local version = `{changed:Version()}:{props.sessionId}:{tostring(showAll)}:{tostring(loading)}`
            return view:Memo("capabilities", version, function()
                local inspection = state
                local children: { ui.Node } = {}

                local agentLabel = "…"
                local counts = ""
                if inspection ~= nil then
                    agentLabel = inspection.agentID
                    counts = tostring(#inspection.rules) .. " rules"
                    if inspection.sessionRuleCount > 0 then
                        counts = counts .. " · +" .. tostring(inspection.sessionRuleCount) .. " session"
                    end
                end

                table.insert(children, ui.row({ align = "center", gap = 8 }, {
                    ui.col({ gap = 2, grow = 1, minW = 0 }, {
                        ui.row({ align = "baseline", gap = 6 }, {
                            ui.text("Capabilities", { size = 15, weight = "semibold" }),
                            ui.text(agentLabel, WEAK),
                        }),
                        ui.text(counts, MUTED),
                    }),
                    ui.button({
                        text = if loading then "Reading…" else "Refresh",
                        size = "small",
                        variant = "ghost",
                        disabled = loading,
                        onPress = view:Handler(function()
                            refresh()
                        end),
                    }),
                }))
                table.insert(children, ui.divider({}))

                if failure ~= nil then
                    table.insert(children, ui.text("Couldn't read permissions. " .. failure, {
                        size = 12,
                        color = "status-danger",
                    }))
                elseif inspection == nil then
                    table.insert(children, ui.text("Reading permissions…", MUTED))
                else
                    for _, note in inspection.notes do
                        table.insert(children, ui.text(note, { size = 11.5, color = "status-warning" }))
                    end

                    table.insert(children, section("Paths", inspection.directory))
                    for _, item in inspection.verdicts do
                        if item.probe.kind == "path" then
                            table.insert(children, verdictRow(item))
                        end
                    end

                    table.insert(children, section("Commands", nil))
                    for _, item in inspection.verdicts do
                        if item.probe.kind == "command" then
                            table.insert(children, verdictRow(item))
                        end
                    end

                    table.insert(children, section("Session rules", tostring(#inspection.rules) .. " in order"))
                    if #inspection.rules > INITIAL_RULES then
                        table.insert(children, ui.button({
                            text = if showAll then "Show fewer" else "Show all " .. tostring(#inspection.rules),
                            size = "small",
                            variant = "ghost",
                            onPress = view:Handler(function()
                                showAll = not showAll
                                changed:Fire()
                            end),
                        }))
                    end
                    for _, row in inspection.rules do
                        if showAll or row.index <= INITIAL_RULES then
                            table.insert(children, ruleRow(row))
                        end
                    end

                    local flagged = 0
                    for _, row in inspection.saved do
                        if #row.flags > 0 then
                            flagged += 1
                        end
                    end
                    local savedNote = tostring(#inspection.saved) .. " for this project"
                    if flagged > 0 then
                        savedNote = savedNote .. " · " .. tostring(flagged) .. " broad"
                    end
                    if inspection.pending > 0 then
                        savedNote = savedNote .. " · " .. tostring(inspection.pending) .. " pending now"
                    end
                    table.insert(children, section("Saved approvals", savedNote))

                    if #inspection.saved == 0 then
                        local empty = "None: nothing is pre-approved for this project yet."
                        if inspection.surface == "unavailable" then
                            empty = "Not readable from this plugin on this build."
                        end
                        table.insert(children, ui.text(empty, MUTED))
                    else
                        local now = System:Now()
                        for _, row in inspection.saved do
                            table.insert(children, savedRow(row, now, I18n))
                        end
                    end

                    local weaker = 0
                    for _, row in inspection.subagents do
                        if #row.escalations > 0 then
                            weaker += 1
                        end
                    end
                    local subNote = tostring(#inspection.subagents)
                    if weaker > 0 then
                        subNote = subNote .. " · " .. tostring(weaker) .. " with more than this agent"
                    end
                    table.insert(children, section("Subagents", subNote))
                    if #inspection.subagents == 0 then
                        table.insert(children, ui.text("This agent can launch no subagents.", MUTED))
                    else
                        for _, row in inspection.subagents do
                            table.insert(children, subagentRow(row))
                        end
                    end
                end

                return ui.col({ w = "full", h = "full", gap = 6, pad = 10, scrollY = true }, children)
            end)
        end,
    })
end)
