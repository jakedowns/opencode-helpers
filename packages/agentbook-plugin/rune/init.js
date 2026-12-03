// Agentbook's Rune half: a session's agentbook thread, its latest page, and the
// ways to put the session onto agentbook, beside the conversation.
//
// Ported from the Electron half (../src/main.ts and ../src/gui.tsx). The page at
// 127.0.0.1:4310 takes a signed-in cookie; this half signs in the way that half
// does (Tailscale identity through agentbook's relay) and falls back to a pasted
// cookie when Rune cannot see the relay's redirects. See "Sign-in" below.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const AGENTBOOK = "http://127.0.0.1:4310";
const ACP_OPENCODE = "acp-opencode";
const SESSION_COOKIE = "agentbook_session";

/** @typedef {{ url: string, label?: string }} ThreadRef */
/** @typedef {{ id?: string, url?: string, label?: string, title?: string, page?: string | null, group?: string | null }} ThreadDetail */
/** @typedef {{ pages: { id: string, title: string }[], groups: { id: string, name: string }[] }} Links */
/** @typedef {{ status: number, location: string, headers: Record<string, string>, text: string, raw: string }} Hop */

const HINT = Object.freeze({ size: 12, color: "text-weak" });
const MUTED = Object.freeze({ size: 11.5, color: "text-weaker" });
const BIRD = Object.freeze({ size: 11.5, color: "text-weak" });
const HEADING = Object.freeze({ size: 15, weight: "semibold" });

/** A sign-in the panel can't do by itself, so it asks for a cookie instead of failing. */
class SignInRequired extends Error {
    /** @param {string} message */
    constructor(message) {
        super(message);
        this.name = "SignInRequired";
    }
}

/** agentbook refused the saved cookie: sign in again rather than treating it as permanent. */
class Unauthorized extends Error {
    /** @param {string} message */
    constructor(message) {
        super(message);
        this.name = "Unauthorized";
    }
}

/** agentbook answered with a status the caller has to see (404 is "no such thread"). */
class StatusError extends Error {
    /** @param {string} message @param {number} status */
    constructor(message, status) {
        super(message);
        this.name = "StatusError";
        this.status = status;
    }
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
    if (error instanceof Error && error.message) return error.message;
    return String(error);
}

/**
 * Read the cookies out of a Set-Cookie header (or several joined with commas).
 * @param {string} raw
 * @param {Map<string, string>} jar
 */
function absorbSetCookie(raw, jar) {
    const re = /(?:^|,\s*)([^=;,\s]+)=([^;]*)/g;
    let match;
    while ((match = re.exec(raw || "")) !== null) {
        if (match[1]) jar.set(match[1], match[2]);
    }
}

/**
 * @param {Map<string, string>} jar
 * @returns {string}
 */
function cookieHeader(jar) {
    return Array.from(jar.entries())
        .map(([name, value]) => name + "=" + value)
        .join("; ");
}

/**
 * One query parameter from a URL, without URL/URLSearchParams (not in this host).
 * @param {string} url
 * @param {string} name
 * @returns {string}
 */
function queryValue(url, name) {
    const at = url.indexOf("?");
    if (at < 0) return "";
    for (const part of url.slice(at + 1).split("&")) {
        const eq = part.indexOf("=");
        const key = eq < 0 ? part : part.slice(0, eq);
        if (key === name) {
            const value = eq < 0 ? "" : part.slice(eq + 1);
            try {
                return decodeURIComponent(value.replace(/\+/g, " "));
            } catch {
                return value;
            }
        }
    }
    return "";
}

/**
 * The page's own reason a relay callback landed without a session, from
 * `?signin=…`, so the panel can show it instead of a generic failure.
 * @param {string} url
 * @returns {string}
 */
function signinReason(url) {
    return queryValue(url, "signin");
}

/**
 * What a pasted field contains: a bare agentbook_session value, or a whole
 * cookie header. Keep the header when it has one.
 * @param {string} text
 * @returns {string}
 */
function normalizeCookie(text) {
    const value = text.trim();
    if (value === "") return "";
    if (value.indexOf("=") < 0) return SESSION_COOKIE + "=" + value;
    return value;
}

/**
 * agentbook's id for a thread its ACP adapter started. Mirrors `acpThreadId` in
 * ../src/main.ts, minus the SHA-256 branch: this host has no crypto module. Real
 * OpenCode session ids are `[\w-]+`, so the clean branch is the one used.
 * @param {string} sessionId
 * @returns {string | null}
 */
function acpThreadId(sessionId) {
    const clean = sessionId.replace(/[^\w-]+/g, "_").replace(/^_+|_+$/g, "");
    if (clean && (ACP_OPENCODE + "-" + clean).length <= 80 && clean === sessionId) {
        return ACP_OPENCODE + "-" + clean;
    }
    return null;
}

/**
 * @param {Hop} hop
 * @returns {boolean}
 */
function isRedirect(hop) {
    return hop.status >= 300 && hop.status < 400;
}

