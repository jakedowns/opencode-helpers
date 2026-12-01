--!strict
-- Message search: a past session, found by what was said in it, opened at the matching message.
-- ⌘⌥P, or /search-messages <words>, or the palette's "Search messages in past sessions".
--
-- Rune half of packages/opencode-search. The Electron half is src/gui.tsx, and the search itself
-- runs on the server (src/index.ts): this half only asks it through the `jakedowns.search` RPC,
-- with the method, input and output src/rpc.ts defines.

local plugin = require("@opencode/plugin")
local ui = require("@opencode/ui")
local search = require("@self/search")

type Hit = search.Hit
type Status = "idle" | "loading" | "done" | "error"

--- The RPC src/rpc.ts defines: its id, and the one method that answers a query.
local RPC = "jakedowns.search"
local METHOD = "search"
--- How long typing pauses before the query is sent, as DEBOUNCE_MS in src/gui.tsx.
local DEBOUNCE_S = 0.14
--- How often, and how many times, the timeline is asked to scroll before giving up quietly.
local REVEAL_TRIES = 40
local REVEAL_WAIT_S = 0.05

local HINT = table.freeze({ size = 11.5, color = "text-weak" } :: UiTextProps)
local META = table.freeze({ size = 11.5, color = "text-weak", noWrap = true } :: UiTextProps)
local TITLE = table.freeze({
    size = 13,
    weight = "semibold",
    truncate = true,
    noWrap = true,
    grow = 1,
    minW = 0,
} :: UiTextProps)
local SNIPPET = table.freeze({
    size = 12,
    color = "text-weak",
    truncate = true,
    noWrap = true,
} :: UiTextProps)
local ROW = table.freeze({
    w = "full",
    h = 52,
    px = 8,
    gap = 8,
    align = "center",
    radius = 4,
    role = "button",
    hover = "surface-hover",
} :: UiBoxProps)

