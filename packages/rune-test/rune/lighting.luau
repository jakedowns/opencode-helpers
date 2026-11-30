--!strict
-- Bevel lighting: a grid of tiles lit from the pointer. Each tile is drawn as a socket, a
-- face shaded by the light's height, four rim strips whose brightness follows the light's
-- direction, and a specular dot that slides across the face as the pointer moves.
--
-- No gradients and no shaders: every frame is a handful of rectangles rasterised into the
-- same RGBA buffer the block field uses, so the panel has one way to put pixels on screen.

export type Stage = {
    step: (self: Stage, dt: number) -> boolean,
    paint: (self: Stage) -> buffer,
    pointerDown: (self: Stage, nx: number, ny: number) -> (),
    pointerMove: (self: Stage, nx: number, ny: number) -> (),
    pointerUp: (self: Stage) -> (),
}

local COLS = 4
local ROWS = 3
local GAP = 12
local LIGHT_Z = 130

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

    local byWidth = math.floor((width - GAP * (COLS - 1) - 32) / COLS)
    local byHeight = math.floor((height - GAP * (ROWS - 1) - 24) / ROWS)
    local tile = math.min(byWidth, byHeight)
    local left = (width - (COLS * tile + (COLS - 1) * GAP)) / 2
    local top = (height - (ROWS * tile + (ROWS - 1) * GAP)) / 2

    function stage:step(_dt: number): boolean
        if dirty then
            dirty = false
            return true
        end
        return false
    end

    function stage:pointerDown(nx: number, ny: number)
        lightX = nx * width
        lightY = ny * height
        dirty = true
    end

    function stage:pointerMove(nx: number, ny: number)
        lightX = nx * width
        lightY = ny * height
        dirty = true
    end

    function stage:pointerUp() end

    function stage:paint(): buffer
        buffer.fill(frame, 0, 0, width * height * 4)
        local base = parse(resolve("surface-2"))
        local lift = parse(resolve("text-weaker"))
        local socket = pixel(shade(base, 0.16), 255)

        for row = 1, ROWS do
            for col = 1, COLS do
                local x = left + (col - 1) * (tile + GAP)
                local y = top + (row - 1) * (tile + GAP)
                local cx = x + tile / 2
                local cy = y + tile / 2

                local dx = lightX - cx
                local dy = lightY - cy
                local len = math.max(1, math.sqrt(dx * dx + dy * dy + LIGHT_Z * LIGHT_Z))
                local hx = dx / len
                local hy = dy / len
                local hz = LIGHT_Z / len

                -- The socket reads as a recess; the face sits inside it.
                rect(frame, width, height, x, y, tile, tile, socket, cache)
                local face = shade(base, 0.62 + 0.5 * hz)
                rect(frame, width, height, x + 3, y + 3, tile - 6, tile - 6, pixel(face, 255), cache)

                -- Rims: the two sides the light reaches get bright, the others fall away.
                local bright = pixel(shade(face, 1.55), 255)
                local dim = pixel(shade(face, 0.55), 255)
                local strongTop = hy < -0.28
                local strongBottom = hy > 0.28
                local strongLeft = hx < -0.28
                local strongRight = hx > 0.28

                rect(frame, width, height, x + 3, y + 3, tile - 6, 2, if strongTop then bright else dim, cache)
                rect(frame, width, height, x + 3, y + tile - 5, tile - 6, 2, if strongBottom then bright else dim, cache)
                rect(frame, width, height, x + 3, y + 3, 2, tile - 6, if strongLeft then bright else dim, cache)
                rect(frame, width, height, x + tile - 5, y + 3, 2, tile - 6, if strongRight then bright else dim, cache)

                -- Specular: a small hot spot on the face, pulled toward the light.
                local sx = cx + hx * tile * 0.24
                local sy = cy + hy * tile * 0.24
                rect(frame, width, height, sx - 5, sy - 5, 10, 10, pixel(shade(lift, 1.4), 255), cache)
                rect(frame, width, height, sx - 2, sy - 2, 4, 4, pixel({ 255, 255, 255 }, 255), cache)
            end
        end
        return frame
    end

    return stage
end

return { new = makeStage }
