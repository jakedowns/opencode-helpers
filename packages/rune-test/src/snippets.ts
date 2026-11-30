/**
 * Starter snippets: each one shows something Luau adds to Lua 5.1, so `Run`
 * answers "what does this language do that Lua does not?" in a few lines.
 */

export type Snippet = {
  readonly id: string;
  readonly title: string;
  readonly note: string;
  readonly code: string;
};

export const SNIPPETS: readonly Snippet[] = [
  {
    id: "hello",
    title: "Hello, Luau",
    note: "print, and string interpolation with backticks",
    code: `-- Run passes this file to the luau CLI; print goes to stdout.
print("hello from Luau", _VERSION)

local who = "rune"
print(\`string interpolation says hi, {who}\`)
print(\`math works too: {1 + 1}\`)
`,
  },
  {
    id: "types",
    title: "Gradual types",
    note: "type aliases and annotations; typeof at runtime",
    code: `-- Luau's types are checked, then erased: they cost nothing at runtime.
type Point = { x: number, y: number }

local function length(p: Point): number
	return math.sqrt(p.x * p.x + p.y * p.y)
end

local here: Point = { x = 3, y = 4 }
print("3-4-5 ->", length(here))
print("typeof(here) ->", typeof(here))
print("typeof(length) ->", typeof(length))
`,
  },
  {
    id: "generics",
    title: "Generics",
    note: "a function that keeps the element type of its argument",
    code: `-- The type parameter keeps what comes out equal to what went in.
local function first<T>(items: { T }): T?
	return items[1]
end

print(first({ "a", "b" }))
print(first({ 10, 20 }))
print(first({}))

-- The checker would reject this: first({ 1, 2 }) + "x"
`,
  },
  {
    id: "tables",
    title: "Table helpers",
    note: "table.create, table.freeze, generic iteration",
    code: `-- Preallocate, then fill: the allocation happened once.
local ids = table.create(3, 0)
for i = 1, #ids do
	ids[i] = i * 10
end
print(table.concat(ids, ", "))

-- Reading a frozen table is fine; writing would raise.
local frozen = table.freeze({ a = 1, b = 2 })
for key, value in frozen do
	print(key, value)
end
`,
  },
  {
    id: "errors",
    title: "Errors and coroutines",
    note: "pcall, plus a coroutine that yields three times",
    code: `-- Errors are values, as in Lua.
local ok, err = pcall(function()
	local nothing = nil
	return nothing.missing
end)
print("pcall ->", ok, err)

-- Coroutines are the same primitive that powers task.wait.
local co = coroutine.create(function()
	for i = 1, 3 do
		coroutine.yield(i)
	end
	return "done"
end)

while true do
	local resumed, value = coroutine.resume(co)
	if not resumed or coroutine.status(co) == "dead" then
		print("finished ->", value)
		break
	end
	print("yielded ->", value)
end
`,
  },
];
