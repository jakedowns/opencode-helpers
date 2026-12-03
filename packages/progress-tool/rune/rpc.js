// Typed wrappers over the progress plugin's server RPC.
//
// The server half (src/index.ts, src/rpc.ts) keeps running as it is; this file mirrors the input
// and output shapes of the methods the Rune half calls, so a rename in rpc.ts shows up here as a
// wrong type rather than as an empty panel.
//
// Every call settles as a pair: (output, error). Nothing throws, so a render's refresh can show
// the failure instead of losing it in the console.
//
// Ported from rpc.luau. The Luau's Server:RpcAsync was synchronous and returned the response
// table; under contract 1.15 it is Server.RpcAsync, a Promise<ServerResponse> (api.md: Server,
// "Calls a server plugin RPC method (POST /api/rpc/<rpcId>/<method>) ... Since 1.15"). So call()
// is awaited, unwrap() reads the same ok/json/error/status/text fields, and every wrapper is
// async.

/** A Call sends one method and resolves with the server's raw ServerResponse.
 * @typedef {(method: string, input?: any) => Promise<any>} Call */

/** The entries map: storage keys to raw entry records.
 * @typedef {Record<string, any>} EntryMap */

/** @typedef {{ sessionID: string, scope?: "session" | "all" }} ListInput */
/** @typedef {{ entries: EntryMap, updatedAt: number, revision?: string }} ListOutput */
/** @typedef {{ key: string, status: string }} DismissInput */
/** @typedef {{ ok: boolean }} DismissOutput */
/** @typedef {{ sessionID: string }} ClearInput */
/** @typedef {{ ok: boolean, cleared: number }} ClearOutput */
/** @typedef {{ ok: boolean, removed: number, freedBytes: number }} HardClearOutput */
/** @typedef {{ sessionID: string }} StatsInput */
/** @typedef {{ entries: number, active: number, done: number, error: number, dismissed: number, cleared: number, bytes: number }} Stats */
/** @typedef {"dot" | "circles" | "checkbox"} IndicatorStyle */
/** @typedef {{ indicatorStyle: IndicatorStyle }} SetIndicatorStyleInput */
/** @typedef {{ ok: boolean, indicatorStyle: IndicatorStyle, file?: string, error?: string }} SetIndicatorStyleOutput */
/** @typedef {"default" | "compact" | "ultra-compact"} TreeTheme */
/** @typedef {{ theme: TreeTheme, barStyle?: "blocks" | "emoji" }} SetTreeThemeInput */
/** @typedef {{ ok: boolean, theme: TreeTheme, barStyle?: "blocks" | "emoji", file?: string, error?: string }} SetTreeThemeOutput */

/** The RPC id Rpc.define({ id = ... }) registers in src/rpc.ts. */
const RPC_ID = "opencode-progress";

/**
 * The body of a successful answer: the host may hand back the method's output alone, or wrap it
 * as { output } or { data: { output } }.
 * @param {any} response
 * @returns {[any, string | undefined]}
 */
function unwrap(response) {
    if (response === null || typeof response !== "object") {
        return [undefined, "no response from the progress server"];
    }
    if (response.ok !== true) {
        let reason = "request failed";
        const errorText = response.error;
        if (typeof errorText === "string" && errorText !== "") {
            reason = errorText;
        } else {
            const status = response.status;
            if (typeof status === "number") {
                reason = "HTTP " + status;
            }
        }
        const body = response.text;
        if (typeof body === "string" && body !== "" && body.length <= 240) {
            reason = reason + " (" + body + ")";
        }
        return [undefined, reason];
    }
    const json = response.json;
    if (json === null || typeof json !== "object") {
        return [undefined, "the progress server answered without JSON"];
    }
    const output = json.output;
    if (output !== null && typeof output === "object") {
        return [output, undefined];
    }
    const data = json.data;
    if (data !== null && typeof data === "object") {
        const inner = data.output;
        if (inner !== null && typeof inner === "object") {
            return [inner, undefined];
        }
        return [data, undefined];
    }
    return [json, undefined];
}

/**
 * One call, settled: its output and, on failure, why. A rejected call is a failure like any
 * other rather than an exception out of a signal callback.
 * @param {Call} call
 * @param {string} method
 * @param {any} input
 * @returns {Promise<[any, string | undefined]>}
 */
async function invoke(call, method, input) {
    try {
        return unwrap(await call(method, input));
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return [undefined, message === "" ? "the progress server did not answer" : message];
    }
}

/**
 * A client over call.
 * @param {Call} call
 */
function newClient(call) {
    return {
        /**
         * @param {ListInput} input
         * @returns {Promise<[ListOutput | undefined, string | undefined]>}
         */
        async list(input) {
            const [out, err] = await invoke(call, "list", input);
            if (out === undefined || out === null) {
                return [undefined, err ?? "list failed"];
            }
            if (out.entries === null || typeof out.entries !== "object") {
                return [undefined, "list returned no entries"];
            }
            return [out, undefined];
        },
        /**
         * @param {DismissInput} input
         * @returns {Promise<[DismissOutput | undefined, string | undefined]>}
         */
        async dismiss(input) {
            const [out, err] = await invoke(call, "dismiss", input);
            if (out === undefined || out === null) {
                return [undefined, err ?? "dismiss failed"];
            }
            if (out.ok !== true) {
                return [undefined, "the progress server did not dismiss that entry"];
            }
            return [out, undefined];
        },
        /**
         * @param {ClearInput} input
         * @returns {Promise<[ClearOutput | undefined, string | undefined]>}
         */
        async clear(input) {
            const [out, err] = await invoke(call, "clear", input);
            if (out === undefined || out === null) {
                return [undefined, err ?? "clear failed"];
            }
            return [out, undefined];
        },
        /**
         * @param {{ sessionID: string }} input
         * @returns {Promise<[HardClearOutput | undefined, string | undefined]>}
         */
        async hardClearSession(input) {
            const [out, err] = await invoke(call, "hardClearSession", input);
            if (out === undefined || out === null) {
                return [undefined, err ?? "hard clear failed"];
            }
            return [out, undefined];
        },
        /**
         * @param {StatsInput} input
         * @returns {Promise<[Stats | undefined, string | undefined]>}
         */
        async stats(input) {
            const [out, err] = await invoke(call, "stats", input);
            if (out === undefined || out === null) {
                return [undefined, err ?? "stats failed"];
            }
            return [out, undefined];
        },
        /**
         * @param {SetIndicatorStyleInput} input
         * @returns {Promise<[SetIndicatorStyleOutput | undefined, string | undefined]>}
         */
        async setIndicatorStyle(input) {
            const [out, err] = await invoke(call, "setIndicatorStyle", input);
            if (out === undefined || out === null) {
                return [undefined, err ?? "the indicator style was not saved"];
            }
            return [out, undefined];
        },
        /**
         * @param {SetTreeThemeInput} input
         * @returns {Promise<[SetTreeThemeOutput | undefined, string | undefined]>}
         */
        async setTreeTheme(input) {
            const [out, err] = await invoke(call, "setTreeTheme", input);
            if (out === undefined || out === null) {
                return [undefined, err ?? "the tree theme was not saved"];
            }
            return [out, undefined];
        },
    };
}

module.exports = {
    RPC_ID,
    unwrap,
    new: newClient,
};
