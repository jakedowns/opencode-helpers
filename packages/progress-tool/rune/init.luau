--!strict
-- Progress: the session's task trees in a side panel, and a pill above the composer that
-- summarizes the active one.
--
-- Rune half of the progress plugin. The server half keeps running unchanged: this window half
-- talks to its `opencode-progress` RPC through `Server:RpcAsync`, mirrors the state it reads, and
-- never writes the store itself — dismiss, clear and the indicator style all go through RPC.

local plugin = require("@opencode/plugin")
local ui = require("@opencode/ui")
local tree = require("@self/tree")
local rpc = require("@self/rpc")

--- How often the window asks for the session's entries. The rpc event shortens this; the poll is
--- what keeps the panel live when no event arrives.
local POLL_SECONDS = 2
--- Rows the pill's menu lists before it stops. The panel lists every row.
local PILL_ROWS = 7
--- The most sessions one tick polls, whatever surfaces asked for.
local POLLED_MAX = 4

--- The window's own preferences. Both are memory-backed, as Electron's are: the indicator style
--- is the server's setting mirrored here, the mode is this window's placement.
type Prefs = {
	mode: string,
	indicator: string,
}

local TITLE: ui.TextProps = table.freeze({ size = 14, weight = "semibold" })
local ROOT_TITLE: ui.TextProps = table.freeze({ size = 13, weight = "semibold" })
local ROW_TITLE: ui.TextProps = table.freeze({ size = 12.5, color = "text-base" })
local WEAK: ui.TextProps = table.freeze({ size = 11.5, color = "text-weak" })
local WEAKER: ui.TextProps = table.freeze({ size = 11, color = "text-weaker" })
local PERCENT: ui.TextProps = table.freeze({ size = 11, color = "text-weak", tabular = true })
local HINT: ui.TextProps = table.freeze({ size = 12, color = "text-weak" })
local DETAIL: ui.TextProps = table.freeze({ size = 11.5, color = "text-weak", truncate = true })
local BAR: ui.TextProps = table.freeze({ size = 11, mono = true, noWrap = true })
local DANGER: ui.TextProps = table.freeze({ size = 12, color = "status-danger" })

