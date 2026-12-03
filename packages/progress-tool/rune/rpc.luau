--!strict
-- Typed wrappers over the progress plugin's server RPC.
--
-- The server half (src/index.ts, src/rpc.ts) keeps running as it is; this file mirrors the input
-- and output shapes of the methods the Rune half calls, so a rename in rpc.ts shows up here as a
-- wrong type rather than as an empty panel.
--
-- Every call returns the method's output and, on failure, why: (`output`, `error`). Nothing throws,
-- so a render's refresh can show the failure instead of losing it in the console.

--- The RPC id `Rpc.define({ id = ... })` registers in src/rpc.ts.
local RPC_ID = "opencode-progress"

--- Calls one method: `Server:RpcAsync(RPC_ID, method, input)` in init.luau, unwrapped.
export type Call = (method: string, input: any?) -> (any?, string?)

--- The `entries` map: storage keys to raw entry records.
export type EntryMap = { [string]: any }

export type ListInput = {
	--- The viewer's session; child and grandchild entries roll up to its root on the server.
	sessionID: string,
	--- `"session"` (the default) or `"all"` for every session in the store.
	scope: ("session" | "all")?,
}

export type ListOutput = {
	entries: EntryMap,
	updatedAt: number,
	revision: string?,
}

export type DismissInput = {
	--- The storage key, which may be session-scoped: not the bare task id.
	key: string,
	--- The rolled-up status at dismiss time; it drives revival.
	status: string,
}

export type DismissOutput = { ok: boolean }

export type ClearInput = { sessionID: string }
export type ClearOutput = { ok: boolean, cleared: number }

export type HardClearOutput = { ok: boolean, removed: number, freedBytes: number }

export type StatsInput = { sessionID: string }

export type Stats = {
	entries: number,
	active: number,
	done: number,
	error: number,
	dismissed: number,
	cleared: number,
	bytes: number,
}

export type IndicatorStyle = "dot" | "circles" | "checkbox"

export type SetIndicatorStyleInput = { indicatorStyle: IndicatorStyle }

export type SetIndicatorStyleOutput = {
	ok: boolean,
	indicatorStyle: IndicatorStyle,
	file: string?,
	error: string?,
}

--- What the six methods this half calls return.
export type Client = {
	list: (input: ListInput) -> (ListOutput?, string?),
	dismiss: (input: DismissInput) -> (DismissOutput?, string?),
	clear: (input: ClearInput) -> (ClearOutput?, string?),
	hardClearSession: (input: { sessionID: string }) -> (HardClearOutput?, string?),
	stats: (input: StatsInput) -> (Stats?, string?),
	setIndicatorStyle: (input: SetIndicatorStyleInput) -> (SetIndicatorStyleOutput?, string?),
}

--- The body of a successful answer: the host may hand back the method's output alone, or wrap it
--- as `{ output = ... }` or `{ data = { output = ... } }`.
local function unwrap(response: any): (any?, string?)
	if type(response) ~= "table" then
		return nil, "no response from the progress server"
	end
	if response.ok ~= true then
		local reason = "request failed"
		local errorText = response.error
		if type(errorText) == "string" and errorText ~= "" then
			reason = errorText
		else
			local status = response.status
			if type(status) == "number" then
				reason = `HTTP {status}`
			end
		end
		local body = response.text
		if type(body) == "string" and body ~= "" and #body <= 240 then
			reason = reason .. " (" .. body .. ")"
		end
		return nil, reason
	end
	local json = response.json
	if type(json) ~= "table" then
		return nil, "the progress server answered without JSON"
	end
	local output = json.output
	if type(output) == "table" then
		return output, nil
	end
	local data = json.data
	if type(data) == "table" then
		local inner = data.output
		if type(inner) == "table" then
			return inner, nil
		end
		return data, nil
	end
	return json, nil
end

--- A client over `call`.
local function new(call: Call): Client
	return {
		list = function(input: ListInput): (ListOutput?, string?)
			local out, err = call("list", input)
			if out == nil then
				return nil, err or "list failed"
			end
			if type(out.entries) ~= "table" then
				return nil, "list returned no entries"
			end
			return out :: ListOutput, nil
		end,
		dismiss = function(input: DismissInput): (DismissOutput?, string?)
			local out, err = call("dismiss", input)
			if out == nil then
				return nil, err or "dismiss failed"
			end
			if out.ok ~= true then
				return nil, "the progress server did not dismiss that entry"
			end
			return out :: DismissOutput, nil
		end,
		clear = function(input: ClearInput): (ClearOutput?, string?)
			local out, err = call("clear", input)
			if out == nil then
				return nil, err or "clear failed"
			end
			return out :: ClearOutput, nil
		end,
		hardClearSession = function(input: { sessionID: string }): (HardClearOutput?, string?)
			local out, err = call("hardClearSession", input)
			if out == nil then
				return nil, err or "hard clear failed"
			end
			return out :: HardClearOutput, nil
		end,
		stats = function(input: StatsInput): (Stats?, string?)
			local out, err = call("stats", input)
			if out == nil then
				return nil, err or "stats failed"
			end
			return out :: Stats, nil
		end,
		setIndicatorStyle = function(input: SetIndicatorStyleInput): (SetIndicatorStyleOutput?, string?)
			local out, err = call("setIndicatorStyle", input)
			if out == nil then
				return nil, err or "the indicator style was not saved"
			end
			return out :: SetIndicatorStyleOutput, nil
		end,
	}
end

return {
	RPC_ID = RPC_ID,
	unwrap = unwrap,
	new = new,
}
