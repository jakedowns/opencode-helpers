--!strict
-- Nudges: the gate's telemetry for the session in front — its state as chips, the counts the
-- gate keeps, and the recent decisions, newest first.
--
-- Rune half of packages/nudge-opencode. The Electron half is src/gui.tsx; both read the same
-- server RPC (id "opencode-nudge", method "nudgeTelemetry") and draw the same fields. The
-- panel polls in a task, never in a render, and fires a signal so the memo rebuilds.
--
-- What this half leaves out: the mute / purge / test / clear-log buttons, because their RPC
-- methods change state this read-only panel does not own. The README says what else differs.

local plugin = require("@opencode/plugin")
local ui = require("@opencode/ui")

type Standing = {
    severity: string,
    source: string,
    text: string,
    at: number,
}

type Snapshot = {
    engine: string,
    mutedUntil: number,
    standing: Standing?,
    fires: number,
    lastReminderAt: number,
    lastProgressAt: number,
    gapMs: number,
    graceMs: number,
    capPerSession: number,
    health: any,
    usage: { any },
    graceByType: { [string]: number },
    graceWindows: { [string]: number },
    logBytes: number,
    events: { any },
    counts: { [string]: number },
    at: number,
}

type CacheEntry = {
    data: Snapshot?,
    error: string,
    delayed: boolean,
    loading: boolean,
}

type Chip = {
    label: string,
    tone: string,
    help: string,
}

type Count = {
    key: string,
    value: number,
}

local RPC_ID = "opencode-nudge"
local RPC_METHOD = "nudgeTelemetry"
local LIMIT = 60
local POLL_SECONDS = 15
local REQUEST_TIMEOUT = 8

local WEAK = table.freeze({ size = 12, color = "text-weak" })
local TINY = table.freeze({ size = 11, color = "text-weaker" })
local CAPTION = table.freeze({ size = 11, color = "text-faint" })
local MONO = table.freeze({ size = 11, color = "text-weak" })

local TONE: { [string]: string } = {
    success = "status-success",
    warning = "status-warning",
    danger = "status-danger",
    accent = "status-info",
}

local INBOUND: { [string]: boolean } = {
    transition = true,
    compliance = true,
    ["nudge-touch"] = true,
    ["nudge-clear"] = true,
    ["nudge-reset"] = true,
    ["nudge-mute"] = true,
    ["nudge-unmute"] = true,
    subagent = true,
}

local OUTBOUND: { [string]: boolean } = {
    nudge = true,
    reminder = true,
    strict = true,
    ["wall-clock"] = true,
    ["idle-reminder"] = true,
    ["relay-hint"] = true,
    ["say-nudge"] = true,
    unhinged = true,
    ["custom-nudge"] = true,
}

local function num(value: any): number
    return if type(value) == "number" then value else 0
end

local function textOf(value: any): string
    return if type(value) == "string" then value else ""
end

local function mapOf(value: any): { [string]: number }
    if type(value) ~= "table" then
        return {}
    end
    return value
end

local function listOf(value: any): { any }
    if type(value) ~= "table" then
        return {}
    end
    return value
end

local function formatBytes(bytes: number): string
    if bytes <= 0 then
        return "0 B"
    elseif bytes < 1024 then
        return `{bytes} B`
    elseif bytes < 1024 * 1024 then
        return string.format("%.1f KiB", bytes / 1024)
    end
    return string.format("%.1f MiB", bytes / (1024 * 1024))
end

--- An ISO-8601 timestamp as Unix milliseconds, without a date library.
--- Days-from-civil after Howard Hinnant's algorithm.
local function isoMs(text: string): number?
    local y, mo, d, h, mi, s = text:match("^(%d%d%d%d)%-(%d%d)%-(%d%d)T(%d%d):(%d%d):(%d%d)")
    if not y then
        return nil
    end
    local year = tonumber(y) :: number
    local month = tonumber(mo) :: number
    local day = tonumber(d) :: number
    local hour = tonumber(h) :: number
    local minute = tonumber(mi) :: number
    local second = tonumber(s) :: number
    local shifted = year - (if month <= 2 then 1 else 0)
    local era = math.floor(shifted / 400)
    local yoe = shifted - era * 400
    local doy = math.floor((153 * (month + (if month > 2 then -3 else 9)) + 2) / 5) + day - 1
    local doe = yoe * 365 + math.floor(yoe / 4) - math.floor(yoe / 100) + doy
    local days = era * 146097 + doe - 719468
    return ((days * 24 + hour) * 60 + minute) * 60000 + second * 1000
