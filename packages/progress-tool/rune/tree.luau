--!strict
-- Progress trees, shaped for a view: text normalization, parent links, rolled-up status and
-- progress, dismissal, and the small formatting helpers the panel and the pill share.
--
-- Reduced from the Electron half's src/tree.ts: the same entry fields and the same roll-up and
-- revival rules, without notes, the task-list mirror, or the theme presets.

export type Status = "pending" | "running" | "done" | "error" | "waiting"

--- A tone a pill or an icon can take.
export type Tone = "success" | "warning" | "danger" | "accent"

--- The `entries` map the `list` RPC returns: storage keys to raw entry records.
export type EntryMap = { [string]: any }

export type Dismissal = { status: string, at: number }

--- One progress entry, normalized for display.
export type Entry = {
	--- The storage key: a session-scoped key such as `ses_abc:build`, or a bare id.
	key: string,
	id: string,
	title: string,
	detail: string?,
	status: Status,
	--- 0..1, or nil when the reporter gave no fraction.
	progress: number?,
	parentId: string?,
	--- Moved by a child's report; `reportedAt` is this entry's own last report.
	updatedAt: number,
	reportedAt: number,
	dismissed: Dismissal?,
	subagent: boolean,
	subagentName: string?,
}

--- An entry with its subtree, and the status and progress rolled up from it.
export type Node = Entry & { children: { Node } }

--- One line of a rendered tree.
export type Row = { node: Node, depth: number }

export type Summary = {
	active: number,
	pending: number,
	done: number,
	dismissed: number,
}

local SEVERITY: { [string]: number } = {
	error = 4,
	running = 3,
	waiting = 2,
	pending = 1,
	done = 0,
}

local STATUSES: { [string]: boolean } = {
	pending = true,
	running = true,
	done = true,
	error = true,
	waiting = true,
}

local NBSP = string.char(0xA0)

local function trim(text: string): string
	local start = text:find("%S")
	if start == nil then
		return ""
	end
	return text:sub(start):gsub("%s+$", "") :: string
end

local function splitLines(text: string): { string }
	local out: { string } = {}
	local start = 1
	while true do
		local at = text:find("\n", start, true)
		if at == nil then
			table.insert(out, text:sub(start))
			break
		end
		table.insert(out, text:sub(start, at - 1))
		start = at + 1
	end
	return out
end

--- Plain text for a display: real newlines out of the escaped and HTML forms state files carry.
function normalize(value: any): string
	if value == nil then
		return ""
	end
	local text = tostring(value)
	text = text:gsub("\r\n", "\n"):gsub("\r", "\n")
	text = text:gsub("\\[Uu]000[ADad]", "\n")
	text = text:gsub("\\[Rr]\\[Nn]", "\n"):gsub("\\[Nn]", "\n"):gsub("\\[Rr]", "\n")
	text = text:gsub("<[Bb][Rr]%s*/?>", "\n")
	local lines = splitLines(text)
	for index, line in lines do
		lines[index] = (line:gsub("[ \t]+$", ""))
	end
	local joined = table.concat(lines, "\n"):gsub("\n\n\n+", "\n\n")
	return trim(joined)
end

--- Normalized text collapsed onto one line, for a pill capsule or a compact row.
function oneLine(value: any): string
	local text = normalize(value)
	text = text:gsub("%s*\n+%s*", " ")
	text = text:gsub("[ \t]+", " ")
	return trim(text)
end

function statusOf(value: any): Status
	if type(value) == "string" and STATUSES[value] then
		return value :: Status
	end
	return "pending"
end

local function numberOf(value: any): number?
	if type(value) == "number" and value == value then
		return value
	end
	return nil
end

local function dismissalOf(value: any): Dismissal?
	if type(value) ~= "table" or type(value.at) ~= "number" then
		return nil
	end
	return {
		status = if type(value.status) == "string" then value.status else "",
		at = value.at,
	}
end

