--!strict
-- Review inbox: the sessions with unread activity, newest first, beside the conversation.
--
-- Rune has no writable `time.viewed`, so the panel keeps its own marks in a store, exactly as
-- the Electron half (src/gui.tsx) does: `readAt` is when a session was last read here, and
-- `keep` pins a row so it survives being opened.

local plugin = require("@opencode/plugin")
local ui = require("@opencode/ui")

type Marks = {
    readAt: { [string]: number },
    keep: { [string]: number },
}

type Row = {
    id: string,
    server: string,
    title: string,
    directory: string,
    agent: string?,
    updated: number,
    unread: boolean,
    kept: boolean,
    busy: boolean,
}

local PAGE = 50
local POLL_SECONDS = 4

local WEAK = table.freeze({ size = 11.5, color = "text-weak" })
local STRONG = table.freeze({ size = 13, weight = "semibold" })
local DOT = table.freeze({ w = 8, h = 8, radius = 4, fill = "accent" })

local function clone(marks: Marks): Marks
    return { readAt = table.clone(marks.readAt), keep = table.clone(marks.keep) }
end

local function relativeAge(updated: number, now: number): string
    local seconds = math.max(0, now - updated) / 1000
    if seconds < 60 then
        return "now"
    elseif seconds < 3600 then
        return `{math.floor(seconds / 60)}m`
    elseif seconds < 86400 then
        return `{math.floor(seconds / 3600)}h`
    end
    return `{math.floor(seconds / 86400)}d`
end

local function matches(row: Row, needle: string): boolean
    if needle == "" then
        return true
    end
    if row.title:lower():find(needle, 1, true) ~= nil then
        return true
    end
    if row.directory:lower():find(needle, 1, true) ~= nil then
        return true
    end
    local agent = row.agent
    return agent ~= nil and agent:lower():find(needle, 1, true) ~= nil
end

