--!strict
-- Macros: your own /slash and palette commands, configured in a side panel. A macro is a
-- name, a palette title and the text it puts in the composer — from the user's side, so it
-- can be read and edited before sending.
--
-- Rune half of packages/opencode-mymacros. The Electron half is src/gui.tsx; both keep the
-- same store name and macro shape, so the definitions line up.

local plugin = require("@opencode/plugin")
local ui = require("@opencode/ui")

type Macro = {
    id: string,
    slash: string,
    title: string,
    text: string,
}

type Prefs = {
    macros: { Macro },
}

--- The one included example: /grill and "grill me".
local EXAMPLE: Macro = {
    id = "grill",
    slash = "grill",
    title = "grill me",
    text = "use question tool to walk me through that",
}

local HINT = table.freeze({ size = 12, color = "text-weak" })
local MUTED = table.freeze({ size = 12, color = "text-weak" })
local SLASH = "a-z0-9_-"
local PREFIX = "a-z0-9"

local function trim(text: string): string
    local cut = text:gsub("^%s+", ""):gsub("%s+$", "")
    return cut
end

local function clean_slash(text: string): string
    return trim(text):gsub("^/", ""):lower()
end

local function valid_slash(name: string): boolean
    if name == "" or not name:match("^[" .. PREFIX .. "]") then
        return false
    end
    return name:match("^[" .. SLASH .. "]+$") ~= nil
end

