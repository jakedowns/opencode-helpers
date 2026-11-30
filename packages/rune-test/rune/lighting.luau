--!strict
-- Bevel lighting: a grid of tiles lit from the pointer.
--
-- Three dials, set by the panel's sliders:
--   lightSize  the light's apparent size: a small light makes a sharp, directional bevel and a
--              tight specular; a big one washes both sides and spreads the spot.
--   falloff    how fast the light dies with distance from the pointer.
--   bevel      how deep the receiver is cut: the recess and the rim strips widen.
--
-- And one behaviour: hover a tile and it heats up slowly. Heat maps onto a blackbody ramp —
-- 800 K ember, then orange, then a warm white — and a hot tile becomes a light of its own,
-- tinting and brightening the tiles around it.

export type Stage = {
    step: (self: Stage, dt: number) -> boolean,
    paint: (self: Stage) -> buffer,
    pointerDown: (self: Stage, nx: number, ny: number) -> (),
    pointerMove: (self: Stage, nx: number, ny: number) -> (),
    pointerUp: (self: Stage) -> (),
    configure: (self: Stage, lightSize: number, falloff: number, bevel: number) -> (),
}

local COLS = 4
local ROWS = 3
local GAP = 12
local LIGHT_Z = 130
local REACH = 150
local HEAT_UP = 0.38 -- per second: about 2.6 s from cold to full
local HEAT_DOWN = 0.16

local function parse(hex: string): { number }
    return {
        tonumber(hex:sub(2, 3), 16) or 0,
        tonumber(hex:sub(4, 5), 16) or 0,
        tonumber(hex:sub(6, 7), 16) or 0,
    }
end

local function shade(color: { number }, k: number): { number }
    return {
        math.clamp(color[1] * k, 0, 255),
        math.clamp(color[2] * k, 0, 255),
        math.clamp(color[3] * k, 0, 255),
    }
end

local function mix(a: { number }, b: { number }, t: number): { number }
    local k = math.clamp(t, 0, 1)
    return {
        a[1] + (b[1] - a[1]) * k,
        a[2] + (b[2] - a[2]) * k,
        a[3] + (b[3] - a[3]) * k,
    }
end

--- Blackbody colour for a heat of 0..1, mapped over 800..3400 K (Tanner Helland's fit,
--- clipped to the range where it is smooth), then dimmed with the heat itself.
local function blackbody(heat: number): { number }
    local kelvin = 800 + math.clamp(heat, 0, 1) * 2600
    local red = 255
    local green
    local blue
    if kelvin <= 6600 then
        green = 99.4708025861 * math.log(kelvin / 100) - 161.1195681661
        blue = if kelvin <= 1900 then 0 else 138.5177312231 * math.log((kelvin / 100) - 10) - 305.0447927307
    else
        green = 288.1221695283 * ((kelvin / 100) - 60) ^ -0.0755148492
        blue = 255
    end
    local glow = math.clamp(heat, 0, 1) ^ 0.7
    return {
        math.clamp(red * glow, 0, 255),
        math.clamp(green * glow, 0, 255),
        math.clamp(blue * glow, 0, 255),
    }
end

--- A round, soft light: every pixel in the radius gets the colour with an alpha that falls
--- off from the centre, blended over what is already there. Over the transparent field that is
--- a glow; over a tile it is a highlight. This is what makes a light read as round instead of
--- as a stack of squares.
local function glow(buf: buffer, width: number, height: number, cx: number, cy: number, radius: number, color: { number }, strength: number)
    if radius <= 0 or strength <= 0 then
        return
    end
    local x0 = math.max(0, math.floor(cx - radius))
    local y0 = math.max(0, math.floor(cy - radius))
    local x1 = math.min(width, math.ceil(cx + radius))
    local y1 = math.min(height, math.ceil(cy + radius))
    local red = math.floor(color[1] + 0.5)
    local green = math.floor(color[2] + 0.5)
    local blue = math.floor(color[3] + 0.5)
    if red == 0 and green == 0 and blue == 0 then
        return
    end

    for y = y0, y1 - 1 do
        local dy = (y + 0.5) - cy
        for x = x0, x1 - 1 do
            local dx = (x + 0.5) - cx
            local distance = math.sqrt(dx * dx + dy * dy) / radius
            if distance < 1 then
                -- Squared falloff: soft at the rim, dense in the middle.
                local edge = 1 - distance
                local alpha = math.floor(edge * edge * strength * 255)
                if alpha > 0 then
                    local at = (y * width + x) * 4
                    local sa = alpha / 255
                    local inv = 1 - sa
                    local dr = buffer.readu8(buf, at)
                    local dg = buffer.readu8(buf, at + 1)
                    local db = buffer.readu8(buf, at + 2)
                    local da = buffer.readu8(buf, at + 3)
                    buffer.writeu8(buf, at, math.floor(red * sa + dr * inv))
                    buffer.writeu8(buf, at + 1, math.floor(green * sa + dg * inv))
                    buffer.writeu8(buf, at + 2, math.floor(blue * sa + db * inv))
                    buffer.writeu8(buf, at + 3, math.max(da, alpha))
                end
            end
        end
    end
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