return plugin.defineWindow(function(ctx)
    local Sessions = ctx:GetService("Sessions")
    local Tabs = ctx:GetService("Tabs")
    local Store = ctx:GetService("Store")
    local Layout = ctx:GetService("Layout")
    local System = ctx:GetService("System")

    local marksStore = Store:Value("marks", { readAt = {}, keep = {} } :: Marks)
    local changed = ctx:CreateSignal()
    local filter = ctx:CreateEditor("")
    local limit = PAGE
    local running = true

    ctx.Disposing:Connect(function()
        running = false
    end)

    -- A cheap tick: the list is read in the render, so a poll only has to ask for a redraw.
    task.spawn(function()
        while running do
            task.wait(POLL_SECONDS)
            changed:Fire()
        end
    end)

    local function rows(): { Row }
        local now = System:Now()
        local marks = marksStore:Get()
        local out: { Row } = {}
        for _, session in Sessions:List() do
            local updated = session.updated
            if session.parentId == nil and updated ~= nil then
                local read = marks.readAt[session.id] or 0
                local kept = (marks.keep[session.id] or 0) > 0
                table.insert(out, {
                    id = session.id,
                    server = session.serverId,
                    title = session.title,
                    directory = session.directory,
                    agent = session.agent,
                    updated = updated,
                    unread = kept or updated > read,
                    kept = kept,
                    busy = session.busy,
                })
            end
        end
        table.sort(out, function(a: Row, b: Row): boolean
            return a.updated > b.updated
        end)
        return out
    end

    local function open(row: Row)
        local marks = clone(marksStore:Get())
        marks.readAt[row.id] = System:Now()
        marksStore:Set(marks)
        Tabs:Open({ server = row.server, sessionId = row.id, focus = true })
        changed:Fire()
    end

    local function markRead(row: Row)
        local marks = clone(marksStore:Get())
        marks.readAt[row.id] = System:Now()
        marks.keep[row.id] = 0
        marksStore:Set(marks)
        changed:Fire()
    end

    local function keep(row: Row)
        local marks = clone(marksStore:Get())
        marks.keep[row.id] = System:Now()
        marksStore:Set(marks)
        changed:Fire()
    end

    ctx:AddCommand({
        id = "open",
        title = "Review: open the inbox",
        description = "Sessions with unread activity, newest first",
        keywords = "review inbox unread sessions activity",
        group = "Review",
        section = "navigation",
        bind = "mod+shift+i",
        run = function()
            Layout:TogglePanel("main")
        end,
    })

    ctx:AddMenuItem({
        menu = "session.panel",
        id = "inbox",
        title = "Review inbox",
        icon = "checklist",
        order = 120,
        run = function()
            Layout:TogglePanel("main")
        end,
    })

    ctx:AddPanel({
        id = "main",
        title = "Review inbox",
        description = "Sessions with unread activity",
        icon = "checklist",
        order = 120,
        width = 380,
        render = function(view, props)
            local version = `{changed:Version()}:{filter:Version()}:{marksStore:Version()}:{limit}:{props.sessionId}`
            return view:Memo("inbox", version, function()
                local needle = filter:Text():lower():gsub("^%s+", ""):gsub("%s+$", "")
                local all = rows()
                local visible: { Row } = {}
                local unread = 0
                for _, row in all do
                    if row.unread then
                        unread += 1
                    end
                    if matches(row, needle) then
                        table.insert(visible, row)
                    end
                end

                local now = System:Now()
                local children: { ui.Node } = {}
                table.insert(children, ui.row({ align = "center", gap = 8 }, {
                    ui.text("Review", { size = 15, weight = "semibold" }),
                    ui.text(`{unread} unread · {#all} session(s)`, WEAK),
                }))
                table.insert(children, ui.field({
                    label = "Filter",
                    editor = filter,
                    placeholder = "title, folder or agent",
                }))

                if #visible == 0 then
                    table.insert(children, ui.text(
                        if #all == 0 then "No sessions yet." else "Nothing matches that filter.",
                        { size = 12.5, color = "text-weak" }
                    ))
                end

                local shown = 0
                for _, row in visible do
                    if shown < limit then
                        shown += 1
                        local meta = row.directory
                        if row.agent ~= nil then
                            meta = row.agent .. " · " .. meta
                        end
                        if row.busy then
                            meta = meta .. " · working"
                        end
                        table.insert(children, ui.row({ gap = 8, align = "center", py = 6, key = row.id }, {
                            if row.unread then ui.box(DOT) else ui.box({ w = 8, h = 8 }),
                            ui.col({ gap = 2, grow = 1, minW = 0 }, {
                                ui.row({ align = "center", gap = 8 }, {
                                    ui.text(row.title, STRONG),
                                    ui.text(relativeAge(row.updated, now), WEAK),
                                }),
                                ui.text(meta, WEAK),
                            }),
                            ui.button({
                                text = if row.kept then "Kept" else "Keep",
                                size = "small",
                                variant = "ghost",
                                onPress = view:Handler(function()
                                    keep(row)
                                end),
                            }),
                            ui.button({
                                text = "Read",
                                size = "small",
                                variant = "ghost-muted",
                                onPress = view:Handler(function()
                                    markRead(row)
                                end),
                            }),
                            ui.button({
                                text = "Open",
                                size = "small",
                                variant = "neutral",
                                onPress = view:Handler(function()
                                    open(row)
                                end),
                            }),
                        }))
                        table.insert(children, ui.divider({}))
                    end
                end

                if #visible > limit then
                    table.insert(children, ui.button({
                        text = `Show {#visible - limit} more`,
                        variant = "ghost",
                        onPress = view:Handler(function()
                            limit += PAGE
                            changed:Fire()
                        end),
                    }))
                end

                return ui.col({ w = "full", h = "full", gap = 8, pad = 10, scrollY = true }, children)
            end)
        end,
    })
end)