return plugin.defineWindow(function(ctx)
    local Store = ctx:GetService("Store")
    local Composer = ctx:GetService("Composer")
    local Layout = ctx:GetService("Layout")
    local Dialog = ctx:GetService("Dialog")
    local System = ctx:GetService("System")
    local Toast = ctx:GetService("Toast")

    local prefs = Store:Value("prefs", { macros = { EXAMPLE } } :: Prefs)
    local changed = ctx:CreateSignal()

    local function macros(): { Macro }
        return prefs:Get().macros
    end

    local function save(next: { Macro })
        prefs:Set({ macros = next })
        changed:Fire()
    end

    -- One command per macro, re-registered whenever the list changes.
    local live: { any } = {}
    local function republish()
        for _, contribution in live do
            contribution:Withdraw()
        end
        table.clear(live)
        for _, macro in macros() do
            table.insert(live, ctx:AddCommand({
                id = "macro." .. macro.id,
                title = if macro.title ~= "" then macro.title else macro.slash,
                description = macro.text,
                keywords = "macro slash " .. macro.slash,
                group = "Macros",
                section = "prompt",
                slash = { name = macro.slash },
                run = function()
                    if not Composer:Active() then
                        Toast:Info("Macros", "Open a session first")
                        return
                    end
                    Composer:InsertText(macro.text)
                    Composer:Focus()
                end,
            }))
        end
    end
    republish()
    prefs.Changed:Connect(function()
        republish()
        changed:Fire()
    end)

    -- The editor fields are created once: the n-th field a setup makes is the same field after
    -- a hot reload, so a dialog reopens with what the user last typed.
    local slashField = ctx:CreateEditor("")
    local titleField = ctx:CreateEditor("")
    local textField = ctx:CreateEditor("")
    local editing: Macro? = nil
    local problem = ""

    local function commit()
        local name = clean_slash(slashField:Text())
        if not valid_slash(name) then
            problem = "A slash name is lowercase letters, digits, - or _."
            changed:Fire()
            return
        end
        local body = trim(textField:Text())
        if body == "" then
            problem = "Say what it inserts."
            changed:Fire()
            return
        end
        local id: string
        if editing ~= nil then
            id = editing.id
        else
            id = System:RandomId()
        end
        for _, macro in macros() do
            if macro.id ~= id and macro.slash == name then
                problem = "That slash name is already a macro."
                changed:Fire()
                return
            end
        end
        local title = trim(titleField:Text())
        if title == "" then
            title = name
        end
        local next: { Macro } = {}
        local replaced = false
        for _, macro in macros() do
            if macro.id == id then
                replaced = true
                table.insert(next, { id = id, slash = name, title = title, text = body })
            else
                table.insert(next, macro)
            end
        end
        if not replaced then
            table.insert(next, { id = id, slash = name, title = title, text = body })
        end
        save(next)
        Dialog:Close()
    end

    local function edit(macro: Macro?)
        editing = macro
        problem = ""
        slashField:SetText(if macro ~= nil then macro.slash else "")
        titleField:SetText(if macro ~= nil then macro.title else "")
        textField:SetText(if macro ~= nil then macro.text else "")
        Dialog:Open("edit")
    end

    local function remove(macro: Macro)
        local next: { Macro } = {}
        for _, item in macros() do
            if item.id ~= macro.id then
                table.insert(next, item)
            end
        end
        save(next)
        Toast:Success("Macros", `Deleted /{macro.slash}`)
    end

    ctx:AddDialog({
        id = "edit",
        title = "Macro",
        size = "normal",
        render = function(view)
            local version = `{changed:Version()}:{slashField:Version()}:{titleField:Version()}:{textField:Version()}:{tostring(editing ~= nil)}`
            return view:Memo("edit", version, function()
                local children: { ui.Node } = {
                    ui.field({ label = "Slash name", editor = slashField, placeholder = "grill" }),
                    ui.field({ label = "Palette title", editor = titleField, placeholder = "grill me" }),
                    ui.field({
                        label = "Inserts",
                        editor = textField,
                        placeholder = EXAMPLE.text,
                        multiline = true,
                        minH = 88,
                    }),
                }
                if problem ~= "" then
                    table.insert(children, ui.text(problem, { size = 12, color = "status-danger" }))
                end
                table.insert(children, ui.row({ gap = 6, justify = "end" }, {
                    ui.button({
                        text = "Cancel",
                        size = "small",
                        variant = "ghost",
                        onPress = view:Handler(function()
                            Dialog:Close()
                        end),
                    }),
                    ui.button({
                        text = "Save",
                        size = "small",
                        variant = "contrast",
                        onPress = view:Handler(commit),
                    }),
                }))
                return ui.col({ gap = 10 }, children)
            end)
        end,
    })

    ctx:AddCommand({
        id = "configure",
        title = "Macros: configure",
        description = "Your /slash and palette macros",
        keywords = "macro macros slash prompt snippet",
        group = "Macros",
        section = "prompt",
        bind = "mod+shift+m",
        run = function()
            Layout:TogglePanel("macros")
        end,
    })

    ctx:AddMenuItem({
        menu = "session.panel",
        id = "macros",
        title = "Macros",
        icon = "console",
        order = 150,
        run = function()
            Layout:TogglePanel("macros")
        end,
    })

    ctx:AddPanel({
        id = "macros",
        title = "Macros",
        description = "Your /slash and palette macros",
        icon = "console",
        order = 150,
        width = 320,
        render = function(view)
            local version = `{changed:Version()}:{prefs:Version()}`
            return view:Memo("panel", version, function()
                local children: { ui.Node } = {}
                table.insert(children, ui.text(
                    "Each macro is a /slash and a palette command. Both insert its text into the composer, from your side.",
                    HINT
                ))

                local list = macros()
                if #list == 0 then
                    table.insert(children, ui.text("No macros yet.", MUTED))
                end
                for _, macro in list do
                    table.insert(children, ui.row({ gap = 6, align = "center", py = 6 }, {
                        ui.col({ gap = 2, grow = 1, minW = 0 }, {
                            ui.text("/" .. macro.slash, { size = 13, weight = "semibold" }),
                            ui.text(macro.title, { size = 12, color = "text-weak" }),
                        }),
                        ui.button({
                            text = "Edit",
                            size = "small",
                            variant = "ghost",
                            onPress = view:Handler(function()
                                edit(macro)
                            end),
                        }),
                        ui.button({
                            text = "Delete",
                            size = "small",
                            variant = "ghost-muted",
                            onPress = view:Handler(function()
                                remove(macro)
                            end),
                        }),
                    }))
                    table.insert(children, ui.divider({}))
                end

                table.insert(children, ui.button({
                    text = "New macro",
                    variant = "neutral",
                    onPress = view:Handler(function()
                        edit(nil)
                    end),
                }))
                return ui.col({ w = "full", h = "full", gap = 10, pad = 12, scrollY = true }, children)
            end)
        end,
    })
end)