/**
 * Split curl's `-D -` output into its response status, headers and body.
 * @param {string} stdout
 * @returns {Hop}
 */
function parseCurl(stdout) {
    const text = stdout.replace(/\r\n/g, "\n");
    const match = text.match(/^HTTP\/[^\n]*\n([\s\S]*?)\n\n/);
    if (!match) return { status: 0, location: "", headers: {}, text: text, raw: stdout };
    const first = text.slice(0, text.indexOf("\n"));
    const code = first.match(/\s(\d{3})(?:\s|$)/);
    /** @type {Record<string, string>} */
    const headers = {};
    for (const line of match[1].split("\n")) {
        const at = line.indexOf(":");
        if (at <= 0) continue;
        const name = line.slice(0, at).trim().toLowerCase();
        const value = line.slice(at + 1).trim();
        headers[name] = headers[name] ? headers[name] + ", " + value : value;
    }
    return {
        status: code ? Number(code[1]) : 0,
        location: headers.location || "",
        headers: headers,
        text: text.slice(match[0].length),
        raw: stdout,
    };
}

/**
 * Cookies from curl's Netscape-format jar dump (`-c -`).
 * @param {string} text
 * @returns {Map<string, string>}
 */
function parseJar(text) {
    /** @type {Map<string, string>} */
    const cookies = new Map();
    const now = Date.now() / 1000;
    const marker = text.indexOf("# Netscape HTTP Cookie File");
    const jarText = marker >= 0 ? text.slice(marker) : text;
    for (const line of jarText.replace(/\r\n/g, "\n").split("\n")) {
        if (line === "" || (line.charAt(0) === "#" && !line.startsWith("#HttpOnly_"))) continue;
        const row = line.startsWith("#HttpOnly_") ? line.slice("#HttpOnly_".length) : line;
        const parts = row.split("\t");
        if (parts.length < 7) continue;
        // Only the loopback page's cookies: the relay's own domain may be in the
        // jar too, and those must not be sent to agentbook.
        if (parts[0] !== "127.0.0.1" && parts[0] !== "localhost" && parts[0] !== "::1") continue;
        const expires = Number(parts[4] || "0");
        if (expires > 0 && expires < now) continue;
        if (parts[5]) cookies.set(parts[5], parts[6]);
    }
    return cookies;
}