end

--- An event's timestamp: epoch milliseconds, or an ISO string from the log.
local function eventMs(event: any): number?
    if type(event) ~= "table" then
        return nil
    end
    local ts = event.ts
    if type(ts) == "number" then
        return ts
    elseif type(ts) == "string" then
        return isoMs(ts)
    end
    local at = event.at
    if type(at) == "number" then
        return at
    end
    return nil
end

local function ageLabel(ms: number, now: number): string
    local seconds = math.max(0, math.floor((now - ms) / 1000))
    if seconds < 60 then
        return `{seconds}s`
    elseif seconds < 3600 then
        return `{math.floor(seconds / 60)}m`
    elseif seconds < 86400 then
        return `{math.floor(seconds / 3600)}h`
    end
    return `{math.floor(seconds / 86400)}d`
end

local function shortDuration(ms: number): string
    local seconds = math.max(0, math.ceil(ms / 1000))
    if seconds < 60 then
        return `{seconds}s`
    end
    local minutes = math.ceil(seconds / 60)
    if minutes < 60 then
        return `{minutes}m`
    end
    local hours = math.floor(minutes / 60)
    local rest = minutes % 60
    return if rest > 0 then `{hours}h {rest}m` else `{hours}h`
end

local function shortMs(ms: number): string
    if ms <= 0 then
        return "—"
    elseif ms < 1000 then
        return `{math.round(ms)}ms`
    end
    return string.format("%.1fs", ms / 1000)
end

local function severityTone(severity: string): string
    if severity == "block" then
        return "danger"
    elseif severity == "warn" then
        return "warning"
    end
    return "accent"
end

