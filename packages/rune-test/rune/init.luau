--!strict
-- Rune test bench: a side panel that puts Luau where you can see it.
--
--   Three stages, one surface:
--     Blocks  the OpenCode E as simulated blocks; press, shove, pop the guy out of it
--     Bevel   tiles whose rims, shading and specular follow the pointer
--     Cube    six coloured faces at half alpha, rotating in perspective
--   Each frame is rasterised in Luau into an RGBA buffer and uploaded with
--   Images:UpdateRgba, so the whole thing is one code path: buffers in, pixels out.
--
--   The demos below the field run in this plugin's own VM and print what they return.
--   The last row pokes Rune's own surfaces.

local plugin = require("@opencode/plugin")
local ui = require("@opencode/ui")
local physics = require("@self/physics")
local lighting = require("@self/lighting")
local cube = require("@self/cube")
local demos = require("@self/demos")

local SURFACE_W = 320
local SURFACE_H = 200

local WEAK = table.freeze({ size = 11, color = "text-weak" })
local BODY = table.freeze({ size = 11.5, color = "text-weak" })

local MODES = {
    { id = "blocks", label = "Blocks", hint = "Press a block to knock it out of the E; drag to shove the loose ones. Pure Luau: gravity, walls, restitution and pairwise collisions, rasterised into a buffer." },
    { id = "bevel", label = "Bevel", hint = "Move the pointer over the field: each tile's face shading, rim highlights and specular dot follow the light." },
    { id = "cube", label = "Cube", hint = "Six coloured faces at 0.5 alpha, projected and sorted back to front, so the far side shows through the near one." },
}