--- One raw record as an Entry. Nil for a cleared tombstone, which no view draws.
function entryOf(raw: any, key: string): Entry?
	if type(raw) ~= "table" or raw.cleared ~= nil then
		return nil
	end
	local progress = numberOf(raw.progress)
	if progress ~= nil then
		progress = math.clamp(progress, 0, 1)
	end
	local updatedAt = numberOf(raw.updatedAt) or 0
	local detail: string? = nil
	if raw.detail ~= nil then
		detail = normalize(raw.detail)
	end
	local parentId: string? = nil
	if type(raw.parentId) == "string" and raw.parentId ~= "" then
		parentId = raw.parentId
	end
	return {
		key = key,
		id = if type(raw.id) == "string" and raw.id ~= "" then raw.id else key,
		title = normalize(raw.title),
		detail = detail,
		status = statusOf(raw.status),
		progress = progress,
		parentId = parentId,
		updatedAt = updatedAt,
		reportedAt = updatedAt,
		dismissed = dismissalOf(raw.dismissed),
		subagent = raw.subagent == true,
		subagentName = if type(raw.subagentName) == "string" then raw.subagentName else nil,
	}
end

--- The entry map with cleared tombstones and malformed records dropped.
function collect(entries: EntryMap): { [string]: Entry }
	local out: { [string]: Entry } = {}
	for key, raw in pairs(entries) do
		local entry = entryOf(raw, key)
		if entry ~= nil then
			out[key] = entry
		end
	end
	return out
end

local function severity(status: string): number
	return SEVERITY[status] or 0
end

--- The forest: roots sorted most-severe first, children under their parent, status and progress
--- rolled up from the children as Electron's buildTree does.
function build(byKey: { [string]: Entry }): { Node }
	local keyById: { [string]: string } = {}
	for key, entry in pairs(byKey) do
		if entry.id ~= "" and keyById[entry.id] == nil then
			keyById[entry.id] = key
		end
	end

	local childrenOf: { [string]: { string } } = {}
	for key in pairs(byKey) do
		childrenOf[key] = {}
	end

	local roots: { string } = {}
	for key, entry in pairs(byKey) do
		local parentId = entry.parentId
		local parentKey: string? = nil
		if parentId ~= nil then
			local direct = byKey[parentId]
			if direct ~= nil then
				parentKey = parentId
			else
				parentKey = keyById[parentId]
			end
		end
		if parentKey ~= nil and parentKey ~= key and childrenOf[parentKey] ~= nil then
			table.insert(childrenOf[parentKey], key)
		else
			table.insert(roots, key)
		end
	end

	local function compare(a: string, b: string): boolean
		local ea = byKey[a]
		local eb = byKey[b]
		local sa = severity(ea.status)
		local sb = severity(eb.status)
		if sa ~= sb then
			return sa > sb
		end
		return eb.updatedAt > ea.updatedAt
	end
	for _, kids in pairs(childrenOf) do
		table.sort(kids, compare)
	end
	-- A state file whose parent links form a cycle leaves no root at all. Rather than draw an
	-- empty tree, every entry becomes a root: the cycle is broken, nothing is hidden.
	if #roots == 0 and next(byKey) ~= nil then
		for key in pairs(byKey) do
			table.insert(roots, key)
		end
	end
	table.sort(roots, compare)

	local function visit(key: string, ancestors: { [string]: boolean }): Node
		local entry = byKey[key]
		ancestors[key] = true
		local children: { Node } = {}
		for _, childKey in childrenOf[key] do
			if not ancestors[childKey] then
				table.insert(children, visit(childKey, ancestors))
			end
		end
		ancestors[key] = nil

		local status: Status = entry.status
		local progress: number? = entry.progress
		local updatedAt = entry.updatedAt
		if #children > 0 then
			local hasError = false
			local hasRunning = false
			local hasWaiting = false
			local hasPending = false
			local allDone = true
			local total = 0
			local counted = 0
			for _, child in children do
				local childStatus = child.status
				if childStatus == "error" then
					hasError = true
				elseif childStatus == "running" then
					hasRunning = true
				elseif childStatus == "waiting" then
					hasWaiting = true
				elseif childStatus == "pending" then
					hasPending = true
				end
				if childStatus ~= "done" then
					allDone = false
				end
				local childProgress = child.progress
				if childProgress ~= nil then
					total += childProgress
					counted += 1
				end
				if child.updatedAt > updatedAt then
					updatedAt = child.updatedAt
				end
			end
			if hasError or entry.status == "error" then
				status = "error"
			elseif hasRunning then
				status = "running"
			elseif hasWaiting then
				status = "waiting"
			elseif hasPending then
				status = "pending"
			elseif allDone then
				status = "done"
			end
			-- A failed descendant makes the parent's own fraction stale, so the children's
			-- mean wins there. Otherwise an explicit parent fraction stays.
			if counted > 0 and (progress == nil or status == "error") then
				progress = total / counted
			end
		end
		-- "done" is a terminal claim about the whole subtree: never a partial bar.
		if status == "done" then
			progress = 1
		end

		return {
			key = entry.key,
			id = entry.id,
			title = entry.title,
			detail = entry.detail,
			status = status,
			progress = progress,
			parentId = entry.parentId,
			updatedAt = updatedAt,
			reportedAt = entry.reportedAt,
			dismissed = entry.dismissed,
			subagent = entry.subagent,
			subagentName = entry.subagentName,
			children = children,
		}
	end

	local out: { Node } = {}
	for _, key in roots do
		table.insert(out, visit(key, {}))
	end
	return out