return plugin.defineWindow(function(ctx)
	local Server = ctx:GetService("Server")
	local Sessions = ctx:GetService("Sessions")
	local Layout = ctx:GetService("Layout")
	local Store = ctx:GetService("Store")
	local Dialog = ctx:GetService("Dialog")
	local Toast = ctx:GetService("Toast")
	local System = ctx:GetService("System")

	local client = rpc.new(function(method: string, input: any?): (any?, string?)
		return rpc.unwrap(Server:RpcAsync(rpc.RPC_ID, method, input))
	end)

	local prefs = Store:Memory("ui", { mode = "composer", indicator = "dot" } :: Prefs)

	-- Per session: the entries the last list returned, whether one has landed, and why the last
	-- one failed. Keyed by session id because the panel and the pill may be showing two.
	local snapshots: { [string]: { [string]: any } } = {}
	local seen: { [string]: boolean } = {}
	local failures: { [string]: string } = {}
	-- Sessions a surface is drawing: the poller refreshes these and nothing else.
	local wanted: { [string]: boolean } = {}
	local inflight: { [string]: boolean } = {}
	-- Roots the user collapsed; the pill and the panel share it, and it is not persisted.
	local collapsed: { [string]: boolean } = {}

	local changed = ctx:CreateSignal()
	local running = true
	local lastEventAt = 0

	local function snapshot(sessionId: string): { [string]: any }
		local entries = snapshots[sessionId]
		return if entries ~= nil then entries else {}
	end

	--- One list call. Yields; call it from a task or a handler.
	local function refresh(sessionId: string)
		if sessionId == "" or inflight[sessionId] then
			return
		end
		inflight[sessionId] = true
		local out, err = client.list({ sessionID = sessionId, scope = "session" })
		inflight[sessionId] = nil
		if out == nil then
			failures[sessionId] = err or "the progress server did not answer"
			changed:Fire()
			return
		end
		snapshots[sessionId] = out.entries
		failures[sessionId] = nil
		seen[sessionId] = true
		changed:Fire()
	end

	local function refreshSoon(sessionId: string)
		task.defer(function()
			refresh(sessionId)
		end)
	end

	--- A surface is drawing this session now: refresh it once, and let the poller keep it fresh.
	local function noteWanted(sessionId: string)
		if sessionId == "" then
			return
		end
		if not wanted[sessionId] then
			wanted[sessionId] = true
			refreshSoon(sessionId)
		end
	end

	local function wantedIds(): { string }
		local out: { string } = {}
		for sessionId in wanted do
			table.insert(out, sessionId)
		end
		return out
	end

	-- The poll: the panel is a window over a file the server writes, so it asks again on a clock.
	task.spawn(function()
		while running do
			task.wait(POLL_SECONDS)
			for index, sessionId in wantedIds() do
				if not running or index > POLLED_MAX then
					break
				end
				refresh(sessionId)
			end
		end
	end)

	ctx.Disposing:Connect(function()
		running = false
	end)

	--- The server announces a change as an rpc event. The prefix is the host's rendering of the
	--- plugin's rpc id, which is why both spellings are tried; a burst collapses into one refresh.
	local function noteEvent()
		local now = System:Now()
		if now - lastEventAt < 150 then
			return
		end
		lastEventAt = now
		for _, sessionId in wantedIds() do
			refreshSoon(sessionId)
		end
	end
	for _, prefix in { "rpc.opencode-progress.updated", "rpc.opencode.progress.updated" } do
		Server:OnEvent(prefix):Connect(function()
			noteEvent()
		end)
	end

	local initial = Sessions:Routed()
	if initial ~= nil then
		noteWanted(initial.id)
	end
	Sessions.RoutedChanged:Connect(function(session)
		-- One window routes one session, so the polled set is replaced rather than grown: a window
		-- that has visited fifty sessions must not ask about fifty of them every two seconds.
		table.clear(wanted)
		if session ~= nil then
			noteWanted(session.id)
		end
	end)

	local function routedId(): string?
		local session = Sessions:Routed()
		if session == nil then
			return nil
		end
		return session.id
	end

	----------------------------------------------------------------------------------------------
	-- Writes. Each marks the change locally first so the row leaves at once, then asks the server
	-- and reloads: the dismissal is the server's record, not ours.
	----------------------------------------------------------------------------------------------

	local function markDismissed(sessionId: string, key: string, status: string)
		local entries = snapshots[sessionId]
		if entries == nil then
			return
		end
		local raw = entries[key]
		if type(raw) == "table" then
			raw.dismissed = { status = status, at = System:Now() }
		end
	end

	local function dismissEntry(sessionId: string, key: string, status: string)
		markDismissed(sessionId, key, status)
		changed:Fire()
		task.defer(function()
			local _, err = client.dismiss({ key = key, status = status })
			if err ~= nil then
				Toast:Error("Couldn't dismiss that task", err)
			end
			refresh(sessionId)
		end)
	end

	local function dismissAll(sessionId: string)
		local roots = tree.pruned(snapshot(sessionId))
		if #roots == 0 then
			return
		end
		local targets: { { key: string, status: string } } = {}
		for _, root in roots do
			markDismissed(sessionId, root.key, root.status)
			table.insert(targets, { key = root.key, status = root.status })
		end
		changed:Fire()
		task.defer(function()
			local dismissed = 0
			for _, target in targets do
				local _, err = client.dismiss({ key = target.key, status = target.status })
				if err ~= nil then
					Toast:Error("Couldn't dismiss every task", err)
					break
				end
				dismissed += 1
			end
			if dismissed > 0 then
				local label = if dismissed == 1 then "tree" else "trees"
				Toast:Info("Progress", `Dismissed {dismissed} {label}`)
			end
			refresh(sessionId)
		end)
	end

	local function clearList(sessionId: string)
		local candidates = 0
		for _, raw in pairs(snapshot(sessionId)) do
			if type(raw) == "table" and raw.cleared == nil then
				local status = raw.status
				if status == "done" or status == "error" or raw.dismissed ~= nil then
					candidates += 1
				end
			end
		end
		if candidates == 0 then
			Toast:Info("Nothing to clear", "No finished or dismissed entries.")
			return
		end
		local label = if candidates == 1 then "entry" else "entries"
		local sure = Dialog:ConfirmAsync({
			title = "Clear progress list?",
			body = `{candidates} finished or dismissed {label} will be hidden. Records stay on disk; running tasks keep showing.`,
			confirmLabel = "Clear list",
			destructive = true,
		})
		if not sure then
			return
		end
		local out, err = client.clear({ sessionID = sessionId })
		if out == nil then
			Toast:Error("Clear failed", err)
			return
		end
		if not out.ok then
			Toast:Error("Clear failed", "the progress server declined")
			return
		end
		Toast:Success("Progress list cleared", `{out.cleared} hidden; records kept.`)
		refresh(sessionId)
	end

	local function hardClearSession(sessionId: string)
		local stats, statsError = client.stats({ sessionID = sessionId })
		if stats == nil then
			Toast:Error("Couldn't read the progress store", statsError)
			return
		end
		if stats.entries == 0 then
			Toast:Info("No progress entries for this session")
			return
		end
		local label = if stats.entries == 1 then "entry" else "entries"
		local sure = Dialog:ConfirmAsync({
			title = "Permanently delete session progress?",
			body = `{stats.entries} {label} (` .. tree.bytes(stats.bytes) .. ") will be removed from the progress store. The mirrored tasklist file is kept. This cannot be undone.",
			confirmLabel = "Delete permanently",
			destructive = true,
		})
		if not sure then
			return
		end
		local out, err = client.hardClearSession({ sessionID = sessionId })
		if out == nil then
			Toast:Error("Delete failed", err)
			return
		end
		if not out.ok then
			Toast:Error("Delete failed", "the progress server declined")
			return
		end
		local removed = if out.removed == 1 then "entry" else "entries"
		Toast:Success(
			"Session progress deleted",
			`{out.removed} {removed} removed · {tree.bytes(out.freedBytes)} freed.`
		)
		refresh(sessionId)
	end

	--- Pick the indicator family. The server keeps it in the OpenCode config; the same choice
	--- controls how this panel and the pill draw status.
	local function chooseIndicatorStyle()
		local current = prefs:Get().indicator
		local picked = Dialog:SelectAsync({
			title = "Progress: indicator style",
			body = "How status marks draw in the panel and the pill.",
			value = current,
			options = {
				{ value = "dot", label = "● ● ●  Flat dots", description = "Solid status dots (default)" },
				{ value = "circles", label = "🟢 🟡 🔴  Emoji circles", description = "Colored emoji status lights" },
				{ value = "checkbox", label = "✅ ⏳ ❌  Checkbox emoji", description = "Checklist marks for each status" },
			},
		})
		if picked == nil then
			return
		end
		local out, err = client.setIndicatorStyle({ indicatorStyle = picked :: rpc.IndicatorStyle })
		if out == nil then
			Toast:Error("Indicator style not saved", err)
			return
		end
		if not out.ok then
			Toast:Error("Indicator style not saved", out.error or "the progress server declined")
			return
		end
		prefs:Set({ mode = prefs:Get().mode, indicator = out.indicatorStyle })
		changed:Fire()
		Toast:Success("Indicator style", `{out.indicatorStyle} saved to your config.`)
	end

	local function openPanel()
		Layout:OpenPanel("progress", { mode = "select" })
	end

	--- Electron's two placements, in this half's terms: the summary pill above the composer, or
	--- the panel beside it.
	local function swapLayout()
		local nextMode = if prefs:Get().mode == "panel" then "composer" else "panel"
		prefs:Set({ mode = nextMode, indicator = prefs:Get().indicator })
		changed:Fire()
		if nextMode == "panel" then
			openPanel()
			Toast:Info("Progress layout", "Task tree in the side panel")
		else
			Layout:ClosePanel("progress")
			Toast:Info("Progress layout", "Summary above the composer")
		end
	end

	local function withSession(run: (string) -> ()): () -> ()
		return function()
			local sessionId = routedId()
			if sessionId == nil then
				Toast:Info("Progress", "Open a session first")
				return
			end
			run(sessionId)
		end
	end

	----------------------------------------------------------------------------------------------
	-- Rows shared by the panel and the pill
	----------------------------------------------------------------------------------------------

	--- The row's title, with the subagent prefix Electron's root rows carry.
	local function rowTitle(node: tree.Node): string
		if not node.subagent then
			return node.title
		end
		local name = node.subagentName
		if name == nil or tree.oneLine(name) == "" then
			return `[subagent]: {node.title}`
		end
		return `[subagent {tree.shorten(tree.oneLine(name), 19)}]: {node.title}`
	end

	local function indicatorMark(status: string): ui.Node
		local style = prefs:Get().indicator
		if style == "dot" then
			return ui.box({ w = 8, h = 8, radius = 4, fill = tree.statusColor(status) })
		end
		return ui.text(tree.glyph(style, status), { size = 12, noWrap = true })
	end

	--- "2 active · 1 pending · 3 done", or "No tasks" when there is nothing to count.
	local function headline(counts: tree.Summary): string
		local parts: { string } = {}
		if counts.active > 0 then
			table.insert(parts, `{counts.active} active`)
		end
		if counts.pending > 0 then
			table.insert(parts, `{counts.pending} pending`)
		end
		if counts.done > 0 then
			table.insert(parts, `{counts.done} done`)
		end
		if counts.dismissed > 0 then
			table.insert(parts, `{counts.dismissed} dismissed`)
		end
		if #parts == 0 then
			return "No tasks"
		end
		return table.concat(parts, " · ")
	end

	local function rowNode(view: View, sessionId: string, row: tree.Row, now: number): ui.Node
		local node = row.node
		local isCollapsed = collapsed[node.key] == true
		local titleStyle = if row.depth == 0 then ROOT_TITLE else ROW_TITLE
		local percent = tree.pct(node.progress)

		local line: { ui.Node } = {
			ui.text(rowTitle(node), titleStyle, { grow = 1, minW = 0, wrap = true }),
		}
		if percent ~= nil then
			table.insert(line, ui.text(percent, PERCENT))
		end
		table.insert(line, ui.text(tree.ago(node.updatedAt, now), WEAKER))

		local lines: { ui.Node } = { ui.row({ align = "center", gap = 6, w = "full", minW = 0 }, line) }
		if node.progress ~= nil then
			table.insert(lines, ui.text(tree.bar(node.progress, 10), BAR, { color = tree.statusColor(node.status) }))
		end
		if node.detail ~= nil and node.detail ~= "" then
			table.insert(lines, ui.text(tree.oneLine(node.detail), DETAIL, { w = "full" }))
		end

		local actions: { ui.Node } = {}
		if #node.children > 0 then
			table.insert(actions, ui.button({
				text = if isCollapsed then `+{tree.countDescendants(node)}` else "–",
				size = "small",
				variant = "ghost-muted",
				help = if isCollapsed then "Show the children" else "Hide the children",
				onPress = view:Handler(function()
					collapsed[node.key] = if isCollapsed then nil else true
					changed:Fire()
				end),
			}))
		end
		table.insert(actions, ui.button({
			text = "×",
			size = "small",
			variant = "ghost-muted",
			help = "Dismiss this task",
			onPress = view:Handler(function()
				dismissEntry(sessionId, node.key, node.status)
			end),
		}))

		return ui.row({
			key = node.key,
			w = "full",
			gap = 6,
			align = "start",
			py = 4,
			pl = 2 + row.depth * 12,
		}, {
			ui.box({ w = 10, h = 16, center = true }, { indicatorMark(node.status) }),
			ui.col({ gap = 3, grow = 1, minW = 0 }, lines),
			ui.row({ gap = 2, align = "center" }, actions),
		})
	end

	----------------------------------------------------------------------------------------------
	-- Contributions
	----------------------------------------------------------------------------------------------

	ctx:AddCommand({
		id = "progress.open",
		title = "Progress: open the panel",
		description = "The session's task trees beside the conversation",
		keywords = "progress tasks tree panel open",
		group = "Progress",
		section = "navigation",
		run = function()
			Layout:TogglePanel("progress")
		end,
	})

	ctx:AddCommand({
		id = "progress.swap-layout",
		title = "Progress: swap layout (composer/panel)",
		description = "Summarize the active tree above the prompt, or show it in the panel",
		keywords = "progress layout composer panel pill move",
		group = "Progress",
		section = "navigation",
		run = function()
			swapLayout()
		end,
	})

	ctx:AddCommand({
		id = "progress.clear",
		title = "Progress: clear list (this session)",
		description = "Hide finished and dismissed entries; records stay on disk",
		keywords = "progress clear soft delete dismiss history",
		group = "Progress",
		section = "session",
		requiresSession = true,
		run = withSession(clearList),
	})

	ctx:AddCommand({
		id = "progress.hard-clear-session",
		title = "Progress: hard clear this session",
		description = "Permanently delete this session's progress entries",
		keywords = "progress hard delete purge session store",
		group = "Progress",
		section = "session",
		requiresSession = true,
		run = withSession(hardClearSession),
	})

	ctx:AddCommand({
		id = "progress.indicator-style",
		title = "Progress: indicator style",
		description = "Swap status indicators: flat dots, emoji circles, or checkbox emoji",
		keywords = "progress indicator status dots emoji circles checkbox",
		group = "Progress",
		section = "general",
		run = function()
			chooseIndicatorStyle()
		end,
	})

	ctx:AddMenuItem({
		menu = "session.panel",
		id = "progress",
		title = "Progress",
		description = "Task trees for this session",
		icon = "checklist",
		order = 110,
		run = function()
			Layout:TogglePanel("progress")
		end,
	})

	ctx:AddPanel({
		id = "progress",
		title = "Progress",
		description = "The session's task trees, one row per task",
		icon = "checklist",
		order = 110,
		width = 340,
		mobile = { title = "Progress", order = 110, kind = "menu", icon = "checklist" },
		onFocus = function(props)
			refreshSoon(props.sessionId)
		end,
		render = function(view, props)
			local sessionId = props.sessionId
			noteWanted(sessionId)
			local version = `{sessionId}:{changed:Version()}:{prefs:Version()}`
			return view:Memo("progress-panel", version, function()
				local entries = snapshot(sessionId)
				local roots = tree.pruned(entries)
				local now = System:Now()
				local failure = failures[sessionId]

				local children: { ui.Node } = {
					ui.row({ align = "center", gap = 8 }, {
						ui.text("Progress", TITLE),
						ui.text(headline(tree.summary(entries)), WEAK),
					}),
				}
				if failure ~= nil then
					table.insert(children, ui.text(failure, DANGER))
				end

				local entryCount = 0
				for _ in pairs(entries) do
					entryCount += 1
				end

				if #roots == 0 then
					local hint = ""
					if failure ~= nil then
						hint = "Nothing could be read from the progress server."
					elseif not seen[sessionId] then
						hint = "Reading the progress store…"
					elseif entryCount > 0 then
						hint = "Every task here is dismissed or cleared."
					else
						hint = "No tasks yet. An agent's progress calls and the relay's runs appear here."
					end
					table.insert(children, ui.text(hint, HINT))
				else
					for _, row in tree.rows(roots, collapsed) do
						table.insert(children, rowNode(view, sessionId, row, now))
					end
				end

				-- The footer stays while there is anything to act on, including a list that is
				-- only dismissed rows: "Clear finished" is how those records leave.
				if #roots > 0 or entryCount > 0 then
					local footer: { ui.Node } = {}
					if #roots > 0 then
						table.insert(footer, ui.button({
							text = "Dismiss all",
							size = "small",
							variant = "ghost",
							onPress = view:Handler(function()
								dismissAll(sessionId)
							end),
						}))
					end
					table.insert(footer, ui.button({
						text = "Clear finished",
						size = "small",
						variant = "ghost-muted",
						onPress = view:Handler(function()
							clearList(sessionId)
						end),
					}))
					table.insert(footer, ui.button({
						text = "Hard clear",
						size = "small",
						variant = "ghost-muted",
						onPress = view:Handler(function()
							hardClearSession(sessionId)
						end),
					}))
					table.insert(children, ui.divider({}))
					table.insert(children, ui.row({ gap = 6, wrap = true, align = "center" }, footer))
				end
				return ui.col({ w = "full", h = "full", gap = 8, pad = 10, scrollY = true }, children)
			end)
		end,
	})

	ctx:AddComposerPill({
		id = "progress",
		show = function(props)
			local sessionId = props.sessionId
			noteWanted(sessionId)
			if prefs:Get().mode ~= "composer" then
				return nil
			end

			local entries = snapshot(sessionId)
			local failure = failures[sessionId]
			local roots = tree.pruned(entries)

			if #roots == 0 then
				if failure ~= nil then
					return {
						label = "progress: error",
						title = failure,
						icon = "circle-exclamation",
						tone = "danger",
						rows = {
							{ id = "error", label = failure, icon = "circle-exclamation", tone = "danger" },
							{ id = "open", label = "Open the progress panel", icon = "checklist", run = openPanel },
						},
					}
				end
				if not seen[sessionId] then
					return { label = "progress: loading", title = "Progress", icon = "checklist" }
				end
				return nil
			end

			local active = tree.countActive(roots)
			local top = roots[1]

			local total = 0
			local counted = 0
			for _, root in roots do
				local fraction = root.progress
				if fraction ~= nil then
					total += fraction
					counted += 1
				end
			end

			-- "(2 · 40%) " in front of the title: the counts first, so truncation keeps them.
			local aggregate = if counted > 0 then tree.pct(total / counted) else nil
			local prefix = ""
			if aggregate ~= nil then
				prefix = if #roots > 1 then `({#roots} · {aggregate}) ` else `({aggregate}) `
			elseif #roots > 1 then
				prefix = `({#roots}) `
			end
			local topPercent = tree.pct(top.progress)
			local label = prefix .. tree.oneLine(rowTitle(top))
			if active > 0 and topPercent ~= nil then
				label = `{label} {topPercent}`
			end

			local rows: { ComposerPillRow } = {}
			for _, row in tree.rows(roots, collapsed) do
				if #rows >= PILL_ROWS then
					break
				end
				local node = row.node
				local hidden = if collapsed[node.key] then tree.countDescendants(node) else 0
				local suffix = tree.compactSuffix(node.progress, hidden)
				local rowLabel = tree.indent(row.depth) .. tree.oneLine(rowTitle(node))
				if suffix ~= "" then
					rowLabel = `{rowLabel} · {suffix}`
				end
				local detail = if node.detail ~= nil and tree.oneLine(node.detail) ~= ""
					then tree.oneLine(node.detail)
					else "dismiss"
				table.insert(rows, {
					id = node.key,
					label = rowLabel,
					icon = "circle-x",
					tone = tree.tone(node.status),
					detail = detail,
					run = function()
						dismissEntry(sessionId, node.key, node.status)
					end,
				})
			end

			table.insert(rows, {
				id = "open-panel",
				label = "Open the progress panel",
				icon = "checklist",
				detail = `{#roots} {if #roots == 1 then "tree" else "trees"}`,
				run = openPanel,
			})
			table.insert(rows, {
				id = "dismiss-all",
				label = "✕ Dismiss all",
				run = function()
					dismissAll(sessionId)
				end,
			})

			return {
				label = label,
				icon = "checklist",
				title = headline(tree.summary(entries)),
				rows = rows,
			}
		end,
	})
end)
