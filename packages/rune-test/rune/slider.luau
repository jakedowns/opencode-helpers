--!strict
-- A slider, because the contract has none: a tiny Images surface drawn like the field (a track,
-- a filled portion and a knob) whose pointer-drag sets a 0..1 value. The panel stacks three of
-- them under the Bevel stage and hands the values to it.

export type Slider = {
    paint: (self: Slider) -> buffer,
    drag: (self: Slider, nx: number) -> (),
    value: (self: Slider) -> number,
    version: (self: Slider) -> number,
    surface: (self: Slider) -> any,
}

local function parse(hex: string): { number }
    return {
        tonumber(hex:sub(2, 3), 16) or 0,
        tonumber(hex:sub(4, 5), 16) or 0,
        tonumber(hex:sub(6, 7), 16) or 0,
    }
end

local function pixel(color: { number }, alpha: number): string
    return string.char(
        math.floor(color[1] + 0.5),
        math.floor(color[2] + 0.5),
        math.floor(color[3] + 0.5),
        alpha
    )
end

local function rect(buf: buffer, width: number, height: number, x: number, y: number, w: number, h: number, fill: string, cache: { [string]: string })
    local x0 = math.max(0, math.floor(x + 0.5))
    local y0 = math.max(0, math.floor(y + 0.5))
    local x1 = math.min(width, math.floor(x + w + 0.5))
    local y1 = math.min(height, math.floor(y + h + 0.5))
    local run = x1 - x0
    if run <= 0 or y1 <= y0 then
        return
    end
    local key = fill .. ":" .. run
    local row = cache[key]
    if row == nil then
        row = string.rep(fill, run)
        cache[key] = row
    end
    for py = y0, y1 - 1 do
        buffer.writestring(buf, (py * width + x0) * 4, row)
    end
end

local function make(images: any, resolve: (token: string) -> string, width: number, height: number, initial: number): Slider
    local frame = buffer.create(width * height * 4)
    local cache: { [string]: string } = {}
    local slider = {} :: Slider
    local value = math.clamp(initial, 0, 1)
    local version = 0
    local surface = images:CreateSurface(width, height)

    function slider:surface(): any
        return surface
    end

    function slider:value(): number
        return value
    end

    function slider:version(): number
        return version
    end

    function slider:drag(nx: number)
        local next = math.clamp(nx, 0, 1)
        if next ~= value then
            value = next
            version += 1
        end
    end

    function slider:paint(): buffer
        buffer.fill(frame, 0, 0, width * height * 4)
        local track = parse(resolve("surface-3"))
        local filled = parse(resolve("accent"))
        local knob = parse(resolve("text"))
        local mid = (height - 4) / 2

        rect(frame, width, height, 0, mid, width, 4, pixel(track, 255), cache)
        rect(frame, width, height, 0, mid, width * value, 4, pixel(filled, 255), cache)

        local knobW = 10
        local x = value * (width - knobW)
        rect(frame, width, height, x, 0, knobW, height, pixel(knob, 255), cache)
        -- A hollow centre, so the knob reads as a handle rather than a block.
        local dot = parse(resolve("bg-base"))
        rect(frame, width, height, x + 3, height / 2 - 2, 4, 4, pixel(dot, 255), cache)
        return frame
    end

    return slider
end

return { new = make }
