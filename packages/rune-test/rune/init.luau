--!strict
-- Rune test bench: a side panel that puts Luau where you can see it.
--
--   Three stages, one surface:
--     Blocks  the OpenCode E as simulated blocks; press, shove, pop the guy out of it
--     Bevel   tiles lit from the pointer, with sliders for the light and the bevel depth;
--             hover a tile and it heats up along a blackbody ramp and lights its neighbours
--     Cube    six coloured faces at half alpha, rotating in perspective
--   Each frame is rasterised in Luau into an RGBA buffer and uploaded with
--   Images:UpdateRgba, so the whole thing is one code path: buffers in, pixels out.
--
--   A meter under the field reports the loop's frame rate and how long the last paint took.

local plugin = require("@opencode/plugin")
local ui = require("@opencode/ui")
local physics = require("@self/physics")
local lighting = require("@self/lighting")
local cube = require("@self/cube")
local sliders = require("@self/slider")
local demos = require("@self/demos")

local SURFACE_W = 320
local SURFACE_H = 200
local SLIDER_W = 240
local SLIDER_H = 16

local WEAK = table.freeze({ size = 11, color = "text-weak" })
local BODY = table.freeze({ size = 11.5, color = "text-weak" })

local MODES = {
    { id = "blocks", label = "Blocks", hint = "Press a block to knock it out of the E; drag to shove the loose ones. Pure Luau: gravity, walls, restitution and pairwise collisions, rasterised into a buffer." },
    { id = "bevel", label = "Bevel", hint = "Move the pointer: every tile's shading, rims and specular follow it. Hover a tile to heat it up — it ramps through a blackbody curve and lights the tiles around it." },
    { id = "cube", label = "Cube", hint = "Six coloured faces at 0.5 alpha, projected and sorted back to front, so the far side shows through the near one." },
}

return plugin.defineWindow(function(ctx)
    local Layout = ctx:GetService("Layout")
    local Toast = ctx:GetService("Toast")
    local Terminal = ctx:GetService("Terminal")
    local Images = ctx:GetService("Images")
    local Theme = ctx:GetService("Theme")
    local System = ctx:GetService("System")

    local changed = ctx:CreateSignal()

    local resolve = function(token: string): string
        return Theme:Resolve(token)
    end

    local stages: { [string]: any } = {
        blocks = physics.new(SURFACE_W, SURFACE_H, 24, resolve),
        bevel = lighting.new(SURFACE_W, SURFACE_H, resolve),
        cube = cube.new(SURFACE_W, SURFACE_H),
    }

    local lightSizeSlider = sliders.new(Images, resolve, SLIDER_W, SLIDER_H, 0.45)
    local falloffSlider = sliders.new(Images, resolve, SLIDER_W, SLIDER_H, 0.5)
    local bevelSlider = sliders.new(Images, resolve, SLIDER_W, SLIDER_H, 0.5)

    local mode = "blocks"
    local surface = Images:CreateSurface(SURFACE_W, SURFACE_H)
    local paused = false
    local running = true
    local output: { string } = {}
    local fps = 0
    local paintMs = 0

    local function applyBevel()
        stages.bevel:configure(lightSizeSlider:value(), falloffSlider:value(), bevelSlider:value())
        changed:Fire()
    end
    applyBevel()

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

    local function percent(value: number): string
        return string.format("%d%%", math.floor(value * 100 + 0.5))
    end

    ctx.Disposing:Connect(function()
        running = false
    end)

    -- One step per frame on the host's clock. The loop also owns the meter: a second's worth of
    -- frames gives the rate, and the render reports how long its paint took.
    task.spawn(function()
        local frames = 0
        local window = 0
        while running do
            local dt = task.wait()
            frames += 1
            window += dt
            if window >= 1 then
                fps = frames / window
                frames = 0
                window = 0
                changed:Fire()
            end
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
        keywords = "luau rune lua test bench physics blocks lighting cube sandbox fps",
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

                if surface ~= nil and stage ~= nil then
                    local started = System:Now()
                    Images:UpdateRgba(surface, stage:paint(), SURFACE_W, SURFACE_H)
                    paintMs = System:Now() - started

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
                    -- Two lines: the hint wraps on its own, and the meter gets the next one
                    -- instead of being squeezed off the end of the same row.
                    table.insert(children, ui.text(hint(), BODY))
                    table.insert(children, ui.text(string.format("%.0f fps · paint %.1f ms", fps, paintMs), WEAK))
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
                elseif mode == "bevel" then
                    local function sliderRow(label: string, slider: any)
                        if slider:surface() ~= nil then
                            Images:UpdateRgba(slider:surface(), slider:paint(), SLIDER_W, SLIDER_H)
                        end
                        table.insert(children, ui.row({ align = "center", gap = 8 }, {
                            ui.text(label, { size = 11, color = "text-weak" }),
                            ui.spacer({}),
                            ui.text(percent(slider:value()), WEAK),
                        }))
                        if slider:surface() ~= nil then
                            table.insert(children, ui.surface({
                                key = "slider-" .. label,
                                image = slider:surface(),
                                fit = "fill",
                                w = SLIDER_W,
                                h = SLIDER_H,
                                radius = 4,
                                placeholder = "bg-weak",
                                onPointerDown = view:Handler(function(event)
                                    slider:drag(event.nx or 0)
                                    applyBevel()
                                end),
                                onPointerMove = view:Handler(function(event)
                                    if (event.buttons or 0) > 0 then
                                        slider:drag(event.nx or 0)
                                        applyBevel()
                                    end
                                end),
                            }))
                        end
                    end
                    sliderRow("Light size", lightSizeSlider)
                    sliderRow("Falloff", falloffSlider)
                    sliderRow("Bevel depth", bevelSlider)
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
                            Toast:Success("Rune test bench", `{string.format("%.0f", fps)} fps, {mode} is drawing at {SURFACE_W}x{SURFACE_H}`)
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
