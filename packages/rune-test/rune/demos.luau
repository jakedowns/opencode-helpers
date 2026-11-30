--!strict
-- Six short programmes that each show something Luau adds to Lua 5.1. They run in the
-- plugin's own VM: the panel calls one, gets its text back, and prints it. That round trip
-- is the test — if a demo runs, the whole host pipeline (Luau -> host -> render) works.

export type Demo = {
    id: string,
    title: string,
    note: string,
    run: () -> string,
}

local DEMOS: { Demo } = {}

local function add(id: string, title: string, note: string, run: () -> string)
    table.insert(DEMOS, { id = id, title = title, note = note, run = run })
end

add("version", "The VM", "which Luau this plugin is running on", function()
    return `_VERSION = {_VERSION}\nmath.pi = {math.pi}\ntask.wait returns seconds; this coroutine is on the host's frame clock`
end)

add("strings", "Strings", "interpolation, split and length", function()
    local who = "rune"
    local parts = string.split("blocks-fall-and-pile-up", "-")
    return `interpolation: hello, {who} ({1 + 1}) + {2 * 3}\nsplit: {#parts} parts, first = {parts[1]}\nlength: {#("luau")} characters`
end)

add("types", "Types", "gradual types, checked then erased", function()
    type Point = { x: number, y: number }
    local function length(p: Point): number
        return math.sqrt(p.x * p.x + p.y * p.y)
    end
    local function first<T>(items: { T }): T?
        return items[1]
    end
    local here: Point = { x = 3, y = 4 }
    local words = first({ "a", "b" })
    local numbers = first({ 10, 20 })
    local empty = first({})
    return `3-4-5 = {length(here)}\ntypeof(here) = {typeof(here)}\nfirst(words) = {tostring(words)}\nfirst(numbers) = {tostring(numbers)}\nfirst(empty) = {tostring(empty)}`
end)

add("tables", "Tables", "table.create, freeze, clone and iteration", function()
    local ids = table.create(3, 0)
    for i = 1, #ids do
        ids[i] = i * 10
    end
    local frozen = table.freeze({ a = 1, b = 2 })
    local loose = frozen :: any
    local wrote = pcall(function()
        loose.a = 99
    end)
    local keys = {}
    for key in pairs(frozen :: any) do
        table.insert(keys, key)
    end
    return `create + fill: {table.concat(ids, ", ")}\nwriting a frozen table raised: {tostring(not wrote)}\niterated: {table.concat(keys, ", ")}`
end)

add("coroutines", "Coroutines", "resume and yield, the primitive under task.wait", function()
    local co = coroutine.create(function()
        for i = 1, 3 do
            coroutine.yield(i)
        end
        return "done"
    end)
    local seen = {}
    while true do
        local ok, value = coroutine.resume(co)
        if not ok or coroutine.status(co) == "dead" then
            return `yielded: {table.concat(seen, ", ")}\nfinished: {tostring(value)}`
        end
        table.insert(seen, tostring(value))
    end
    return ""
end)

add("errors", "Errors", "pcall keeps a failure as a value", function()
    local ok, err = pcall(function()
        local nothing = nil :: any
        return nothing.missing
    end)
    return `pcall -> {tostring(ok)}, {tostring(err)}`
end)

add("buffer", "Buffers", "raw bytes, the same path the blocks are drawn through", function()
    local buf = buffer.create(8)
    buffer.writeu8(buf, 0, 255)
    buffer.writeu8(buf, 1, 128)
    buffer.writestring(buf, 2, "luau")
    return `readu8: {buffer.readu8(buf, 0)}, {buffer.readu8(buf, 1)}\nreadstring: {buffer.readstring(buf, 2, 4)}\nsize: {buffer.len(buf)} bytes`
end)

return DEMOS