module.exports = plugin.defineWindow((ctx) => {
    const Http = ctx.GetService("Http");
    const Process = ctx.GetService("Process");
    const Store = ctx.GetService("Store");
    const System = ctx.GetService("System");
    const Sessions = ctx.GetService("Sessions");
    const App = ctx.GetService("App");
    const Layout = ctx.GetService("Layout");
    const Toast = ctx.GetService("Toast");

    const changed = ctx.CreateSignal();

    // The session cookie is saved plain (the host's store is the app's own
    // SQLite), reused, and never written to the console. A 401 forgets it and
    // signs in again; that is the re-auth path, not a permanent failure.
    const cookie = Store.Value("cookie", "");
    const threads = Store.Value("threads", /** @type {Record<string, ThreadRef>} */ ({}));
    const paste = ctx.CreateEditor("");

    /** @type {"idle" | "signing-in" | "signed-in" | "needs-cookie"} */
    let phase = cookie.Get() ? "signed-in" : "idle";
    /** How the current cookie was obtained, for the account line. */
    let mode = cookie.Get() ? "saved cookie" : "";
    /** Why automatic sign-in fell back, when it did. */
    let notice = "";
    /** A failed action or read, shown under the actions. */
    let error = "";
    /** @type {ThreadDetail | null} */
    let detail = null;
    /** @type {string} */
    let sessionId = "";
    /** @type {string} */
    let pageTitle = "";
    /** @type {Links} */
    let links = { pages: [], groups: [] };
    /** @type {"promote" | "page" | "group" | null} */
    let busy = null;
    /** @type {{ what: string, url: string } | null} */
    let made = null;
    let showLinks = false;
    let loadedFor = "";
    let refreshing = false;
    /** @type {Promise<string> | null} */
    let signing = null;

    /**
     * @param {string} url
     * @param {Record<string, string>} headers
     * @returns {Promise<Hop>}
     */
    async function hop(url, headers) {
        const res = await Http.FetchAsync({ url: url, headers: headers, timeout: 20 });
        if (res.error) throw new Error(res.error);
        return {
            status: res.status,
            location: res.headers.location || "",
            headers: res.headers,
            text: res.text || "",
            raw: res.text || "",
        };
    }

    /**
     * @param {HttpResponse} res
     * @returns {any}
     */
    function readJson(res) {
        if (res.json !== undefined) return res.json;
        try {
            return JSON.parse(res.text || "{}");
        } catch {
            return null;
        }
    }

    /**
     * @param {string} path
     * @param {Record<string, string>} headers
     * @returns {Promise<any>}
     */
    async function getJson(path, headers) {
        const res = await Http.FetchAsync({ url: AGENTBOOK + path, headers: headers, timeout: 15 });
        if (res.error) throw new Error(res.error);
        if (!res.ok) throw new Error("agentbook answered HTTP " + res.status + " for " + path + ".");
        return readJson(res) || {};
    }

    /**
     * @param {string} header
     * @param {HttpMethod} method
     * @param {string} path
     * @param {any} [body]
     * @returns {Promise<any>}
     */
    async function call(header, method, path, body) {
        const res = await Http.FetchAsync({
            url: AGENTBOOK + path,
            method: method,
            headers: { cookie: header, "content-type": "application/json", origin: AGENTBOOK },
            body: body === undefined ? undefined : JSON.stringify(body),
            timeout: 30,
        });
        if (res.status === 401 || res.status === 403) {
            throw new Unauthorized("agentbook refused the saved sign-in");
        }
        if (res.error) throw new Error(res.error);
        const data = readJson(res) || {};
        if (!res.ok) {
            throw new StatusError(
                (data && data.error) || "agentbook answered HTTP " + res.status + " for " + path + ".",
                res.status,
            );
        }
        return data;
    }

    /**
     * The Tailscale login this machine's person is, for the relay.
     * @returns {Promise<string>}
     */
    async function tailnetLogin() {
        /** @type {ProcessOutput} */
        let out;
        try {
            out = await Process.RunAsync({
                program: "tailscale",
                args: ["status", "--json"],
                timeout: 8,
            });
        } catch (e) {
            throw new Error("couldn't run tailscale: " + messageOf(e));
        }
        if (out.error) throw new Error("couldn't run tailscale: " + out.error);
        if (!out.ok) throw new Error("tailscale status failed; is Tailscale running?");
        /** @type {{ User?: Record<string, { LoginName?: string }>, Self?: { UserID?: number | string } }} */
        let status = {};
        try {
            status = JSON.parse(out.stdout || "{}");
        } catch {
            throw new Error("tailscale status didn't answer with JSON.");
        }
        const users = status.User || {};
        const id = status.Self && status.Self.UserID;
        const byId = id !== undefined && id !== null && users[String(id)] ? users[String(id)].LoginName : "";
        const login = byId || (Object.values(users)[0] && Object.values(users)[0].LoginName);
        if (!login) throw new Error("couldn't tell who this Tailscale machine is (its status has no login).");
        return login;
    }

    /**
     * The three relay hops through Rune's HTTP client.
     *
     * DEGRADATION 1 (best effort): HttpRequest has no `redirect` setting. If the
     * host does not follow redirects, each 302's Location and Set-Cookie are
     * visible and this works exactly as the Electron half. If it does follow
     * them, the intermediate cookie is gone and the throw below sends sign-in
     * to the curl path. This is detected from the answer, not assumed.
     *
     * @returns {Promise<string>}
     */
    async function signInHttp() {
        const me = await getJson("/api/auth/me", {});
        const relay = me && me.relay && me.relay.url;
        if (!relay) throw new Error("this machine isn't on an agentbook account yet (agentbook login).");

        /** @type {Map<string, string>} */
        const jar = new Map();
        const startUrl =
            AGENTBOOK +
            "/api/auth/relay/start?provider=tailscale&origin=" +
            encodeURIComponent(AGENTBOOK);
        const start = await hop(startUrl, {});
        absorbSetCookie(start.headers["set-cookie"] || "", jar);
        if (!isRedirect(start) || !start.location) {
            // The host followed the redirect for us: the relay URL it went to is
            // not in this answer, so the second and third hops cannot be replayed.
            const direct = jar.get(SESSION_COOKIE);
            if (direct) return cookieHeader(jar);
            throw new Error("the HTTP client follows the relay redirect itself, so its cookie isn't visible here");
        }

        const who = await tailnetLogin();
        const signed = await hop(start.location, { "tailscale-user-login": who });
        if (!isRedirect(signed) || !signed.location) {
            throw new Error("the relay didn't send a sign-in back (is this machine on the tailnet with Serve?)");
        }

        const back = signed.location;
        const done = await hop(back, { cookie: cookieHeader(jar) });
        absorbSetCookie(done.headers["set-cookie"] || "", jar);
        if (!jar.has(SESSION_COOKIE)) {
            const reason = signinReason(back) || signinReason(done.location);
            throw new Error("agentbook refused the sign-in" + (reason ? ": " + reason : " (the page says why in ?signin=…)"));
        }
        return cookieHeader(jar);
    }

    /**
     * One curl GET with no redirect following, reusing the cookie jar.
     * @param {string} url
     * @param {Record<string, string>} headers
     * @param {string} jar
     * @param {boolean} dump
     * @param {boolean} load
     * @returns {Promise<Hop>}
     */
    async function curlHop(url, headers, jar, dump, load) {
        const args = ["-sS", "--max-redirs", "0", "-D", "-", "-c", dump ? "-" : jar];
        // The first hop has no jar yet; asking curl to read a missing one is an
        // error, so -b only starts with the second hop.
        if (load) args.push("-b", jar);
        for (const [name, value] of Object.entries(headers)) args.push("-H", name + ": " + value);
        args.push(url);
        /** @type {ProcessOutput} */
        let out;
        try {
            out = await Process.RunAsync({ program: "curl", args: args, timeout: 20 });
        } catch (e) {
            throw new Error("curl couldn't start: " + messageOf(e));
        }
        if (out.error) throw new Error("curl couldn't start: " + out.error);
        if (!out.ok) {
            const why = out.stderr.trim().slice(0, 160);
            throw new Error("curl exited " + out.code + (why ? ": " + why : ""));
        }
        return parseCurl(out.stdout);
    }

    /**
     * The same three hops through curl: `--max-redirs 0` keeps every 302
     * visible, `-c`/`-b` carry the jar, and `-H` carries the Tailscale login.
     *
     * DEGRADATION 2: used only when DEGRADATION 1's detection says the host
     * follows redirects. A missing curl or a refused spawn is an ordinary
     * failure that moves on to the paste field, never a crash.
     *
     * @returns {Promise<string>}
     */
    async function signInCurl() {
        const me = await getJson("/api/auth/me", {});
        const relay = me && me.relay && me.relay.url;
        if (!relay) throw new Error("this machine isn't on an agentbook account yet (agentbook login).");

        const jar = App.TempDir() + "/agentbook-" + System.RandomId() + ".txt";
        const startUrl =
            AGENTBOOK +
            "/api/auth/relay/start?provider=tailscale&origin=" +
            encodeURIComponent(AGENTBOOK);
        const start = await curlHop(startUrl, {}, jar, false, false);
        if (!isRedirect(start) || !start.location) {
            throw new Error("curl didn't see the relay's redirect");
        }

        const who = await tailnetLogin();
        const signed = await curlHop(start.location, { "tailscale-user-login": who }, jar, false, true);
        if (!isRedirect(signed) || !signed.location) {
            throw new Error("the relay didn't send a sign-in back (is this machine on the tailnet with Serve?)");
        }

        const back = signed.location;
        const done = await curlHop(back, {}, jar, false, true);
        const reason = signinReason(done.location) || signinReason(back);

        // Reading the jar needs no file API: curl prints it (`-c -`) on this
        // last call, and `/api/auth/me` says whether the cookie was accepted.
        const check = await curlHop(AGENTBOOK + "/api/auth/me", {}, jar, true, true);
        if (check.status === 401 || check.status === 403) {
            throw new Error("agentbook refused the sign-in" + (reason ? ": " + reason : ""));
        }
        if (check.status < 200 || check.status >= 300) {
            const why = reason || signinReason(check.location);
            throw new Error("agentbook answered HTTP " + check.status + " while checking the sign-in" + (why ? ": " + why : "."));
        }
        const cookies = parseJar(check.raw);
        if (!cookies.has(SESSION_COOKIE)) {
            throw new Error("agentbook didn't keep a session" + (reason ? ": " + reason : ""));
        }
        return cookieHeader(cookies);
    }

    /**
     * @returns {Promise<{ header: string, mode: string }>}
     */
    async function signIn() {
        const problems = [];
        try {
            return { header: await signInHttp(), mode: "automatic, through the app's HTTP client" };
        } catch (e) {
            problems.push(messageOf(e));
        }
        try {
            return { header: await signInCurl(), mode: "automatic, through curl" };
        } catch (e) {
            problems.push(messageOf(e));
        }
        throw new SignInRequired(
            "Automatic sign-in didn't work here. " +
                problems.join(" ") +
                " Paste the agentbook_session cookie below instead.",
        );
    }

    /**
     * The saved cookie, or a fresh sign-in. The panel never shows this value.
     * @param {boolean} force
     * @returns {Promise<string>}
     */
    async function getCookie(force) {
        if (!force) {
            const saved = cookie.Get();
            if (saved) {
                if (phase !== "signed-in") {
                    phase = "signed-in";
                    if (!mode) mode = "saved cookie";
                    changed.Fire();
                }
                return saved;
            }
        }
        if (signing) return signing;
        phase = "signing-in";
        error = "";
        changed.Fire();
        signing = (async () => {
            try {
                const result = await signIn();
                cookie.Set(result.header);
                mode = result.mode;
                phase = "signed-in";
                notice = "";
                changed.Fire();
                return result.header;
            } catch (e) {
                phase = "needs-cookie";
                notice = messageOf(e);
                changed.Fire();
                throw e;
            } finally {
                signing = null;
            }
        })();
        return signing;
    }

    /**
     * DEGRADATION 4 (cookie cache and re-auth): the saved cookie is reused as
     * is. A 401/403 forgets it and signs in once more before the call is
     * reported as failed, so "expired" is a re-auth path, not a dead end.
     *
     * A call that treats 401 as re-auth once, then reports a real failure.
     * @param {HttpMethod} method
     * @param {string} path
     * @param {any} [body]
     * @returns {Promise<any>}
     */
    async function authed(method, path, body) {
        let header = await getCookie(false);
        try {
            return await call(header, method, path, body);
        } catch (e) {
            if (!(e instanceof Unauthorized)) throw e;
            cookie.Set("");
            header = await getCookie(true);
            return await call(header, method, path, body);
        }
    }

    /**
     * A session's thread under its own id, or the ACP adapter's id. A 404 means
     * "no thread here"; any other failure is a real error, not a missing thread.
     * @param {string} id
     * @returns {Promise<{ id: string, detail: ThreadDetail } | null>}
     */
    async function findThread(id) {
        const acp = acpThreadId(id);
        for (const candidate of [id, acp]) {
            if (!candidate) continue;
            let found = null;
            try {
                found = await authed("GET", "/api/sessions/" + encodeURIComponent(candidate));
            } catch (e) {
                // Only 404 means "this id has no thread"; a refused or unreachable
                // agentbook is a real error the panel should show.
                if (e instanceof StatusError && e.status === 404) continue;
                throw e;
            }
            if (found && typeof found === "object") return { id: candidate, detail: found };
        }
        return null;
    }

    /** @param {string} id @param {ThreadRef} ref */
    function remember(id, ref) {
        const all = { ...threads.Get() };
        all[id] = ref;
        threads.Set(all);
    }

    /**
     * Put a page on the session's thread unless that thread is already on one:
     * a page is the thread's, so moving it off another page would be silent.
     * @param {string} pageId
     * @param {string} id
     */
    async function putOnThread(pageId, id) {
        const found = await findThread(id);
        if (!found || found.detail.page) return;
        await authed("POST", "/api/pages/" + encodeURIComponent(pageId) + "/threads", { post: found.id });
    }

    /**
     * What the session contributes to a thread, page or group. The Electron half
     * reads the conversation's messages; Rune has no message client here, so
     * this keeps the title, id and folder and says so rather than inventing text.
     * @param {Session} session
     */
    function draftFor(session) {
        const title = (session.title || "OpenCode session " + session.id.slice(0, 8)).slice(0, 100);
        // The body only; a talk prefixes the title itself, and a page has one.
        const text = "OpenCode session " + session.id + " in " + session.directory + ".";
        return { title: title, text: text, directory: session.directory };
    }

    /**
     * @param {string} header
     * @returns {Promise<void>}
     */
    async function validateCookie(header) {
        const res = await Http.FetchAsync({
            url: AGENTBOOK + "/api/auth/me",
            headers: { cookie: header },
            timeout: 15,
        });
        if (res.status === 401 || res.status === 403) throw new Error("agentbook refused that cookie");
        if (res.error) throw new Error(res.error);
        if (!res.ok) throw new Error("agentbook answered HTTP " + res.status + " for its sign-in check.");
        const body = readJson(res);
        if (body && typeof body === "object") {
            if (body.signedIn === false) throw new Error("agentbook says that cookie isn't signed in");
            if (Object.prototype.hasOwnProperty.call(body, "user") && !body.user) {
                throw new Error("agentbook says that cookie isn't signed in");
            }
            if (Object.prototype.hasOwnProperty.call(body, "user")) return;
        }
        // Some builds don't name the user on /api/auth/me. A guarded route still
        // separates "refused" (401/403) from "accepted but not found" (404).
        const probe = await Http.FetchAsync({
            url: AGENTBOOK + "/api/sessions/agentbook-plugin-probe",
            headers: { cookie: header },
            timeout: 15,
        });
        if (probe.status === 401 || probe.status === 403) throw new Error("agentbook says that cookie isn't signed in");
        if (probe.error) throw new Error(probe.error);
    }

    /**
     * Read the routed session's thread, its page, and the pages/groups it is on.
     * @param {string} [id]
     */
    async function refresh(id) {
        const routed = Sessions.Routed();
        const sid = id || (routed ? routed.id : "");
        if (!sid || refreshing) return;
        refreshing = true;
        if (sid !== sessionId) {
            sessionId = sid;
            detail = null;
            pageTitle = "";
            links = { pages: [], groups: [] };
            made = null;
            showLinks = false;
        }
        error = "";
        try {
            const found = await findThread(sid);
            if (found) {
                detail = found.detail;
                detail.url = AGENTBOOK + "/#/threads/" + encodeURIComponent(found.id);
                const label = detail.label || (threads.Get()[sid] && threads.Get()[sid].label);
                remember(sid, { url: detail.url, ...(label ? { label: label } : {}) });
            } else {
                const kept = threads.Get()[sid];
                detail = kept ? { url: kept.url, ...(kept.label ? { label: kept.label } : {}) } : null;
            }

            /** @type {Links} */
            const next = { pages: [], groups: [] };
            if (detail && detail.page) {
                let title = detail.page;
                try {
                    const page = await authed("GET", "/api/pages/" + encodeURIComponent(detail.page));
                    title = page.title || title;
                } catch (e) {
                    if (e instanceof Unauthorized || e instanceof SignInRequired) throw e;
                }
                pageTitle = title;
                next.pages.push({ id: detail.page, title: title });
            } else {
                pageTitle = "";
            }
            if (detail && detail.group) {
                let name = detail.group;
                try {
                    const group = await authed("GET", "/api/groups/" + encodeURIComponent(detail.group));
                    name = group.name || name;
                } catch (e) {
                    if (e instanceof Unauthorized || e instanceof SignInRequired) throw e;
                }
                next.groups.push({ id: detail.group, name: name });
            }
            links = next;
        } catch (e) {
            if (e instanceof SignInRequired) {
                phase = "needs-cookie";
                notice = messageOf(e);
            } else if (e instanceof Unauthorized) {
                cookie.Set("");
                phase = "needs-cookie";
                notice = "agentbook refused the saved sign-in. Paste a new cookie below.";
            } else {
                error = messageOf(e);
            }
        } finally {
            refreshing = false;
            changed.Fire();
        }
    }

    /**
     * @param {"promote" | "page" | "group"} action
     */
    async function write(action) {
        if (busy !== null) return;
        const session = Sessions.Routed();
        if (!session) {
            error = "No session is routed in this window.";
            changed.Fire();
            return;
        }
        busy = action;
        error = "";
        made = null;
        changed.Fire();
        try {
            const draft = draftFor(session);
            /** @type {{ what: string, url: string }} */
            let result;
            if (action === "promote") {
                const talk = await authed("POST", "/api/talks", {
                    text: (draft.title + "\n\n" + draft.text).trim().slice(0, 12000),
                });
                const url = AGENTBOOK + "/#/threads/" + encodeURIComponent(talk.id);
                const label = (detail && detail.label) || (threads.Get()[session.id] && threads.Get()[session.id].label);
                remember(session.id, { url: url, ...(label ? { label: label } : {}) });
                result = { what: "Thread", url: url };
            } else if (action === "page") {
                const page = await authed("POST", "/api/pages", {
                    title: draft.title.slice(0, 120) || "An OpenCode session",
                    emoji: "🗒️",
                    about: "From an OpenCode session in " + draft.directory,
                });
                await authed("POST", "/api/pages/" + encodeURIComponent(page.id) + "/write", {
                    summary: "Started from an OpenCode session",
                    widgets: [
                        {
                            id: "session",
                            type: "note",
                            title: "The session",
                            width: "full",
                            data: { text: draft.text.slice(0, 8000) },
                        },
                        {
                            id: "where",
                            type: "list",
                            title: "Where it ran",
                            width: "half",
                            data: { items: [{ text: draft.directory, sub: "folder" }] },
                        },
                    ],
                });
                await putOnThread(page.id, session.id).catch(() => {});
                result = { what: "Page", url: AGENTBOOK + "/#/pages/" + encodeURIComponent(page.id) };
            } else {
                const group = await authed("POST", "/api/groups", {
                    name: (draft.title || "An OpenCode session").slice(0, 60),
                    brief: ("Started from an OpenCode session in " + draft.directory + ".\n\n" + draft.text).slice(0, 8000),
                });
                result = { what: "Group", url: AGENTBOOK + "/#/groups/" + encodeURIComponent(group.id) };
            }
            made = result;
            Toast.Success(result.what + " made", "Opened on agentbook.");
            await refresh(session.id);
            System.OpenExternal(result.url);
        } catch (e) {
            if (e instanceof SignInRequired) {
                phase = "needs-cookie";
                notice = messageOf(e);
            } else if (e instanceof Unauthorized) {
                cookie.Set("");
                phase = "needs-cookie";
                notice = "agentbook refused the saved sign-in. Paste a new cookie below.";
            } else {
                error = messageOf(e);
            }
        } finally {
            busy = null;
            changed.Fire();
        }
    }

    /**
     * DEGRADATION 3 (last resort): the panel validates a pasted cookie against
     * /api/auth/me before saving it. A 401 from any later call forgets it and
     * signs in again, so a stale cookie is a re-auth path, not a dead end.
     */
    async function usePasted() {
        const header = normalizeCookie(paste.Text());
        if (header === "") {
            error = "Paste the agentbook_session cookie first.";
            changed.Fire();
            return;
        }
        error = "";
        notice = "";
        phase = "signing-in";
        changed.Fire();
        try {
            await validateCookie(header);
            cookie.Set(header);
            mode = "pasted cookie";
            phase = "signed-in";
            paste.SetText("");
            const routed = Sessions.Routed();
            const sid = sessionId || (routed ? routed.id : "");
            if (sid) await refresh(sid);
        } catch (e) {
            phase = "needs-cookie";
            notice = "That cookie didn't work: " + messageOf(e);
        } finally {
            changed.Fire();
        }
    }

    async function retry() {
        notice = "";
        error = "";
        phase = "idle";
        changed.Fire();
        const routed = Sessions.Routed();
        const sid = sessionId || (routed ? routed.id : "");
        if (sid) await refresh(sid);
    }

    /** @param {string} id */
    function ensure(id) {
        if (loadedFor === id) return;
        loadedFor = id;
        // Deferred, not run here: the render stays synchronous, and the first
        // changed.Fire() inside refresh lands after this frame rather than in it.
        task.defer(refresh, id);
    }

    ctx.AddCommand({
        id: "panel",
        title: "Agentbook: open panel",
        description: "This session's agentbook thread and the ways to put it there",
        keywords: "agentbook thread page group",
        group: "Agentbook",
        section: "general",
        run: () => {
            Layout.TogglePanel("thread");
        },
    });

    ctx.AddPanel({
        id: "thread",
        title: "Agentbook",
        description: "This session's thread, its latest page, and what to do with it",
        icon: "globe",
        order: 130,
        width: 330,
        mobile: { title: "Agentbook", order: 130, kind: "menu", icon: "globe" },
        onFocus: () => {
            task.defer(refresh);
        },
        render: (view, props) => {
            ensure(props.sessionId);
            const kept = sessionId ? threads.Get()[sessionId] : undefined;
            const name = (detail && detail.label) || (kept && kept.label) || "";
            const title = (detail && detail.title) || "";
            const threadUrl = (detail && detail.url) || (kept && kept.url) || "";
            const page = (detail && detail.page) || "";
            const linked = links.pages.length + links.groups.length;
            const signedIn = phase === "signed-in";
            const version = [
                changed.Version(),
                phase,
                mode,
                notice,
                error,
                busy || "",
                sessionId,
                detail && detail.url,
                detail && detail.label,
                detail && detail.title,
                detail && detail.page,
                pageTitle,
                made && made.url,
                links.pages.length,
                links.groups.length,
                showLinks,
                cookie.Version(),
                threads.Version(),
                paste.Version(),
            ].join(":");

            return view.Memo("agentbook", version, () => {
                /** @type {UiNode[]} */
                const children = [];

                children.push(
                    ui.text("AGENTBOOK", { size: 10.5, tracking: 1, color: "text-weaker" }),
                    ui.row({ gap: 6, align: "center", wrap: true }, [
                        ui.text("This session's thread", HEADING),
                        name ? ui.pill({ text: name }) : ui.text("not named yet", BIRD),
                    ]),
                );
                if (title) children.push(ui.text(title, HINT));

                // Account, and the fallback when automatic sign-in cannot finish here.
                if (signedIn) {
                    children.push(
                        ui.row({ gap: 6, align: "center", wrap: true }, [
                            ui.text("Signed in", { size: 11.5, color: "status-success" }),
                            ui.text(mode, MUTED),
                            ui.button({
                                text: "Refresh",
                                size: "small",
                                variant: "ghost",
                                onPress: view.Handler(() => {
                                    void retry();
                                }),
                            }),
                        ]),
                    );
                } else if (phase === "signing-in" || phase === "idle") {
                    children.push(
                        ui.row({ gap: 8, align: "center" }, [
                            ui.loader({ size: 14 }),
                            ui.text(phase === "idle" ? "Checking agentbook's sign-in…" : "Signing in through the relay…", HINT),
                        ]),
                    );
                } else {
                    // This is the visible edge of the redirect limitation: sign-in could not be finished
                    // automatically, so the panel asks for the cookie instead of hiding the actions.
                    children.push(
                        ui.col(
                            { gap: 6, pad: 10, radius: 8, border: "border-weak", borderWidth: 1 },
                            [
                                ui.text("Sign-in needed here", { size: 12.5, weight: "semibold" }),
                                ui.text(
                                    "Rune's HTTP client can't stop at the relay's redirects, and curl couldn't finish for this machine.",
                                    MUTED,
                                ),
                                notice ? ui.text(notice, { size: 11.5, color: "text-weaker" }) : null,
                                ui.text(
                                    "Copy agentbook_session in your browser: DevTools › Application › Cookies › http://127.0.0.1:4310, then paste it here.",
                                    MUTED,
                                ),
                                ui.field({
                                    editor: paste,
                                    placeholder: "agentbook_session=…",
                                    secure: true,
                                    mono: true,
                                }),
                                ui.row({ gap: 6, justify: "end" }, [
                                    ui.button({
                                        text: "Try again",
                                        size: "small",
                                        variant: "ghost",
                                        onPress: view.Handler(() => {
                                            void retry();
                                        }),
                                    }),
                                    ui.button({
                                        text: "Use cookie",
                                        size: "small",
                                        variant: "contrast",
                                        onPress: view.Handler(() => {
                                            void usePasted();
                                        }),
                                    }),
                                ]),
                            ],
                        ),
                    );
                }

                children.push(ui.divider({}));

                children.push(
                    ui.text("Session " + (sessionId || props.sessionId), {
                        size: 11,
                        color: "text-weak",
                        mono: true,
                        selectable: true,
                        truncate: true,
                    }),
                    ui.text(props.directory, { size: 11, color: "text-weaker", mono: true, selectable: true, truncate: true }),
                );

                if (signedIn) {
                    if (page) {
                        children.push(
                            ui.row({ gap: 6, align: "center", wrap: true }, [
                                ui.text("Latest page", MUTED),
                                ui.button({
                                    text: pageTitle || page,
                                    size: "small",
                                    variant: "ghost",
                                    onPress: view.Handler(() => {
                                        System.OpenExternal(AGENTBOOK + "/#/pages/" + encodeURIComponent(page));
                                    }),
                                }),
                            ]),
                        );
                    } else {
                        children.push(ui.text("No page on this thread yet.", MUTED));
                    }
                } else {
                    children.push(ui.text("The thread's name and latest page need a signed-in agentbook.", MUTED));
                }

                if (threadUrl) {
                    children.push(
                        ui.row({ gap: 6, wrap: true }, [
                            ui.button({
                                text: "Open thread",
                                size: "small",
                                variant: "neutral",
                                onPress: view.Handler(() => {
                                    System.OpenExternal(threadUrl);
                                }),
                            }),
                            ui.button({
                                text: "Copy link",
                                size: "small",
                                variant: "ghost",
                                onPress: view.Handler(() => {
                                    System.CopyText(threadUrl);
                                    Toast.Success("Link copied");
                                }),
                            }),
                        ]),
                    );
                }

                /**
                 * @param {"promote" | "page" | "group"} kind
                 * @param {string} label
                 * @param {string} note
                 * @returns {UiNode}
                 */
                const action = (kind, label, note) => {
                    return ui.col({ gap: 2 }, [
                        ui.button({
                            text: busy === kind ? "Writing…" : label,
                            variant: "neutral",
                            w: "full",
                            disabled: !signedIn || busy !== null,
                            onPress: view.Handler(() => {
                                void write(kind);
                            }),
                        }),
                        ui.text(note, MUTED),
                    ]);
                };

                children.push(
                    action("promote", "Promote to agentbook thread", "A thread of yours, with this session's title and folder"),
                    action("page", "Convert to agentbook page", "A page with this session in it, on the session's thread when it has one"),
                    action("group", "Start agentbook group", "A group briefed with this session, in a folder on one of your machines"),
                );
                if (!signedIn) {
                    children.push(ui.text("These stay visible, and need a sign-in first.", MUTED));
                }

                if (error) children.push(ui.text(error, { size: 12, color: "status-danger" }));

                if (made) {
                    const madeUrl = made.url;
                    children.push(
                        ui.row({ gap: 4, align: "center", wrap: true }, [
                            ui.text(made.what + " made ·", { size: 12, color: "status-success" }),
                            ui.button({
                                text: "open it on agentbook",
                                size: "small",
                                variant: "ghost",
                                onPress: view.Handler(() => {
                                    System.OpenExternal(madeUrl);
                                }),
                            }),
                        ]),
                    );
                }

                if (linked > 0) {
                    children.push(
                        ui.button({
                            text: "Linked (" + linked + ") " + (showLinks ? "▾" : "▸"),
                            size: "small",
                            variant: "ghost",
                            onPress: view.Handler(() => {
                                showLinks = !showLinks;
                                changed.Fire();
                            }),
                        }),
                    );
                    if (showLinks) {
                        /** @type {UiNode[]} */
                        const rows = [];
                        for (const item of links.pages) {
                            rows.push(
                                ui.row({ gap: 4, align: "center" }, [
                                    ui.button({
                                        text: item.title,
                                        size: "small",
                                        variant: "ghost",
                                        onPress: view.Handler(() => {
                                            System.OpenExternal(AGENTBOOK + "/#/pages/" + encodeURIComponent(item.id));
                                        }),
                                    }),
                                    ui.text("· page", MUTED),
                                ]),
                            );
                        }
                        for (const item of links.groups) {
                            rows.push(
                                ui.row({ gap: 4, align: "center" }, [
                                    ui.button({
                                        text: item.name,
                                        size: "small",
                                        variant: "ghost",
                                        onPress: view.Handler(() => {
                                            System.OpenExternal(AGENTBOOK + "/#/groups/" + encodeURIComponent(item.id));
                                        }),
                                    }),
                                    ui.text("· group", MUTED),
                                ]),
                            );
                        }
                        children.push(ui.col({ gap: 2 }, rows));
                    }
                }

                children.push(ui.divider({}));
                children.push(
                    ui.button({
                        text: "Open agentbook",
                        variant: "neutral",
                        onPress: view.Handler(() => {
                            System.OpenExternal(AGENTBOOK);
                        }),
                    }),
                    ui.rich(
                        [
                            { text: "The " },
                            { text: "ab_*", mono: true },
                            {
                                text: " tools come from agentbook's ACP adapter, on every thread it starts. A session agentbook didn't start needs the ACP adapter, not a local bridge.",
                            },
                        ],
                        MUTED,
                    ),
                );

                return ui.col({ w: "full", h: "full", gap: 10, pad: 12, scrollY: true }, children);
            });
        },
    });
});
