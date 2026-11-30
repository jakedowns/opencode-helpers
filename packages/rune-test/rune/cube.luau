--!strict
-- A rotating cube with six coloured faces at half alpha. Each face is a quad projected with
-- a perspective divide, sorted back to front, and scanline-filled with alpha blending over
-- whatever is already in the buffer — so you see the far faces through the near ones.

export type Stage = {
    step: (self: Stage, dt: number) -> boolean,
    paint: (self: Stage) -> buffer,
    pointerDown: (self: Stage, nx: number, ny: number) -> (),
    pointerMove: (self: Stage, nx: number, ny: number) -> (),
    pointerUp: (self: Stage) -> (),
}

type Vec2 = { number }
type Vec3 = { number }
type FaceDef = { corners: { number }, color: Vec3 }

local ALPHA = 128
local FOCAL = 420
local CAMERA = 5

local CORNERS: { Vec3 } = {
    { -1, -1, -1 },
    { 1, -1, -1 },
    { 1, 1, -1 },
    { -1, 1, -1 },
    { -1, -1, 1 },
    { 1, -1, 1 },
    { 1, 1, 1 },
    { -1, 1, 1 },
}

local FACES: { FaceDef } = {
    { corners = { 1, 2, 3, 4 }, color = { 92, 156, 240 } },
    { corners = { 5, 6, 7, 8 }, color = { 240, 120, 92 } },
    { corners = { 1, 2, 6, 5 }, color = { 120, 220, 150 } },
    { corners = { 4, 3, 7, 8 }, color = { 232, 194, 96 } },
    { corners = { 2, 3, 7, 6 }, color = { 170, 130, 240 } },
    { corners = { 1, 4, 8, 5 }, color = { 92, 210, 220 } },
}

local function blend(buf: buffer, at: number, r: number, g: number, b: number, a: number)
    local inverse = 255 - a
    local dr = buffer.readu8(buf, at)
    local dg = buffer.readu8(buf, at + 1)
    local db = buffer.readu8(buf, at + 2)
    local da = buffer.readu8(buf, at + 3)
    buffer.writeu8(buf, at, math.floor((r * a + dr * inverse) / 255))
    buffer.writeu8(buf, at + 1, math.floor((g * a + dg * inverse) / 255))
    buffer.writeu8(buf, at + 2, math.floor((b * a + db * inverse) / 255))
    buffer.writeu8(buf, at + 3, math.min(255, math.floor(a + da * inverse / 255)))
end

--- One convex quad, filled by scanline with alpha blending. Points are {x, y} pairs.
local function fillQuad(buf: buffer, width: number, height: number, points: { Vec2 }, color: Vec3, alpha: number)
    local minY, maxY = math.huge, -math.huge
    for _, p in points do
        minY = math.min(minY, p[2])
        maxY = math.max(maxY, p[2])
    end
    local y0 = math.max(0, math.floor(minY))
    local y1 = math.min(height - 1, math.ceil(maxY))

    for y = y0, y1 do
        local xs: { number } = {}
        for i = 1, 4 do
            local a = points[i]
            local b = points[i % 4 + 1]
            if (a[2] <= y and b[2] > y) or (b[2] <= y and a[2] > y) then
                local t = (y - a[2]) / (b[2] - a[2])
                table.insert(xs, a[1] + t * (b[1] - a[1]))
            end
        end
        if #xs >= 2 then
            table.sort(xs)
            local from = math.max(0, math.floor(xs[1]))
            local to = math.min(width - 1, math.ceil(xs[#xs]))
            for x = from, to do
                blend(buf, (y * width + x) * 4, color[1], color[2], color[3], alpha)
            end
        end
    end
end

local function makeStage(width: number, height: number): Stage
    local frame = buffer.create(width * height * 4)
    local stage = {} :: Stage
    local rx = 0.42
    local ry = 0.0
    local projected: { [number]: Vec2 } = {}

    function stage:step(dt: number): boolean
        rx += 0.45 * dt
        ry += 0.78 * dt
        return true
    end

    function stage:pointerDown() end
    function stage:pointerMove() end
    function stage:pointerUp() end

    function stage:paint(): buffer
        buffer.fill(frame, 0, 0, width * height * 4)

        local cosX, sinX = math.cos(rx), math.sin(rx)
        local cosY, sinY = math.cos(ry), math.sin(ry)

        table.clear(projected)
        local depths: { [number]: number } = {}
        for i, v in CORNERS do
            -- Rotate around Y, then X.
            local x1 = v[1] * cosY + v[3] * sinY
            local z1 = -v[1] * sinY + v[3] * cosY
            local y1 = v[2] * cosX - z1 * sinX
            local z2 = v[2] * sinX + z1 * cosX
            local depth = z2 + CAMERA
            local scale = FOCAL / depth
            projected[i] = { width / 2 + x1 * scale, height / 2 + y1 * scale }
            depths[i] = depth
        end

        -- Painter's order: farthest first, so the 0.5 faces layer correctly.
        local order: { { corners: { number }, depth: number, color: Vec3 } } = {}
        for _, face in FACES do
            local total = 0
            for _, index in face.corners do
                total += depths[index]
            end
            table.insert(order, { corners = face.corners, depth = total / 4, color = face.color })
        end
        table.sort(order, function(a: { depth: number }, b: { depth: number })
            return a.depth > b.depth
        end)

        for _, item in order do
            local quad: { Vec2 } = {
                projected[item.corners[1]],
                projected[item.corners[2]],
                projected[item.corners[3]],
                projected[item.corners[4]],
            }
            fillQuad(frame, width, height, quad, item.color, ALPHA)
        end

        return frame
    end

    return stage
end

return { new = makeStage }
