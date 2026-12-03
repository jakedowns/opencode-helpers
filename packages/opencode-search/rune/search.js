// Decoding for the message search: the answer `jakedowns.search` gives (src/rpc.ts) and the
// sentence a failure should read as. Pure: no host services and no `require`, so it type-checks
// (and unit-tests) on its own.

/**
 * One session a query matched, as the picker shows it.
 * @typedef {object} Hit
 * @property {string} sessionID
 * @property {string} [messageID] The message that matched best in it, when the index knows one.
 * @property {string} title
 * @property {string} when
 * @property {string} category
 * @property {string} snippet
 * @property {number} at
 */

/**
 * A `ServerResponse`, described without the host's type so this module stays plain.
 * @typedef {object} Answer
 * @property {boolean} ok
 * @property {number} status
 * @property {any} [json]
 * @property {string} text
 * @property {string} [error]
 */

const CLIP = 200;

/**
 * @param {string} text
 * @returns {string}
 */
function trim(text) {
    return text.replace(/^\s+/, "").replace(/\s+$/, "");
}

/**
 * @param {any} value
 * @returns {string}
 */
function words(value) {
    return typeof value === "string" ? value : "";
}

/**
 * @param {any} value
 * @returns {number}
 */
function number(value) {
    return typeof value === "number" ? value : 0;
}

/**
 * The method's output from the answer's JSON. The HTTP RPC endpoint wraps a method's output as
 * `{ output }`; a host may also hand back `{ data: { output } }` or the output alone. Reading
 * `results` straight off the body silently finds nothing, which reads as "no matches".
 * @param {any} json
 * @returns {any}
 */
function payload(json) {
    if (json === null || typeof json !== "object") {
        return json;
    }
    const output = json.output;
    if (output !== null && typeof output === "object") {
        return output;
    }
    const data = json.data;
    if (data !== null && typeof data === "object") {
        const inner = data.output;
        if (inner !== null && typeof inner === "object") {
            return inner;
        }
        return data;
    }
    return json;
}

/**
 * The hits in an answer's JSON (`{ results: Hit[] }`, possibly inside `{ output }`), skipping
 * anything malformed.
 * @param {any} json
 * @returns {Hit[]}
 */
function decode(json) {
    /** @type {Hit[]} */
    const hits = [];
    const body = payload(json);
    if (body === null || typeof body !== "object") {
        return hits;
    }
    const results = body.results;
    if (!Array.isArray(results)) {
        return hits;
    }
    for (const item of results) {
        if (item === null || typeof item !== "object") {
            continue;
        }
        if (typeof item.sessionID !== "string" || item.sessionID === "") {
            continue;
        }
        /** @type {string | undefined} */
        const messageID =
            typeof item.messageID === "string" && item.messageID !== "" ? item.messageID : undefined;
        const title = words(item.title);
        hits.push({
            sessionID: item.sessionID,
            messageID: messageID,
            title: title === "" ? "Untitled" : title,
            when: words(item.when),
            category: words(item.category),
            snippet: words(item.snippet),
            at: number(item.at),
        });
    }
    return hits;
}

/**
 * @param {string} text
 * @returns {string}
 */
function clip(text) {
    const flat = text.replace(/\s+/g, " ");
    if (flat.length > CLIP) {
        return flat.slice(0, CLIP) + "\u2026";
    }
    return flat;
}

/**
 * Why a request failed, in a sentence the dialog can show as it is.
 * @param {Answer} answer
 * @returns {string}
 */
function failure(answer) {
    if (answer.status === 0) {
        return "No answer from the server: is it still connected?";
    }
    if (answer.status === 404) {
        return "This server does not run the search plugin (jakedowns.search).";
    }
    const reason = answer.error;
    if (typeof reason === "string" && reason !== "") {
        return clip(reason);
    }
    const body = clip(typeof answer.text === "string" ? answer.text : "");
    if (body !== "") {
        return `HTTP ${answer.status}: ${body}`;
    }
    return `HTTP ${answer.status}`;
}

module.exports = { trim, payload, decode, failure };
