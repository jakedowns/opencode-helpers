--!strict
-- Blocks that fall: a tiny axis-aligned simulation with impulses, walls, a floor and
-- sleeping bodies. It knows nothing about Rune — it works in pixels, and `paint` writes a
-- straight-alpha RGBA frame the panel hands to `Images:UpdateRgba`.

export type Kind = "logo" | "guy"

export type Block = {
    x: number, y: number, w: number, h: number,
    vx: number, vy: number,
    loose: boolean,
    asleep: boolean,
    rest: number,
    kind: Kind,
}

export type World = {
    width: number,
    height: number,
    cell: number,
    step: (self: World, dt: number) -> boolean,
    paint: (self: World) -> buffer,
    pointerDown: (self: World, nx: number, ny: number) -> (),
    pointerMove: (self: World, nx: number, ny: number) -> (),
    pointerUp: (self: World) -> (),
    reset: (self: World) -> (),
    popGuy: (self: World) -> boolean,
    knockAll: (self: World) -> (),
    guyOut: (self: World) -> boolean,
    looseCount: (self: World) -> number,
}

--- The OpenCode E, five wide and seven tall. 1 draws a block.
local E = {
    { 1, 1, 1, 1, 1 },
    { 1, 0, 0, 0, 0 },
    { 1, 0, 0, 0, 0 },
    { 1, 1, 1, 1, 0 },
    { 1, 0, 0, 0, 0 },
    { 1, 0, 0, 0, 0 },
    { 1, 1, 1, 1, 1 },
}

local GRAVITY = 1400
local RESTITUTION = 0.34
local DAMPING = 0.998
local SLEEP_SPEED = 10
local SLEEP_AFTER = 0.35

--- "#RRGGBB" or "#RRGGBBAA" as the four bytes a pixel takes.
local function rgba(hex: string): string
    local r = tonumber(hex:sub(2, 3), 16) or 0
    local g = tonumber(hex:sub(4, 5), 16) or 0
    local b = tonumber(hex:sub(6, 7), 16) or 0
    local a = if #hex >= 9 then (tonumber(hex:sub(8, 9), 16) or 255) else 255
    return string.char(r, g, b, a)
end

--- One solid rectangle, clipped to the frame. A row is a repeated 4-byte pixel, cached per
--- colour and width, so a block costs one `buffer.writestring` per row instead of four byte
--- writes per pixel.
local function rect(buf: buffer, width: number, height: number, x: number, y: number, w: number, h: number, pixel: string, cache: { [string]: string })
    local x0 = math.max(0, math.floor(x + 0.5))
    local y0 = math.max(0, math.floor(y + 0.5))
    local x1 = math.min(width, math.floor(x + w + 0.5))
    local y1 = math.min(height, math.floor(y + h + 0.5))
    local run = x1 - x0
    if run <= 0 or y1 <= y0 then
        return
    end
    local key = pixel .. ":" .. run
    local row = cache[key]
    if row == nil then
        row = string.rep(pixel, run)
        cache[key] = row
    end
    for py = y0, y1 - 1 do
        buffer.writestring(buf, (py * width + x0) * 4, row)
    end
end

local function overlaps(a: Block, b: Block): boolean
    return a.x < b.x + b.w and b.x < a.x + a.w and a.y < b.y + b.h and b.y < a.y + a.h
end