return plugin.defineWindow(function(ctx)
    local Layout = ctx:GetService("Layout")
    local Toast = ctx:GetService("Toast")
    local Terminal = ctx:GetService("Terminal")
    local Images = ctx:GetService("Images")
    local Theme = ctx:GetService("Theme")

    local changed = ctx:CreateSignal()

    local resolve = function(token: string): string
        return Theme:Resolve(token)
    end

    local stages: { [string]: any } = {
        blocks = physics.new(SURFACE_W, SURFACE_H, 24, resolve),
        bevel = lighting.new(SURFACE_W, SURFACE_H, resolve),
        cube = cube.new(SURFACE_W, SURFACE_H),
    }

    local mode = "blocks"
    local surface = Images:CreateSurface(SURFACE_W, SURFACE_H)
    local paused = false
    local running = true
    local output: { string } = {}

    local function hint(): string
        for _, item in MODES do
            if item.id == mode then
                return item.hint
            end
        end
        return ""
    end

    local function note(line: string)
        table.insert(output, line)
        while #output > 8 do
            table.remove(output, 1)
        end
    end

    ctx.Disposing:Connect(function()
        running = false
    end)

    -- One step per frame on the host's clock. A stage that has nothing to show returns false,
    -- so a settled pile costs no redraws.
    task.spawn(function()
        while running do
            local dt = task.wait()
            local stage = stages[mode]
            if not paused and stage ~= nil and stage:step(dt) then
                changed:Fire()
            end
        end
    end)

    ctx:AddCommand({
        id = "open",
        title = "Rune test bench: toggle",
        description = "Luau live: blocks, bevel lighting, a half-alpha cube, and Rune's own surfaces",
        keywords = "luau rune lua test bench physics blocks lighting cube sandbox",
        section = "general",
        bind = "mod+shift+l",
        slash = { name = "luau" },
        run = function()
            Layout:TogglePanel("main")
        end,
    })

    ctx:AddPanel({
        id = "main",
        title = "Rune test bench",
        description = "Luau live: blocks, bevel lighting, a half-alpha cube",
        icon = "flask",
        order = 27,
        width = 380,
        render = function(view, props)
            local stage = stages[mode]
            local version = `{changed:Version()}:{Theme:Current().id}:{props.sessionId}:{tostring(paused)}:{mode}`
            return view:Memo("panel", version, function()
                if surface ~= nil and stage ~= nil then
                    Images:UpdateRgba(surface, stage:paint(), SURFACE_W, SURFACE_H)
                end

                local children: { ui.Node } = {}

                table.insert(children, ui.text("Rune test bench", { size = 15, weight = "semibold" }))
                table.insert(children, ui.text(`Luau {_VERSION} · {ctx.id} · contract {ctx.contract}`, WEAK))

                local switcher: { ui.Node } = {}
                for _, item in MODES do
                    table.insert(switcher, ui.button({
                        key = "mode-" .. item.id,
                        text = item.label,
                        size = "small",
                        variant = if mode == item.id then "primary" else "ghost",
                        onPress = view:Handler(function()
                            mode = item.id
                            changed:Fire()
                        end),
                    }))
                end
                table.insert(children, ui.row({ gap = 6, wrap = true }, switcher))

                if surface ~= nil then
                    table.insert(children, ui.surface({
                        key = "field",
                        image = surface,
                        fit = "fill",
                        w = SURFACE_W,
                        h = SURFACE_H,
                        radius = 8,
                        placeholder = "bg-weak",
                        onPointerDown = view:Handler(function(event)
                            local current = stages[mode]
                            if current ~= nil then
                                current:pointerDown(event.nx or 0, event.ny or 0)
                            end
                            changed:Fire()
                        end),
                        onPointerMove = view:Handler(function(event)
                            local current = stages[mode]
                            if current ~= nil then
                                current:pointerMove(event.nx or 0, event.ny or 0)
                            end
                        end),
                        onPointerUp = view:Handler(function()
                            local current = stages[mode]
                            if current ~= nil then
                                current:pointerUp()
                            end
                        end),
                    }))
                    table.insert(children, ui.text(hint(), BODY))
                else
                    table.insert(children, ui.text("Images:CreateSurface refused a live surface, so the field is off.", {
                        size = 11.5,
                        color = "status-danger",
                    }))
                end

                local controls: { ui.Node } = {}
                if mode == "blocks" then
                    table.insert(controls, ui.button({
                        text = "Reset",
                        size = "small",
                        onPress = view:Handler(function()
                            stages.blocks:reset()
                            changed:Fire()
                        end),
                    }))
                    table.insert(controls, ui.button({
                        text = "Pop the guy",
                        size = "small",
                        onPress = view:Handler(function()
                            if stages.blocks:popGuy() then
                                changed:Fire()
                            else
                                Toast:Info("Rune test bench", "The guy is already out")
                            end
                        end),
                    }))
                    table.insert(controls, ui.button({
                        text = "Knock all",
                        size = "small",
                        onPress = view:Handler(function()
                            stages.blocks:knockAll()
                            changed:Fire()
                        end),
                    }))
                end
                table.insert(controls, ui.button({
                    text = if paused then "Resume" else "Pause",
                    size = "small",
                    onPress = view:Handler(function()
                        paused = not paused
                        changed:Fire()
                    end),
                }))
                table.insert(children, ui.row({ gap = 6, wrap = true }, controls))

                if mode == "blocks" then
                    table.insert(children, ui.text(`{stages.blocks:looseCount()} loose block(s)`, WEAK))
                end

                table.insert(children, ui.divider({ my = 4 }))
                table.insert(children, ui.text("Luau demos", { size = 12, weight = "semibold" }))
                for _, demo in demos do
                    table.insert(children, ui.row({ gap = 8, align = "center" }, {
                        ui.button({
                            text = demo.title,
                            size = "small",
                            onPress = view:Handler(function()
                                local ok, result = pcall(demo.run)
                                note(`> {demo.title}: {if ok then "ok" else "failed"}`)
                                note(tostring(result))
                                changed:Fire()
                            end),
                        }),
                        ui.text(demo.note, WEAK),
                    }))
                end

                if #output == 0 then
                    table.insert(children, ui.text("Run a demo: its output lands here.", BODY))
                else
                    for _, line in output do
                        table.insert(children, ui.text(line, { size = 11, color = "text-weak", selectable = true }))
                    end
                end

                table.insert(children, ui.divider({ my = 4 }))
                table.insert(children, ui.text("Rune surfaces", { size = 12, weight = "semibold" }))
                table.insert(children, ui.row({ gap = 6, wrap = true }, {
                    ui.button({
                        text = "Toast",
                        size = "small",
                        onPress = view:Handler(function()
                            Toast:Success("Rune test bench", `{mode} is drawing at {SURFACE_W}x{SURFACE_H} from Luau`)
                        end),
                    }),
                    ui.button({
                        text = "Terminal",
                        size = "small",
                        onPress = view:Handler(function()
                            Terminal:Toggle()
                        end),
                    }),
                    ui.button({
                        text = "Settings",
                        size = "small",
                        onPress = view:Handler(function()
                            Layout:OpenSettings()
                        end),
                    }),
                    ui.button({
                        text = "Close panel",
                        size = "small",
                        onPress = view:Handler(function()
                            Layout:ClosePanel("main")
                        end),
                    }),
                }))

                return ui.col({
                    w = "full",
                    h = "full",
                    gap = 8,
                    pad = 10,
                    scrollY = true,
                    fill = "bg-base",
                }, children)
            end)
        end,
    })
end)
