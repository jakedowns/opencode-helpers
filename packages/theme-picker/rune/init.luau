--!strict
-- Themes: a gallery of the themes this plugin contributes to Rune.
--
-- Rune's Theme service is read-only — Current, IsDark, Resolve, Font and a Changed signal.
-- There is no Theme:Set, so nothing here can switch the active theme. What a plugin can do
-- is AddTheme: contribute a theme that Rune lists in Settings › Appearance for the user to
-- pick. This panel is the gallery around that list, not a switcher.

local plugin = require("@opencode/plugin")
local ui = require("@opencode/ui")
local palettes = require("@self/palettes")

--- Nine seeds a Rune theme is generated from.
type Seeds = palettes.Seeds

type Palette = palettes.Palette

local HINT = table.freeze({ size = 12, color = "text-weak" })
local MUTED = table.freeze({ size = 11.5, color = "text-weak" })
local NAME = table.freeze({ size = 13, weight = "semibold" })
local BADGE = table.freeze({ size = 10.5, color = "text-weak" })
local LABEL = table.freeze({ size = 11, color = "text-weaker", w = 40 })

-- ThemeSeeds' fields, in the order every swatch row reads.
type Swatch = {
    label: string,
    pick: (seeds: Seeds) -> string,
}

local SWATCHES: { Swatch } = {
    { label = "neutral", pick = function(seeds) return seeds.neutral end },
    { label = "primary", pick = function(seeds) return seeds.primary end },
    { label = "success", pick = function(seeds) return seeds.success end },
    { label = "warning", pick = function(seeds) return seeds.warning end },
    { label = "error", pick = function(seeds) return seeds.error end },
    { label = "info", pick = function(seeds) return seeds.info end },
    { label = "interactive", pick = function(seeds) return seeds.interactive end },
    { label = "diffAdd", pick = function(seeds) return seeds.diffAdd end },
    { label = "diffDelete", pick = function(seeds) return seeds.diffDelete end },
}

return plugin.defineWindow(function(ctx)
    local Layout = ctx:GetService("Layout")
    local Theme = ctx:GetService("Theme")
    local prefix = tostring(ctx.id) .. ":"

    local changed = ctx:CreateSignal()
    Theme.Changed:Connect(function()
        changed:Fire()
    end)

    -- Publish every palette once. Rune lists each as `<plugin>:<id>` in Settings › Appearance;
    -- AddTheme is a contribution, not a switch, so nothing is applied here.
    for _, palette in palettes do
        ctx:AddTheme({
            id = palette.id,
            name = palette.name,
            light = { seeds = palette.light },
            dark = { seeds = palette.dark },
        })
    end

    local function swatches(seeds: Seeds): ui.Node
        local children: { ui.Node } = {}
        for _, entry in SWATCHES do
            table.insert(children, ui.box({
                w = 18,
                h = 18,
                radius = 5,
                fill = ui.hex(entry.pick(seeds)),
            }))
        end
        return ui.row({ gap = 4, align = "center" }, children)
    end

    local function card(palette: Palette): ui.Node
        return ui.col({ w = "full", gap = 6, pad = 10, radius = 8, border = "border-weak", borderWidth = 1 }, {
            ui.row({ gap = 6, align = "center", wrap = true }, {
                ui.text(palette.name, NAME),
                ui.text(prefix .. palette.id, BADGE),
            }),
            ui.row({ gap = 8, align = "center" }, {
                ui.text("dark", LABEL),
                swatches(palette.dark),
            }),
            ui.row({ gap = 8, align = "center" }, {
                ui.text("light", LABEL),
                swatches(palette.light),
            }),
        })
    end

    local function appearanceButton(view: any): ui.Node
        return ui.button({
            text = "Open Settings › Appearance",
            icon = "palette",
            variant = "neutral",
            onPress = view:Handler(function()
                Layout:OpenSettings("appearance")
            end),
        })
    end

    ctx:AddCommand({
        id = "themes",
        title = "Themes: gallery",
        description = "The themes this plugin contributes, and where to pick one",
        keywords = "theme themes palette colour color appearance swatch",
        group = "Themes",
        section = "general",
        bind = "mod+alt+t",
        run = function()
            Layout:TogglePanel("themes")
        end,
    })

    ctx:AddPanel({
        id = "themes",
        title = "Themes",
        description = "Themes this plugin contributes",
        icon = "palette",
        order = 160,
        width = 360,
        render = function(view)
            return view:Memo("themes", changed:Version(), function()
                local children: { ui.Node } = {}

                table.insert(children, ui.text(
                    "Rune's Theme service is read-only: no plugin can switch the active theme. "
                        .. "These themes are contributed with AddTheme — pick one yourself in Settings › Appearance.",
                    HINT
                ))

                local current = Theme:Current()
                table.insert(children, ui.row({ gap = 6, align = "center", wrap = true }, {
                    ui.text("In use:", MUTED),
                    ui.text(current.name, { size = 12, weight = "semibold" }),
                    ui.text(current.scheme, BADGE),
                }))

                table.insert(children, appearanceButton(view))
                table.insert(children, ui.divider({}))

                local legend: { string } = {}
                for _, entry in SWATCHES do
                    table.insert(legend, entry.label)
                end
                table.insert(children, ui.text("Seed order: " .. table.concat(legend, " · "), MUTED))

                for _, palette in palettes do
                    table.insert(children, card(palette))
                end

                table.insert(children, appearanceButton(view))
                return ui.col({ w = "full", h = "full", gap = 10, pad = 12, scrollY = true }, children)
            end)
        end,
    })
end)
