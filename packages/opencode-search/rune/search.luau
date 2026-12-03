--!strict
-- Decoding for the message search: the answer `jakedowns.search` gives (src/rpc.ts) and the
-- sentence a failure should read as. Pure: no host services, so `luau-analyze --mode=strict`
-- can check this module on its own.

export type Hit = {
    sessionID: string,
    --- The message that matched best in it, when the index knows one.
    messageID: string?,
    title: string,
    when: string,
    category: string,
    snippet: string,
    at: number,
}

--- A `ServerResponse`, described without the host's type so this module stays plain Luau.
export type Answer = {
    ok: boolean,
    status: number,
    json: any?,
    text: string,
    error: string?,
}

local CLIP = 200

local search = {}

function search.trim(text: string): string
    return (text:gsub("^%s+", ""):gsub("%s+$", ""))
end

local function words(value: any): string
    if type(value) == "string" then
        return value
    end
    return ""
end

local function number(value: any): number
    if type(value) == "number" then
        return value
    end
    return 0
end

--- The method's output: the HTTP RPC endpoint wraps it as `{ output = ... }`, and a host
--- may hand back `{ data = { output = ... } }` or the output alone.
local function payload(json: any): any
    if type(json) ~= "table" then
        return json
    end
    if type(json.output) == "table" then
        return json.output
    end
    if type(json.data) == "table" then
        if type(json.data.output) == "table" then
            return json.data.output
        end
        return json.data
    end
    return json
end

--- The hits in an answer's JSON (`{ results = { Hit } }`, possibly inside `{ output }`),
--- skipping anything malformed.
function search.decode(json: any): { Hit }
    local hits: { Hit } = {}
    local body = payload(json)
    if type(body) ~= "table" then
        return hits
    end
    local results = body.results
    if type(results) ~= "table" then
        return hits
    end
    for _, item in results do
        if type(item) == "table" and type(item.sessionID) == "string" and item.sessionID ~= "" then
            local messageID: string? = nil
            if type(item.messageID) == "string" and item.messageID ~= "" then
                messageID = item.messageID
            end
            local title = words(item.title)
            if title == "" then
                title = "Untitled"
            end
            table.insert(hits, {
                sessionID = item.sessionID,
                messageID = messageID,
                title = title,
                when = words(item.when),
                category = words(item.category),
                snippet = words(item.snippet),
                at = number(item.at),
            })
        end
    end
    return hits
end

local function clip(text: string): string
    local flat = (text:gsub("%s+", " "))
    if #flat > CLIP then
        return flat:sub(1, CLIP) .. "\u{2026}"
    end
    return flat
end

--- Why a request failed, in a sentence the dialog can show as it is.
function search.failure(answer: Answer): string
    if answer.status == 0 then
        return "No answer from the server: is it still connected?"
    end
    if answer.status == 404 then
        return "This server does not run the search plugin (jakedowns.search)."
    end
    local reason = answer.error
    if reason ~= nil and reason ~= "" then
        return clip(reason)
    end
    local body = clip(answer.text)
    if body ~= "" then
        return `HTTP {answer.status}: {body}`
    end
    return `HTTP {answer.status}`
end

return search