end

--- Whether a dismissed tree stays hidden: a re-report revives it, a non-terminal dismissal
--- revives on any status change, and a done-dismissed tree revives on a descendant failure.
function isDismissed(node: Node, dismissal: Dismissal): boolean
	if node.reportedAt > dismissal.at then
		return false
	end
	local terminal = dismissal.status == "done" or dismissal.status == "error"
	if not terminal or node.status == "error" then
		if node.status ~= dismissal.status then
			return false
		end
	end
	return true
end

--- The forest with dismissed subtrees dropped, rebuilt so parents roll up from what is left.
function pruned(entries: EntryMap): { Node }
	local byKey = collect(entries)
	local roots = build(byKey)
	local drop: { [string]: boolean } = {}
	local found = false

	local function markKeys(node: Node)
		drop[node.key] = true
		for _, child in node.children do
			markKeys(child)
		end
	end

	local function walk(node: Node)
		local dismissal = node.dismissed
		if dismissal ~= nil and isDismissed(node, dismissal) then
			markKeys(node)
			found = true
			return
		end
		for _, child in node.children do
			walk(child)
		end
	end

	for _, root in roots do
		walk(root)
	end
	if not found then
		return roots
	end

	local remaining: { [string]: Entry } = {}
	for key, entry in pairs(byKey) do
		if not drop[key] then
			remaining[key] = entry
		end
	end
	return build(remaining)
end

--- Depth-first rows, parents before children. A collapsed root hides its whole subtree.
function rows(nodes: { Node }, collapsed: { [string]: boolean }?): { Row }
	local out: { Row } = {}
	local function visit(node: Node, depth: number)
		table.insert(out, { node = node, depth = depth })
		if collapsed ~= nil and collapsed[node.key] then
			return
		end
		for _, child in node.children do
			visit(child, depth + 1)
		end
	end
	for _, node in nodes do
		visit(node, 0)
	end
	return out
end

function flatten(nodes: { Node }): { Node }
	local out: { Node } = {}
	for _, row in rows(nodes, nil) do
		table.insert(out, row.node)
	end
	return out
end

function countActive(nodes: { Node }): number
	local total = 0
	for _, node in flatten(nodes) do
		if node.status == "running" or node.status == "waiting" then
			total += 1
		end
	end
	return total
end

function countDescendants(node: Node): number
	local total = 0
	for _, child in node.children do
		total += 1 + countDescendants(child)
	end
	return total
end

--- Headline counts over every entry, before a view hides anything.
function summary(entries: EntryMap): Summary
	local active = 0
	local pending = 0
	local done = 0
	local dismissed = 0
	for _, entry in pairs(collect(entries)) do
		local status = entry.status
		if status == "running" or status == "waiting" then
			active += 1
		elseif status == "pending" then
			pending += 1
		elseif status == "done" then
			done += 1
		end
		if entry.dismissed ~= nil then
			dismissed += 1
		end
	end
	return { active = active, pending = pending, done = done, dismissed = dismissed }
end

function tone(status: string): Tone
	if status == "done" then
		return "success"
	elseif status == "error" then
		return "danger"
	elseif status == "waiting" then
		return "warning"
	end
	return "accent"
end