return plugin.defineWindow(function(ctx)
    local Server = ctx:GetService("Server")
    local Servers = ctx:GetService("Servers")
    local Tabs = ctx:GetService("Tabs")
    local Timeline = ctx:GetService("Timeline")
    local Dialog = ctx:GetService("Dialog")
    local Toast = ctx:GetService("Toast")

    local changed = ctx:CreateSignal()
    --- The one query field: made once, so a reopen keeps what was typed (and a hot reload keeps it).
    local queryField = ctx:CreateEditor("")

    local hits: { Hit } = {}
    local active = 1
    local failure = ""
    local status: Status = "idle"
    --- The server the current rows came from, so a hit opens on the server that knows it.
    local searchedOn: string? = nil
    --- Bumps with every new set of rows: the list's key, so a new answer starts at the top.
    local generation = 0
    --- The pending debounce, and which attempt is current: an older answer never wins.
    local timer: thread? = nil
    local attempt = 0

    local function statusNote(count: number): string
        if status == "loading" then
            return if count == 0 then "Searching…" else `{count} session(s) so far`
        elseif status == "done" then
            return if count == 0 then "Nothing for this." else `{count} session(s)`
        elseif status == "idle" then
            return "Type the words you remember."
        end
        return failure
    end

    local function ask(words: string, server: string?): (boolean, any)
        local options: ServerRequestOptions? = nil
        if server ~= nil then
            options = { server = server }
        end
        return pcall(function()
            return Server:RpcAsync(RPC, METHOD, { query = words }, options)
        end)
    end

    -- One query. The rows stay on screen while it is in flight, as the Electron dialog's do.
    local function fetch(mine: number, words: string)
        local server = Servers:Current()
        local ok, answer = ask(words, server)
        if mine ~= attempt then
            return
        end
        if not ok or type(answer) ~= "table" then
            status = "error"
            failure = if ok then "The server sent no answer." else tostring(answer)
            hits = {}
            active = 1
            searchedOn = nil
            generation += 1
            changed:Fire()
            return
        end
        if not answer.ok then
            status = "error"
            failure = search.failure(answer)
            hits = {}
            active = 1
            searchedOn = nil
            generation += 1
            changed:Fire()
            return
        end
        hits = search.decode(answer.json)
        active = 1
        status = "done"
        searchedOn = server
        generation += 1
        changed:Fire()
    end

    local function queue(words: string, keep: boolean)
        attempt += 1
        local mine = attempt
        if timer ~= nil then
            task.cancel(timer)
            timer = nil
        end
        failure = ""
        if words == "" then
            hits = {}
            active = 1
            status = "idle"
            searchedOn = nil
            generation += 1
            changed:Fire()
            return
        end
        status = "loading"
        if not keep then
            hits = {}
            active = 1
            generation += 1
        end
        changed:Fire()
        timer = task.delay(DEBOUNCE_S, function()
            timer = nil
            fetch(mine, words)
        end)
    end

    local function move(step: number)
        local count = #hits
        if count == 0 then
            return
        end
        active = math.max(1, math.min(count, active + step))
        changed:Fire()
    end

    -- Open the picked hit. Rune has Timeline:ScrollToMessage, so the Electron half's
    -- `#message-<id>` deep link and DOM outline poke are replaced by one call that pages the
    -- history, clears the sticky header and pulses the message.
    local function open(hit: Hit?)
        local picked = hit
        if picked == nil then
            picked = hits[active]
        end
        if picked == nil then
            return
        end
        local target = picked
        local server = searchedOn
        Dialog:Close()
        task.spawn(function()
            local tabId = Tabs:Open({ server = server, sessionId = target.sessionID, focus = true })
            if tabId == nil then
                Toast:Info("Search", "That session's tab would not open.")
                return
            end
            local messageID = target.messageID
            if messageID == nil then
                return
            end
            -- The tab has to be routed and its timeline mounted, which takes a frame or two.
            for _ = 1, REVEAL_TRIES do
                if Timeline:ScrollToMessage(target.sessionID, messageID, { highlight = true }) then
                    return
                end
                task.wait(REVEAL_WAIT_S)
            end
        end)
    end

    local function rowFor(view: View, hit: Hit, selected: boolean): ui.Node
        local meta = hit.when
        if hit.category ~= "" and meta ~= "" then
            meta = `{hit.category} · {meta}`
        elseif meta == "" then
            meta = hit.category
        end
        local head: { ui.Node } = { ui.text(hit.title, TITLE) }
        if meta ~= "" then
            table.insert(head, ui.text(meta, META))
        end
        local lines: { ui.Node } = {
            ui.row({ w = "full", align = "center", gap = 8, minW = 0 }, head),
        }
        if hit.snippet ~= "" then
            table.insert(lines, ui.text(hit.snippet, SNIPPET))
        end
        return ui.row(ROW, {
            key = hit.sessionID,
            label = hit.title,
            fill = if selected then "surface-selected" else nil,
            onPress = view:Handler(function()
                open(hit)
            end),
        }, {
            ui.col({ gap = 2, grow = 1, minW = 0 }, lines),
        })
    end

    -- Typing asks again after a pause; the arrows move the highlight, Enter opens.
    queryField.Changed:Connect(function()
        if not Dialog:IsOpen("search") then
            return
        end
        queue(search.trim(queryField:Text()), true)
    end)

    queryField.KeyPressed:Connect(function(key: string)
        if key == "ArrowDown" then
            move(1)
        elseif key == "ArrowUp" then
            move(-1)
        end
    end)

    ctx:AddDialog({
        id = "search",
        title = "Search messages",
        size = "large",
        layer = "standard",
        render = function(view: View): ui.Node
            local version = `{changed:Version()}:{generation}`
            return view:Memo("search-dialog", version, function()
                local nodes: { ui.Node } = {
                    ui.field({
                        key = "query",
                        editor = queryField,
                        label = "Words you remember",
                        placeholder = "bridge proposal",
                        icon = "magnifying-glass",
                        -- Enter is `onSubmit`; the arrows come through the editor's `KeyPressed` so
                        -- the highlight can move without leaving the field. Escape stays the host's.
                        keys = { "ArrowUp", "ArrowDown" },
                        onSubmit = view:Handler(function()
                            open(nil)
                        end),
                    }),
                }

                if status == "error" then
                    table.insert(nodes, ui.text(`Couldn't search: {failure}`, {
                        size = 12,
                        color = "status-danger",
                        role = "status",
                    }))
                else
                    table.insert(nodes, ui.text(statusNote(#hits), HINT))
                end

                table.insert(nodes, ui.virtualList({
                    -- A new answer is a new list, so it starts at its best hit.
                    key = `hits-{generation}`,
                    w = "full",
                    grow = 1,
                    minH = 120,
                    count = #hits,
                    estimatedRowHeight = 52,
                    version = changed:Version(),
                    scrollToIndex = if #hits > 0 then active else nil,
                    rowKey = function(index: number): string
                        local hit = hits[index]
                        return if hit ~= nil then hit.sessionID else `row-{index}`
                    end,
                    renderRow = function(index: number): ui.Node
                        local hit = hits[index]
                        if hit == nil then
                            return ui.box({ key = `row-{index}`, h = 1 })
                        end
                        return rowFor(view, hit, index == active)
                    end,
                }))

                table.insert(nodes, ui.text("↑ ↓ to move · Enter to open · Esc to close", HINT))
                return ui.col({ w = "full", h = "full", gap = 10 }, nodes)
            end)
        end,
        onDismiss = function()
            attempt += 1
            if timer ~= nil then
                task.cancel(timer)
                timer = nil
            end
        end,
    })

    ctx:AddCommand({
        id = "search.messages",
        title = "Search messages in past sessions",
        description = "Find a session by what was said in it",
        keywords = "find grep transcript history recall",
        group = "Search",
        section = "session",
        bind = "mod+alt+p",
        slash = { name = "search-messages", arguments = true },
        featured = true,
        run = function(input)
            local typed = if type(input) == "string" then search.trim(input) else ""
            queryField:SetText(typed)
            Dialog:Open("search")
            queue(typed, false)
        end,
    })
end)