local function makeStage(width: number, height: number, resolve: (token: string) -> string): Stage
    local frame = buffer.create(width * height * 4)
    local cache: { [string]: string } = {}
    local stage = {} :: Stage
    local lightX = width / 2
    local lightY = height * 0.2
    local dirty = true

    local lightSize = 0.45
    local falloff = 0.5
    local bevel = 0.5

    local byWidth = math.floor((width - GAP * (COLS - 1) - 32) / COLS)
    local byHeight = math.floor((height - GAP * (ROWS - 1) - 24) / ROWS)
    local tile = math.min(byWidth, byHeight)
    local left = (width - (COLS * tile + (COLS - 1) * GAP)) / 2
    local top = (height - (ROWS * tile + (ROWS - 1) * GAP)) / 2
    local count = COLS * ROWS

    -- Per-tile state: where it is, and how hot it is (0..1).
    local centreX: { number } = {}
    local centreY: { number } = {}
    local heat: { number } = {}
    for index = 1, count do
        local col = (index - 1) % COLS
        local row = math.floor((index - 1) / COLS)
        centreX[index] = left + col * (tile + GAP) + tile / 2
        centreY[index] = top + row * (tile + GAP) + tile / 2
        heat[index] = 0
    end
    local hovered: number? = nil

    local function tileAt(nx: number, ny: number): number?
        local px = nx * width
        local py = ny * height
        for index = 1, count do
            local half = tile / 2
            if math.abs(px - centreX[index]) <= half and math.abs(py - centreY[index]) <= half then
                return index
            end
        end
        return nil
    end

    function stage:configure(size: number, drop: number, depth: number)
        lightSize = math.clamp(size, 0, 1)
        falloff = math.clamp(drop, 0, 1)
        bevel = math.clamp(depth, 0, 1)
        dirty = true
    end

    function stage:step(dt: number): boolean
        local stepped = false
        for index = 1, count do
            local target = if index == hovered then 1 else 0
            if heat[index] ~= target then
                local rate = if target > heat[index] then HEAT_UP else HEAT_DOWN
                local next = heat[index] + (if target > heat[index] then rate * dt else -rate * dt)
                if (target > heat[index] and next >= target) or (target < heat[index] and next <= target) then
                    next = target
                end
                heat[index] = math.clamp(next, 0, 1)
                stepped = true
            end
            -- A warm tile shakes, so the frame has to keep coming even once the ramp settles.
            if heat[index] > 0.01 then
                stepped = true
            end
        end
        if dirty then
            dirty = false
            return true
        end
        return stepped
    end

    function stage:pointerDown(nx: number, ny: number)
        lightX = nx * width
        lightY = ny * height
        dirty = true
    end

    function stage:pointerMove(nx: number, ny: number)
        lightX = nx * width
        lightY = ny * height
        hovered = tileAt(nx, ny)
        dirty = true
    end

    function stage:pointerUp() end

    function stage:paint(): buffer
        buffer.fill(frame, 0, 0, width * height * 4)

        local base = parse(resolve("surface-2"))
        local lift = parse(resolve("text-weaker"))
        local socket = pixel(shade(base, 0.16), 255)

        local dirWeight = 1 - lightSize * 0.62
        local power = 0.7 + falloff * 2.6
        local rimWidth = math.floor(1 + bevel * 5)
        local socketPad = math.floor(bevel * 4)
        local facePad = socketPad + 2
        local specRadius = 3 + lightSize * 11

        -- Who each hot tile warms: a soft inverse-square in tile space.
        local warm: { number } = {}
        for index = 1, count do
            warm[index] = 0
        end
        for source = 1, count do
            local h = heat[source]
            if h > 0.01 then
                for target = 1, count do
                    if target ~= source then
                        local dx = centreX[source] - centreX[target]
                        local dy = centreY[source] - centreY[target]
                        warm[target] += (h * 0.9) / (1 + (math.sqrt(dx * dx + dy * dy) / 78) ^ 2)
                    end
                end
            end
        end

        for index = 1, count do
            local col = (index - 1) % COLS
            local row = math.floor((index - 1) / COLS)
            local x = left + col * (tile + GAP)
            local y = top + row * (tile + GAP)
            local cx = centreX[index]
            local cy = centreY[index]

            local dx = lightX - cx
            local dy = lightY - cy
            local flat = math.sqrt(dx * dx + dy * dy)
            local len = math.max(1, math.sqrt(flat * flat + LIGHT_Z * LIGHT_Z))
            local hx = dx / len
            local hy = dy / len
            local hz = LIGHT_Z / len

            local atten = math.clamp(1 / (1 + (flat / REACH) ^ power), 0.04, 1)

            -- Its own heat, plus what its neighbours are throwing at it.
            local own = heat[index]

            -- Heat makes it shake. The amplitude grows with the temperature, and the light
            -- moves with the tile, so a hot one buzzes in place instead of glowing still.
            if own > 0.02 then
                local shake = own * (1.2 + 2.6 * own)
                local ox = (math.random() - 0.5) * 2 * shake
                local oy = (math.random() - 0.5) * 2 * shake
                x += ox
                y += oy
                cx += ox
                cy += oy
            end
            local cast = math.clamp(warm[index], 0, 1)
            local ember = blackbody(own)
            local neighbour = blackbody(math.clamp(cast, 0.25, 1))

            -- The halo: a wide, soft radial glow under the tile, then a tighter warm core, so
            -- an ember bleeds into the field around it instead of sitting in a square.
            if own > 0.03 then
                local spread = tile * 0.55 + 34 * own
                glow(frame, width, height, cx, cy, spread, ember, 0.14 + 0.40 * own)
                glow(frame, width, height, cx, cy, tile * 0.40 + 8 * own, ember, 0.20 + 0.50 * own)
            end

            rect(frame, width, height, x, y, tile, tile, socket, cache)

            local face = shade(base, 0.34 + (0.72 * hz + 0.2) * atten)
            face = mix(face, neighbour, cast * 0.5)
            face = mix(face, ember, own * 0.92)
            local faceFill = pixel(face, 255)
            rect(frame, width, height, x + facePad, y + facePad, tile - 2 * facePad, tile - 2 * facePad, faceFill, cache)

            local topK = 1 + (math.max(0, -hy) * 1.5 - math.max(0, hy) * 0.55) * dirWeight * atten
            local bottomK = 1 + (math.max(0, hy) * 1.5 - math.max(0, -hy) * 0.55) * dirWeight * atten
            local leftK = 1 + (math.max(0, -hx) * 1.5 - math.max(0, hx) * 0.55) * dirWeight * atten
            local rightK = 1 + (math.max(0, hx) * 1.5 - math.max(0, -hx) * 0.55) * dirWeight * atten

            local span = tile - 2 * facePad
            local rimTop = mix(shade(face, topK), ember, own * 0.7)
            local rimBottom = mix(shade(face, bottomK), ember, own * 0.7)
            local rimLeft = mix(shade(face, leftK), ember, own * 0.7)
            local rimRight = mix(shade(face, rightK), ember, own * 0.7)
            rect(frame, width, height, x + facePad, y + facePad, span, rimWidth, pixel(rimTop, 255), cache)
            rect(frame, width, height, x + facePad, y + tile - facePad - rimWidth, span, rimWidth, pixel(rimBottom, 255), cache)
            rect(frame, width, height, x + facePad, y + facePad, rimWidth, span, pixel(rimLeft, 255), cache)
            rect(frame, width, height, x + tile - facePad - rimWidth, y + facePad, rimWidth, span, pixel(rimRight, 255), cache)

            -- Specular from the pointer, dimmer while the tile glows: it is lit from within.
            local sx = cx + hx * tile * 0.24
            local sy = cy + hy * tile * 0.24
            glow(frame, width, height, sx, sy, specRadius * 2.3, lift, 0.16 + 0.26 * atten)
            glow(frame, width, height, sx, sy, specRadius, mix({ 255, 255, 255 }, ember, own * 0.8), 0.22 + 0.55 * atten)
        end
        return frame
    end

    return stage
end

return { new = makeStage }