local function makeWorld(width: number, height: number, cell: number, resolve: (token: string) -> string): World
    local bufferSize = width * height * 4
    local frame = buffer.create(bufferSize)
    local cache: { [string]: string } = {}
    local blocks: { Block } = {}
    local guy: Block? = nil
    local pressing = false

    local world = {} :: World
    world.width = width
    world.height = height
    world.cell = cell

    local function blockAt(x: number, y: number): Block?
        for _, b in blocks do
            if x >= b.x and x <= b.x + b.w and y >= b.y and y <= b.y + b.h then
                return b
            end
        end
        return nil
    end

    local function rebuild()
        table.clear(blocks)
        guy = nil
        local gap = 2
        local side = cell - gap
        local gridW = 5 * cell
        local gridH = 7 * cell
        local left = (width - gridW) / 2
        local top = (height - gridH) / 2
        for row = 1, #E do
            for col = 1, #E[row] do
                if E[row][col] == 1 then
                    table.insert(blocks, {
                        x = left + (col - 1) * cell + gap / 2,
                        y = top + (row - 1) * cell + gap / 2,
                        w = side,
                        h = side,
                        vx = 0,
                        vy = 0,
                        loose = false,
                        asleep = true,
                        rest = 0,
                        kind = "logo" :: Kind,
                    })
                end
            end
        end
        -- The little guy waits inside the E's middle bar, out of sight and out of the way.
        guy = {
            x = left + 2 * cell + gap / 2,
            y = top + 3 * cell + gap / 2,
            w = side,
            h = side,
            vx = 0,
            vy = 0,
            loose = false,
            asleep = true,
            rest = 0,
            kind = "guy" :: Kind,
        }
    end

    rebuild()

    function world:reset()
        rebuild()
    end

    function world:guyOut(): boolean
        local g = guy
        return g ~= nil and g.loose
    end

    function world:looseCount(): number
        local n = 0
        for _, b in blocks do
            if b.loose then
                n += 1
            end
        end
        local g = guy
        if g ~= nil and g.loose then
            n += 1
        end
        return n
    end

    function world:popGuy(): boolean
        local g = guy
        if g == nil then
            return false
        end
        if g.loose then
            return false
        end
        g.loose = true
        g.asleep = false
        g.vy = -620
        g.vx = 220
        table.insert(blocks, g)
        guy = nil
        return true
    end

    function world:pointerDown(nx: number, ny: number)
        pressing = true
        local px = nx * width
        local py = ny * height
        local hit = blockAt(px, py)
        if hit ~= nil then
            hit.loose = true
            hit.asleep = false
            local dx = (hit.x + hit.w / 2) - px
            local dy = (hit.y + hit.h / 2) - py
            local len = math.max(1, math.sqrt(dx * dx + dy * dy))
            hit.vx = (dx / len) * 260 + (px - width / 2) * 2.2
            hit.vy = (dy / len) * 160 - 260
            return
        end
        -- Nothing under the pointer: a shove for whatever is already loose.
        for _, b in blocks do
            if b.loose then
                local bx = b.x + b.w / 2 - px
                local by = b.y + b.h / 2 - py
                local d2 = bx * bx + by * by
                if d2 < 90 * 90 then
                    local d = math.max(1, math.sqrt(d2))
                    b.asleep = false
                    b.vx = (bx / d) * 420
                    b.vy = (by / d) * 320 - 160
                end
            end
        end
    end

    function world:pointerMove(nx: number, ny: number)
        if not pressing then
            return
        end
        local px = nx * width
        local py = ny * height
        for _, b in blocks do
            if b.loose then
                local bx = b.x + b.w / 2 - px
                local by = b.y + b.h / 2 - py
                local d2 = bx * bx + by * by
                if d2 < 34 * 34 and d2 > 1 then
                    local d = math.sqrt(d2)
                    b.asleep = false
                    b.vx += (bx / d) * 900 * 0.016
                    b.vy += (by / d) * 900 * 0.016
                end
            end
        end
    end

    function world:pointerUp()
        pressing = false
    end

    function world:knockAll()
        for _, b in blocks do
            if not b.loose then
                b.loose = true
                b.asleep = false
                b.vx = (b.x + b.w / 2 - width / 2) * 2.4 + (math.random() - 0.5) * 120
                b.vy = -260 - math.random() * 220
            else
                b.asleep = false
            end
        end
        local g = guy
        if g ~= nil then
            world:popGuy()
            world:knockAll()
        end
    end

    local function resolvePair(a: Block, b: Block)
        if not overlaps(a, b) then
            return
        end
        local penX = math.min(a.x + a.w - b.x, b.x + b.w - a.x)
        local penY = math.min(a.y + a.h - b.y, b.y + b.h - a.y)
        if penX <= 0 or penY <= 0 then
            return
        end
        if penX < penY then
            local dir = if a.x + a.w / 2 < b.x + b.w / 2 then -1 else 1
            a.x += dir * penX
            if b.loose and not b.asleep then
                b.x -= dir * penX * 0.5
            end
            a.vx = a.vx * 0.6 + dir * 90
        else
            local dir = if a.y + a.h / 2 < b.y + b.h / 2 then -1 else 1
            a.y += dir * penY
            if b.loose and not b.asleep then
                b.y -= dir * penY * 0.5
            end
            a.vy = a.vy * 0.55 + dir * 40
            a.vx *= 0.96
        end
    end

    function world:step(dt: number): boolean
        local clamped = math.min(dt, 1 / 20)
        local awake = 0
        for _, b in blocks do
            if b.loose and not b.asleep then
                awake += 1
            end
        end
        if awake == 0 then
            return false
        end

        for _, b in blocks do
            if b.loose and not b.asleep then
                b.vy += GRAVITY * clamped
                b.vx *= DAMPING
                b.x += b.vx * clamped
                b.y += b.vy * clamped
            end
        end

        for _, b in blocks do
            if b.loose and not b.asleep then
                if b.x < 0 then
                    b.x = 0
                    b.vx = math.abs(b.vx) * RESTITUTION
                elseif b.x + b.w > width then
                    b.x = width - b.w
                    b.vx = -math.abs(b.vx) * RESTITUTION
                end
                if b.y < 0 then
                    b.y = 0
                    b.vy = math.abs(b.vy) * RESTITUTION
                elseif b.y + b.h > height then
                    b.y = height - b.h
                    b.vy = -math.abs(b.vy) * RESTITUTION
                    b.vx *= 0.9
                end
            end
        end

        for _ = 1, 2 do
            for i = 1, #blocks do
                local a = blocks[i]
                if a.loose and not a.asleep then
                    for j = 1, #blocks do
                        if i ~= j then
                            resolvePair(a, blocks[j])
                        end
                    end
                end
            end
        end

        for _, b in blocks do
            if b.loose and not b.asleep then
                if math.abs(b.vx) < SLEEP_SPEED and math.abs(b.vy) < SLEEP_SPEED then
                    b.rest += clamped
                    if b.rest > SLEEP_AFTER then
                        b.asleep = true
                        b.vx = 0
                        b.vy = 0
                    end
                else
                    b.rest = 0
                end
            end
        end
        return true
    end

    function world:paint(): buffer
        buffer.fill(frame, 0, 0, bufferSize)
        local ink = rgba(resolve("text"))
        local accent = rgba(resolve("accent"))
        local hollow = rgba(resolve("bg-base"))
        for _, b in blocks do
            local pixel = if b.kind == "guy" then ink elseif b.loose then accent else ink
            rect(frame, width, height, b.x, b.y, b.w, b.h, pixel, cache)
            if b.kind == "guy" and b.w >= 12 then
                local eye = math.max(2, math.floor(b.w / 5))
                local eyeY = b.y + math.floor(b.h * 0.3)
                rect(frame, width, height, b.x + math.floor(b.w * 0.22), eyeY, eye, eye, hollow, cache)
                rect(frame, width, height, b.x + math.floor(b.w * 0.62), eyeY, eye, eye, hollow, cache)
            end
        end
        return frame
    end

    return world
end

return { new = makeWorld }