local function topCounts(source: any, limit: number): { Count }
    local rows: { Count } = {}
    if type(source) == "table" then
        for key, value in source do
            if type(key) == "string" and type(value) == "number" then
                table.insert(rows, { key = key, value = value })
            end
        end
    end
    table.sort(rows, function(a: Count, b: Count): boolean
        if a.value == b.value then
            return a.key < b.key
        end
        return a.value > b.value
    end)
    local out: { Count } = {}
    for index = 1, math.min(limit, #rows) do
        out[index] = rows[index]
    end
    return out
end

local function joinCounts(rows: { Count }): string
    local parts: { string } = {}
    for _, row in rows do
        table.insert(parts, `{row.key} {row.value}`)
    end
    if #parts == 0 then
        return "—"
    end
    return table.concat(parts, " · ")
end

local function eventSubagent(event: any): string
    if type(event) ~= "table" then
        return ""
    end
    local named = event.subagent
    if type(named) == "string" and named ~= "" then
        return named
    end
    local id = textOf(event.id)
    local stripped = id:match("([^:]+)$") or id
    if stripped:sub(1, 9) == "subagent-" then
        return "subagent"
    end
    return ""
end

local function eventDirection(event: any): string
    local name = textOf(event.event)
    if INBOUND[name] then
        return "in"
    elseif OUTBOUND[name] then
        return "out"
    end
    return ""
end

local function clip(text: string, limit: number): string
    if #text > limit then
        return text:sub(1, limit - 1) .. "…"
    end
    return text
end

--- One line of what a gate decision carried, in the Electron panel's order.
local function eventSummary(event: any): string
    if type(event) ~= "table" then
        return ""
    end
    local parts: { string } = {}
    local producer = textOf(event.producer)
    if producer == "" then
        producer = textOf(event.source)
    end
    if producer ~= "" then
        table.insert(parts, producer)
    end
    local id = textOf(event.id)
    if id ~= "" then
        local tail = id:match("([^:]+)$") or id
        table.insert(parts, clip(tail, 28))
    end
    if type(event.to) == "string" and event.to ~= "" then
        local rawFrom = if event.transitionFrom ~= nil then event.transitionFrom else event.from
        local from = if type(rawFrom) == "string" and rawFrom ~= "" then rawFrom else "new"
        local count = if type(event.transitionCount) == "number" and event.transitionCount > 1
            then ` ×{event.transitionCount}`
            else ""
        table.insert(parts, `{from} → {event.to}{count}`)
    end
    local action = textOf(event.action)
    if action ~= "" then
        table.insert(parts, action)
    end
    if type(event.count) == "number" then
        table.insert(parts, `#{event.count}`)
    end
    local severity = textOf(event.severity)
    if severity ~= "" then
        table.insert(parts, severity)
    end
    local delivery = textOf(event.delivery)
    if delivery ~= "" then
        table.insert(parts, delivery)
    end
    local reason = textOf(event.reason)
    if reason ~= "" then
        table.insert(parts, reason)
    end
    if type(event.suppressed) == "string" then
        table.insert(parts, `suppressed: {event.suppressed}`)
    end
    if event.deduped == true then
        table.insert(parts, "deduped")
    end
    if type(event.minutes) == "number" then
        table.insert(parts, `{event.minutes}m`)
    end
    local agent = textOf(event.agent)
    if agent ~= "" then
        table.insert(parts, agent)
    end
    local tool = textOf(event.tool)
    if tool ~= "" then
        table.insert(parts, tool)
    end
    local description = textOf(event.description)
    if description ~= "" then
        table.insert(parts, clip(description, 80))
    end
    return table.concat(parts, " · ")
end

local function eventText(event: any): string
    if type(event) ~= "table" then
        return ""
    end
    return clip(textOf(event.text), 240)
end

--- Fold repeated status transitions into one row with a count, as the Electron panel does.
local function feedRows(events: { any }, showTransitions: boolean): { any }
    local rows: { any } = {}
    for _, event in events do
        if type(event) == "table" then
            if event.event == "transition" then
                if showTransitions then
                    local previous = rows[#rows]
                    if previous ~= nil and previous.event == "transition" and previous.id == event.id then
                        previous.transitionCount = (previous.transitionCount or 1) + 1
                        previous.transitionFrom = if type(event.from) == "string" then event.from else "new"
                    else
                        local copy = table.clone(event)
                        copy.transitionCount = 1
                        copy.transitionFrom = if type(event.from) == "string" then event.from else "new"
                        table.insert(rows, copy)
                    end
                end
            else
                table.insert(rows, event)
            end
        end
    end
    return rows
end

local function standingOf(value: any): Standing?
    if type(value) ~= "table" then
        return nil
    end
    local body = textOf(value.text)
    if body == "" then
        return nil
    end
    return {
        severity = if type(value.severity) == "string" then value.severity else "info",
        source = textOf(value.source),
        text = body,
        at = num(value.at),
    }
end

local function snapshotOf(raw: any, now: number): Snapshot
    return {
        engine = if type(raw.engine) == "string" then raw.engine else "shared",
        mutedUntil = num(raw.mutedUntil),
        standing = standingOf(raw.standing),
        fires = num(raw.fires),
        lastReminderAt = num(raw.lastReminderAt),
        lastProgressAt = num(raw.lastProgressAt),
        gapMs = num(raw.gapMs),
        graceMs = num(raw.graceMs),
        capPerSession = num(raw.capPerSession),
        health = if type(raw.health) == "table" then raw.health else {},
        usage = listOf(raw.usage),
        graceByType = mapOf(raw.graceByType),
        graceWindows = mapOf(raw.graceWindows),
        logBytes = num(raw.logBytes),
        events = listOf(raw.events),
        counts = mapOf(raw.counts),
        at = now,
    }
end

--- The gate state as chips: mute, standing reminder, grace windows, gap and cap.
--- Falls back to one "listening" chip when none applies.
local function stateChips(data: Snapshot, now: number): { Chip }
    local chips: { Chip } = {}
    if data.mutedUntil > now then
        table.insert(chips, {
            label = `muted • {shortDuration(data.mutedUntil - now)} remaining`,
            tone = "warning",
            help = "Non-block reminders are muted; block reminders still fire",
        })
    end
    local standing = data.standing
    if standing ~= nil and standing.at > 0 then
        table.insert(chips, {
            label = `nudged • {shortDuration(now - standing.at)} ago`,
            tone = severityTone(standing.severity),
            help = `Standing {standing.severity} reminder from {standing.source}`,
        })
    end
    if data.graceMs > 0 then
        local order: { string } = { "say", "progress.tree", "progress.stale" }
        local known: { [string]: boolean } = { say = true, ["progress.tree"] = true, ["progress.stale"] = true }
        local extra: { string } = {}
        for key, count in data.graceByType do
            if type(key) == "string" and count > 0 and not known[key] then
                table.insert(extra, key)
            end
        end
        table.sort(extra)
        for _, key in extra do
            table.insert(order, key)
            known[key] = true
        end
        for _, key in order do
            local at = data.graceWindows[key] or 0
            if at > 0 then
                local elapsed = now - at
                if elapsed >= 0 and elapsed < data.graceMs then
                    local skipped = data.graceByType[key] or 0
                    local word = if skipped == 1 then "nudge" else "nudges"
                    table.insert(chips, {
                        label = `grace {key} • {shortDuration(data.graceMs - elapsed)} left`,
                        tone = "success",
                        help = `{skipped} {word} skipped for {key} during this grace window`,
                    })
                end
            end
        end
    end
    if data.gapMs > 0 and data.lastReminderAt > 0 then
        local elapsed = now - data.lastReminderAt
        if elapsed >= 0 and elapsed < data.gapMs then
            table.insert(chips, {
                label = `gap • {shortDuration(data.gapMs - elapsed)} left`,
                tone = "accent",
                help = "Global gap since the last reminder; non-block reminders wait",
            })
        end
    end
    if data.capPerSession > 0 and data.fires >= data.capPerSession then
        table.insert(chips, {
            label = `capped • {data.fires}/{data.capPerSession}`,
            tone = "danger",
            help = "Per-stretch fire cap reached until the next progress write",
        })
    end
    if #chips == 0 then
        table.insert(chips, {
            label = "listening",
            tone = "success",
            help = "No mute, standing nudge, grace, gap, or cap",
        })
    end
    return chips
end

local function usageLabel(tool: string): string
    if tool == "say" then
        return "notes"
    elseif tool == "progress" then
        return "updates"
    elseif tool == "relay" then
        return "runs"
    end
    return "uses"
end

local function chipNode(chip: Chip): ui.Node
    local ink = TONE[chip.tone] or "border-weak"
    return ui.box(
        { px = 5, py = 1, radius = 4, border = ink, color = ink, help = chip.help },
        { ui.text(chip.label, { size = 11 }) }
    )
end

return plugin.defineWindow(function(ctx)
    local Server = ctx:GetService("Server")
    local Sessions = ctx:GetService("Sessions")
    local Layout = ctx:GetService("Layout")
    local System = ctx:GetService("System")

    local cache: { [string]: CacheEntry } = {}
    local attention: { [string]: number } = {}
    local seenAt: { [string]: number } = {}
    local showTransitions = false
    local changed = ctx:CreateSignal()
    local running = true

    ctx.Disposing:Connect(function()
        running = false
    end)

    local function entryFor(sessionId: string): CacheEntry
        local entry = cache[sessionId]
        if entry == nil then
            entry = { data = nil, error = "", delayed = false, loading = false }
            cache[sessionId] = entry
        end
        return entry
    end

    --- Counts warn/block deliveries that landed since this panel was last looked at, for the
    --- tab title. A poll writes it; onFocus clears it, as the Electron panel's badge does.
    local function noteAttention(sessionId: string, data: Snapshot)
        local since = seenAt[sessionId]
        if since == nil then
            since = System:Now()
            seenAt[sessionId] = since
        end
        local newest = 0
        local fresh = 0
        for _, event in data.events do
            if type(event) == "table" then
                local severity = event.severity
                local delivery = event.delivery
                if (severity == "warn" or severity == "block") and type(delivery) == "string" and delivery ~= "" then
                    local at = eventMs(event)
                    if at ~= nil and at > since then
                        fresh += 1
                        if at > newest then
                            newest = at
                        end
                    end
                end
            end
        end
        if fresh > 0 then
            seenAt[sessionId] = math.max(since, newest)
            attention[sessionId] = math.min(99, (attention[sessionId] or 0) + fresh)
        end
    end

    local function refresh(sessionId: string)
        local entry = entryFor(sessionId)
        if entry.loading then
            return
        end
        entry.loading = true
        task.spawn(function()
            local finished = false
            local function finish(run: () -> ())
                if finished then
                    return
                end
                finished = true
                entry.loading = false
                run()
                changed:Fire()
            end

            -- A slow RPC is a stall, not a broken panel: keep the last snapshot and say so.
            task.delay(REQUEST_TIMEOUT, function()
                finish(function()
                    entry.delayed = true
                end)
            end)

            local ok, result = pcall(function()
                return Server:RpcAsync(RPC_ID, RPC_METHOD, { sessionID = sessionId, limit = LIMIT })
            end)
            if not ok then
                finish(function()
                    entry.error = tostring(result)
                    entry.delayed = false
                end)
                return
            end

            local response = result
            if type(response) ~= "table" then
                finish(function()
                    entry.error = "nudgeTelemetry returned nothing"
                    entry.delayed = false
                end)
                return
            end
            if not response.ok then
                local reason = textOf(response.error)
                if reason == "" then
                    reason = `request failed (status {num(response.status)})`
                end
                finish(function()
                    entry.error = reason
                    entry.delayed = false
                end)
                return
            end

            local raw = response.json
            if type(raw) ~= "table" then
                finish(function()
                    entry.error = `nudgeTelemetry returned no JSON (status {num(response.status)})`
                    entry.delayed = false
                end)
                return
            end
            -- The host may hand back the method's output directly or wrapped.
            local body = raw
            if type(body.output) == "table" then
                body = body.output
            elseif type(body.data) == "table" and type(body.data.output) == "table" then
                body = body.data.output
            end
            if type(body.engine) ~= "string" and type(body.events) ~= "table" and type(body.counts) ~= "table" then
                finish(function()
                    entry.error = "nudgeTelemetry returned an unexpected payload"
                    entry.delayed = false
                end)
                return
            end

            finish(function()
                local data = snapshotOf(body, System:Now())
                entry.data = data
                entry.error = ""
                entry.delayed = false
                noteAttention(sessionId, data)
            end)
        end)
    end

    task.spawn(function()
        while running do
            local routed = Sessions:Routed()
            if routed ~= nil then
                refresh(routed.id)
            end
            task.wait(POLL_SECONDS)
        end
    end)

    -- A routed change re-reads at once, instead of waiting for the next tick.
    Sessions.RoutedChanged:Connect(function(session)
        if session ~= nil then
            refresh(session.id)
        end
    end)

    ctx:AddCommand({
        id = "open",
        title = "Nudges: open the gate telemetry",
        description = "Nudge fires, gate decisions, and mute state",
        keywords = "nudges nudge gate telemetry reminders mute fires",
        group = "Nudges",
        section = "navigation",
        order = 140,
        bind = "mod+shift+n",
        requiresSession = true,
        run = function()
            Layout:TogglePanel("main")
        end,
    })

    ctx:AddMenuItem({
        menu = "session.panel",
        id = "nudge-telemetry",
        title = "Nudges",
        icon = "status",
        order = 140,
        description = "Nudge fires, gate decisions, and mute state",
        run = function()
            Layout:TogglePanel("main")
        end,
    })

    ctx:AddPanel({
        id = "main",
        title = "Nudges",
        description = "Nudge fires, gate decisions, and mute state",
        icon = "status",
        order = 140,
        width = 360,
        mobile = { title = "Nudges", order = 140, kind = "menu", icon = "status" },
        tabTitle = function(sessionId: string): string
            changed:Version()
            local count = attention[sessionId] or 0
            if count > 0 then
                return `Nudges · {count}`
            end
            return "Nudges"
        end,
        onFocus = function(props)
            -- Looking at the tab means the warnings in it are seen; the next poll counts
            -- only what lands from now on. A focus also refreshes a stale snapshot at once.
            seenAt[props.sessionId] = System:Now()
            if (attention[props.sessionId] or 0) > 0 then
                attention[props.sessionId] = 0
                changed:Fire()
            end
            refresh(props.sessionId)
        end,
        render = function(view, props)
            local version = `{changed:Version()}:{props.sessionId}:{showTransitions}`
            return view:Memo("nudges", version, function()
                local sessionId = props.sessionId
                local entry = cache[sessionId]
                local data = entry and entry.data or nil
                local errorText = entry and entry.error or ""
                local delayed = entry and entry.delayed or false
                local now = System:Now()
                local children: { ui.Node } = {}

                -- Header: the engine, the fire counts, and unread warn/block deliveries.
                local delayedNote = if delayed then " · delayed" else ""
                local header: { ui.Node } = {
                    ui.text(if data then data.engine else "loading", { size = 12, color = "text-weak" }),
                    ui.text(
                        if data
                            then `{data.fires} fires · {data.counts.nudge or 0} logged{delayedNote}`
                            else "reading telemetry",
                        TINY,
                        {
                            grow = 1,
                            truncate = true,
                            help = if data
                                then `{data.fires} adapter fires this process · {formatBytes(data.logBytes)} of log`
                                else nil,
                        }
                    ),
                }
                local unread = attention[sessionId] or 0
                if unread > 0 then
                    local word = if unread == 1 then "nudge" else "nudges"
                    table.insert(header, chipNode({
                        label = `{unread} new`,
                        tone = "warning",
                        help = `{unread} new warn/block {word} since this panel was last focused`,
                    }))
                end
                table.insert(children, ui.row({ align = "center", gap = 8, w = "full" }, header))
                table.insert(children, ui.divider({}))

                if data == nil then
                    table.insert(children, ui.text(
                        if errorText ~= ""
                            then "No snapshot yet. The gate did not answer."
                            else "Reading the gate's telemetry…",
                        WEAK
                    ))
                else
                    -- The gate's state, one chip each.
                    local chips: { ui.Node } = {}
                    for _, chip in stateChips(data, now) do
                        table.insert(chips, chipNode(chip))
                    end
                    table.insert(children, ui.row({ gap = 4, wrap = true, w = "full" }, chips))

                    -- What the log window counts, and how the gate is doing.
                    local health = data.health
                    local compliance = health.compliance
                    local samples = if type(compliance) == "table" then num(compliance.samples) else 0
                    local median = if type(compliance) == "table" then num(compliance.medianMs) else 0
                    local complianceNote = if samples == 0 then "" else ` · compliance {shortMs(median)} median`
                    table.insert(children, ui.col({ gap = 2, w = "full" }, {
                        ui.text(`counts {joinCounts(topCounts(data.counts, 6))}`, MONO),
                        ui.text(`fires {joinCounts(topCounts(health.bySource, 5))}`, {
                            size = 11,
                            color = "text-weak",
                            truncate = true,
                            help = "Applied reminders by producer in the current log window",
                        }),
                        ui.text(`rejects {joinCounts(topCounts(health.rejects, 5))}{complianceNote}`, {
                            size = 11,
                            color = "text-weak",
                            truncate = true,
                            help = "Suppressed attempts by reason, and how long the agent took to comply",
                        }),
                    }))

                    -- Nudges that landed, beside the agent's use of the tools they ask for.
                    if #data.usage > 0 then
                        local usageChildren: { ui.Node } = {
                            ui.text("nudges → agent usage", CAPTION),
                        }
                        for _, row in data.usage do
                            if type(row) == "table" then
                                local tool = textOf(row.tool)
                                local nudges = num(row.nudges)
                                local attempts = num(row.attempts)
                                local skipped = math.max(0, attempts - nudges)
                                local uses = row.uses
                                local used = if type(uses) == "number" then `{uses} {usageLabel(tool)}` else "—"
                                local skippedNote = if skipped == 0 then "" else ` · {skipped} skipped`
                                local reasons = joinCounts(topCounts(row.suppressed, 5))
                                table.insert(usageChildren, ui.row({ gap = 6, w = "full", align = "center" }, {
                                    ui.text(tool, TINY, { minW = 56, truncate = true }),
                                    ui.text(`{nudges} → {used}{skippedNote}`, {
                                        size = 11,
                                        color = "text-weak",
                                        grow = 1,
                                        truncate = true,
                                        help = if reasons == "—" then nil else `skipped {reasons}`,
                                    }),
                                }))
                            end
                        end
                        table.insert(children, ui.col({ gap = 2, w = "full" }, usageChildren))
                    end

                    -- Transitions are noisy: hidden by default, as in the Electron panel.
                    table.insert(children, ui.row({ gap = 4, w = "full" }, {
                        ui.button({
                            key = "transitions",
                            text = if showTransitions then "Hide transitions" else "Show transitions",
                            size = "small",
                            variant = "ghost",
                            help = if showTransitions
                                then "Hide transition rows"
                                else "Show transition rows (hidden by default)",
                            onPress = view:Handler(function()
                                showTransitions = not showTransitions
                                changed:Fire()
                            end),
                        }),
                        ui.button({
                            key = "refresh",
                            text = "Refresh",
                            size = "small",
                            variant = "ghost-muted",
                            disabled = entry ~= nil and entry.loading,
                            help = "Reads the gate's telemetry now; the panel also polls every 15 s",
                            onPress = view:Handler(function()
                                refresh(sessionId)
                            end),
                        }),
                    }))
                end

                if errorText ~= "" then
                    local failure: { ui.Node } = {
                        ui.text(errorText, { size = 11, color = "status-danger", grow = 1, wrap = true }),
                    }
                    if data ~= nil then
                        table.insert(failure, ui.button({
                            key = "retry",
                            text = "Retry",
                            size = "small",
                            variant = "ghost",
                            onPress = view:Handler(function()
                                refresh(sessionId)
                            end),
                        }))
                    end
                    table.insert(children, ui.row({ gap = 6, align = "center", w = "full" }, failure))
                end

                local standing = data and data.standing or nil
                if standing ~= nil and standing.at > 0 then
                    local ink = TONE[severityTone(standing.severity)] or "status-info"
                    table.insert(children, ui.row({
                        gap = 8,
                        align = "stretch",
                        w = "full",
                        pad = 6,
                        radius = 6,
                        fill = "surface-1",
                    }, {
                        ui.box({ w = 3, radius = 2, fill = ink }),
                        ui.col({ gap = 3, grow = 1, minW = 0 }, {
                            ui.row({ gap = 6, align = "center" }, {
                                ui.text(
                                    if standing.severity ~= "" then standing.severity else "reminder",
                                    { size = 11, weight = "semibold", color = ink }
                                ),
                                ui.text(standing.source, TINY, { grow = 1, truncate = true }),
                                ui.text(ageLabel(standing.at, now) .. " ago", CAPTION),
                            }),
                            ui.text(standing.text, { size = 12, wrap = true }),
                        }),
                    }))
                end

                if data ~= nil then
                    table.insert(children, ui.text("Shared adapter · recent gate decisions", CAPTION))
                    local rows = feedRows(data.events, showTransitions)
                    if #rows == 0 then
                        table.insert(children, ui.text("No nudge events for this session yet", WEAK))
                    else
                        for index, event in rows do
                            if type(event) == "table" then
                                local name = textOf(event.event)
                                local first: { ui.Node } = {}
                                local sub = eventSubagent(event)
                                if sub ~= "" then
                                    local subLabel = if sub == "subagent" then "[sub]" else `[sub {clip(sub, 13)}]`
                                    table.insert(first, ui.text(subLabel, {
                                        size = 11,
                                        weight = "bold",
                                        color = "avatar-purple",
                                        help = `Subagent: {sub}`,
                                    }))
                                end
                                local direction = eventDirection(event)
                                if direction ~= "" then
                                    table.insert(first, ui.text(`[{direction}]`, {
                                        size = 11,
                                        weight = "bold",
                                        color = if direction == "in" then "status-info" else "status-warning",
                                        help = if direction == "in"
                                            then "Inbound: an agent wrote progress or used the nudge tool"
                                            else "Outbound: a reminder or gate decision aimed at the agent",
                                    }))
                                end
                                table.insert(first, ui.text(
                                    if name ~= "" then name else "event",
                                    {
                                        size = 11,
                                        weight = "semibold",
                                        color = TONE[severityTone(textOf(event.severity))] or "text-base",
                                    }
                                ))
                                table.insert(first, ui.text(eventSummary(event), {
                                    size = 11,
                                    color = "text-weak",
                                    grow = 1,
                                    truncate = true,
                                    help = if textOf(event.id) ~= "" then eventSummary(event) else nil,
                                }))
                                local at = eventMs(event)
                                if at ~= nil then
                                    table.insert(first, ui.text(ageLabel(at, now), CAPTION))
                                end
                                local rowChildren: { ui.Node } = {
                                    ui.row({ gap = 6, align = "center", w = "full" }, first),
                                }
                                local body = eventText(event)
                                if body ~= "" then
                                    table.insert(rowChildren, ui.text(body, {
                                        size = 11,
                                        color = "text-weak",
                                        wrap = true,
                                    }))
                                end
                                table.insert(children, ui.col({
                                    key = `event-{index}`,
                                    gap = 2,
                                    py = 5,
                                    w = "full",
                                }, rowChildren))
                                table.insert(children, ui.divider({}))
                            end
                        end
                    end
                end

                return ui.col({ w = "full", h = "full", gap = 8, pad = 10, scrollY = true }, children)
            end)
        end,
    })
end)