--- The semantic color of a status dot.
function statusColor(status: string): string
	if status == "done" then
		return "status-success"
	elseif status == "error" then
		return "status-danger"
	elseif status == "waiting" then
		return "status-warning"
	elseif status == "pending" then
		return "icon-weaker"
	end
	return "accent"
end

--- A text status mark, for the emoji indicator styles and for a row that wants a character.
function glyph(style: string, status: string): string
	if style == "circles" then
		if status == "done" then
			return "🟢"
		elseif status == "error" then
			return "🔴"
		elseif status == "waiting" then
			return "🟡"
		elseif status == "pending" then
			return "⚪"
		end
		return "🔵"
	elseif style == "checkbox" then
		if status == "done" then
			return "✅"
		elseif status == "error" then
			return "❌"
		elseif status == "waiting" then
			return "⏳"
		elseif status == "pending" then
			return "⬜"
		end
		return "🔄"
	end
	if status == "done" then
		return "✓"
	elseif status == "error" then
		return "✗"
	elseif status == "waiting" then
		return "◐"
	elseif status == "pending" then
		return "○"
	end
	return "●"
end

--- "60%" for a fraction, nil when the reporter gave none.
function pct(progress: number?): string?
	if progress == nil then
		return nil
	end
	return `{math.round(progress * 100)}%`
end

--- A block bar, "██████░░░░" for 0.6 over ten segments.
function bar(progress: number?, segments: number?): string
	local count = segments or 10
	local value = if progress ~= nil then math.clamp(progress, 0, 1) else 0
	local filled = math.round(value * count)
	return ("█"):rep(filled) .. ("░"):rep(count - filled)
end

--- " · 60% · & 3 more" style suffix for a compact row, "" when neither applies.
function compactSuffix(progress: number?, hidden: number): string
	local parts: { string } = {}
	local percent = pct(progress)
	if percent ~= nil then
		table.insert(parts, percent)
	end
	if hidden > 0 then
		table.insert(parts, `& {hidden} more`)
	end
	return table.concat(parts, " · ")
end

--- "just now", "42s ago", "5m ago", "2h ago", "3d ago".
function ago(at: number, now: number): string
	local delta = math.max(0, now - at) / 1000
	if delta < 10 then
		return "just now"
	elseif delta < 60 then
		return `{math.floor(delta)}s ago`
	elseif delta < 3600 then
		return `{math.floor(delta / 60)}m ago`
	elseif delta < 86400 then
		return `{math.floor(delta / 3600)}h ago`
	end
	return `{math.floor(delta / 86400)}d ago`
end

--- The first `limit` bytes of text with an ellipsis: cut on a character boundary, never inside
--- one, so a multi-byte name never reaches the renderer as broken bytes.
function shorten(text: string, limit: number): string
	if #text <= limit then
		return text
	end
	local cut = limit
	while cut > 0 do
		local byte = text:byte(cut + 1)
		if byte == nil or byte < 0x80 or byte >= 0xC0 then
			break
		end
		cut -= 1
	end
	local head = text:sub(1, cut):gsub("%s+$", "")
	return head .. "…"
end

--- The branch prefix a flattened row's title gets, by depth.
function indent(depth: number): string
	if depth <= 0 then
		return ""
	end
	return NBSP:rep(depth * 2) .. "└─ "
end

--- "1.4 KiB", "820 B".
function bytes(count: number): string
	if count ~= count or count <= 0 then
		return "0 B"
	elseif count < 1024 then
		return `{count} B`
	elseif count < 1024 * 1024 then
		return `{string.format("%.1f", count / 1024)} KiB`
	end
	return `{string.format("%.1f", count / (1024 * 1024))} MiB`
end

return {
	normalize = normalize,
	oneLine = oneLine,
	statusOf = statusOf,
	entryOf = entryOf,
	collect = collect,
	build = build,
	isDismissed = isDismissed,
	pruned = pruned,
	rows = rows,
	flatten = flatten,
	countActive = countActive,
	countDescendants = countDescendants,
	summary = summary,
	tone = tone,
	statusColor = statusColor,
	glyph = glyph,
	pct = pct,
	bar = bar,
	compactSuffix = compactSuffix,
	shorten = shorten,
	ago = ago,
	indent = indent,
	bytes = bytes,
}
