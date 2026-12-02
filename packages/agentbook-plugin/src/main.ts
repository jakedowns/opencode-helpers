/**
 * agentbook's half of the panel, in the desktop app's main process: sign in to
 * the local agentbook once, then turn an OpenCode session into a thread, a
 * page, or a group.
 *
 * The page at 127.0.0.1:4310 takes a session, and the window can't hold one
 * (cross-origin), so this signs in the way the page does: through the sign-in
 * relay, using this machine's Tailscale identity. Every call after that sends
 * the page's own session cookie.
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Plugin } from "@opencode/plugin/gui";
import { Agentbook } from "./contract";

const run = promisify(execFile);

// sunset: `__dirname` isn't available here. The desktop app runs this bundle as
// `Function("require", "module", "exports", source)(…)`, so CJS globals beyond those three don't exist — the old
// `help()` read `path.resolve(__dirname, "..", "README.md")` and threw "`__dirname` is not defined" on click. The
// bridge it documented is parked in `sunset/opencode-mcp-proxy/`.

const AGENTBOOK = "http://127.0.0.1:4310";

// Which thread each OpenCode session has in agentbook: the ones this panel
// promoted, by session id, with the birdname agentbook gave the thread when it
// has one. A session agentbook started is found on the page instead, under the
// id its ACP adapter gave the thread (`acpThreadId`). Kept beside the rest of
// OpenCode's config.
const THREADS = path.join(os.homedir(), ".config", "opencode", "agentbook-panel-threads.json");

// What is kept of a session's thread: where it is, and the name agentbook gave it (it names every thread it follows
// after a bird; a talk the panel started has none).
interface ThreadRef {
  url: string;
  label?: string;
}

// Entries kept before names were are the URL alone; read them as such, and write them back as refs.
function threads(): Record<string, ThreadRef> {
  let kept: Record<string, ThreadRef | string>;
  try {
    kept = JSON.parse(fs.readFileSync(THREADS, "utf8")) as Record<string, ThreadRef | string>;
  } catch {
    return {};
  }
  const out: Record<string, ThreadRef> = {};
  for (const [id, v] of Object.entries(kept || {})) {
    if (typeof v === "string") out[id] = { url: v };
    else if (v && typeof v.url === "string") out[id] = v.label ? { url: v.url, label: v.label } : { url: v.url };
  }
  return out;
}

function rememberThread(sessionId: string, ref: ThreadRef): void {
  const all = threads();
  all[sessionId] = ref;
  try {
    fs.mkdirSync(path.dirname(THREADS), { recursive: true });
    fs.writeFileSync(THREADS, JSON.stringify(all, null, 2) + "\n", { mode: 0o600 });
  } catch {
    // A map that can't be written still works for this run, through the page.
  }
}

// agentbook's id for a thread its ACP adapter started for an OpenCode session: `<runtime>-<session>`, where the runtime
// is `acp-opencode` (`nextId` in agentbook's acp store). A session it drives therefore isn't on the page under its own
// id, so both are asked. Mirrors `threadIdFor` in agentbook's `plugin/cli/runtimes/acp/driver.ts` — an id with
// characters outside `\w-` is hashed, and the two must agree or the panel looks for a thread that isn't there.
const ACP_OPENCODE = "acp-opencode";
function acpThreadId(sessionId: string): string {
  const clean = sessionId.replace(/[^\w-]+/g, "_").replace(/^_+|_+$/g, "");
  if (clean && `${ACP_OPENCODE}-${clean}`.length <= 80 && clean === sessionId) return `${ACP_OPENCODE}-${clean}`;
  const hash = createHash("sha256").update(sessionId).digest("hex").slice(0, 16);
  return `${ACP_OPENCODE}-${clean.slice(0, 24) || "s"}-${hash}`;
}

// A thread's name on the page, by the id it is under: its birdname and title, or null when the page doesn't
// know that id (a talk, one it doesn't follow) or can't be reached. `page` is the page it is on, when there is one.
async function threadDetail(cookie: string, id: string): Promise<{ label?: string; title?: string; page?: string | null } | null> {
  try {
    const res = await fetch(`${AGENTBOOK}/api/sessions/${encodeURIComponent(id)}`, { headers: { cookie } });
    if (!res.ok) return null;
    const detail = (await res.json().catch(() => ({}))) as { label?: string | null; title?: string | null; page?: string | null };
    return { ...(detail.label ? { label: detail.label } : {}), ...(detail.title ? { title: detail.title } : {}), ...(detail.page ? { page: detail.page } : {}) };
  } catch {
    return null;
  }
}

async function pageThread(cookie: () => Promise<string>, sessionId: string) {
  try {
    return await threadDetail(await cookie(), sessionId);
  } catch {
    return null;
  }
}

// The id the page knows a session's thread by: the session's own (a thread agentbook registered for it), or the ACP
// adapter's for one it started. Null when the page has no thread for it — a session nothing follows yet.
async function threadIdOf(cookie: string, sessionId: string): Promise<string | null> {
  for (const id of [sessionId, acpThreadId(sessionId)]) {
    if (await threadDetail(cookie, id)) return id;
  }
  return null;
}

// Put a page on a session's thread, unless that thread is on a page already: a page is the thread's, so taking it off
// one the person put it on would be a silent move.
async function putOnThread(cookie: string, pageId: string, sessionId: string): Promise<void> {
  const id = await threadIdOf(cookie, sessionId);
  if (!id) return;
  const detail = await threadDetail(cookie, id);
  if (detail?.page) return;
  await call(cookie, "POST", `/api/pages/${encodeURIComponent(pageId)}/threads`, { post: id });
}

interface Page {
  url: string;
  id: string;
}

function cookiesOf(res: Response, jar: Map<string, string>): void {
  for (const line of res.headers.getSetCookie()) {
    const pair = line.split(";", 1)[0];
    const at = pair.indexOf("=");
    if (at > 0) jar.set(pair.slice(0, at), pair.slice(at + 1));
  }
}

const cookieHeader = (jar: Map<string, string>): string => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");

/** The Tailscale login this machine's person is, for the relay to trust from loopback. */
async function tailnetLogin(): Promise<string> {
  const { stdout } = await run("tailscale", ["status", "--json"], { timeout: 8000 });
  const status = JSON.parse(stdout) as { Self?: { UserID?: number | string }; User?: Record<string, { LoginName?: string }> };
  const id = status.Self?.UserID;
  const users = status.User || {};
  const byId = id != null ? users[String(id)]?.LoginName : undefined;
  const login = byId || Object.values(users)[0]?.LoginName;
  if (!login) throw new Error("agentbook: couldn't tell who this Tailscale machine is (tailscale status has no login).");
  return login;
}

/**
 * A session cookie for the page. The page sends the browser to the relay, the
 * relay reads this machine's Tailscale login and sends it back with a token,
 * and the page trades that for its own cookie, exactly as a browser would.
 */
async function signIn(): Promise<string> {
  const me = (await (await fetch(`${AGENTBOOK}/api/auth/me`)).json()) as { relay?: { url?: string } | null };
  const relay = me.relay?.url;
  if (!relay) throw new Error("agentbook: this machine isn't on an account yet (agentbook login).");

  const jar = new Map<string, string>();
  const start = await fetch(`${AGENTBOOK}/api/auth/relay/start?${new URLSearchParams({ provider: "tailscale", origin: AGENTBOOK })}`, { redirect: "manual" });
  cookiesOf(start, jar);
  const login = start.headers.get("location");
  if (!login) throw new Error("agentbook's sign-in didn't answer with the relay's address.");

  const who = await tailnetLogin();
  const signed = await fetch(login, { redirect: "manual", headers: { "tailscale-user-login": who } });
  const back = signed.headers.get("location");
  if (!back) throw new Error("agentbook's relay didn't send a sign-in back (is this machine on the tailnet with Serve?).");

  const done = await fetch(back, { redirect: "manual", headers: { cookie: cookieHeader(jar) } });
  cookiesOf(done, jar);
  if (!jar.has("agentbook_session")) throw new Error("agentbook refused the sign-in (its page says why in ?signin=…).");
  return cookieHeader(jar);
}

async function call<T>(cookie: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${AGENTBOOK}${path}`, {
    method,
    headers: { cookie, "content-type": "application/json", origin: AGENTBOOK },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data?.error || `agentbook answered HTTP ${res.status} for ${path}.`);
  return data;
}

/** A thread of the person's own, on the feed, with the session written into it. */
async function promote(cookie: string, input: { title: string; text: string }): Promise<Page> {
  const text = `${input.title}\n\n${input.text}`.trim().slice(0, 12000);
  const r = await call<{ id: string; link?: string }>(cookie, "POST", "/api/talks", { text });
  return { id: r.id, url: `${AGENTBOOK}/#/threads/${encodeURIComponent(r.id)}` };
}

/** A page, with the session as its note. */
async function toPage(cookie: string, input: { title: string; text: string; directory: string; notes: string }): Promise<Page> {
  const p = await call<{ id: string }>(cookie, "POST", "/api/pages", {
    title: input.title.slice(0, 120) || "An OpenCode session",
    emoji: "🗒️",
    about: `From an OpenCode session in ${input.directory}`,
  });
  await call(cookie, "POST", `/api/pages/${encodeURIComponent(p.id)}/write`, {
    summary: "Started from an OpenCode session",
    widgets: [
      {
        id: "session",
        type: "note",
        title: "The session",
        width: "full",
        data: { text: `${input.notes ? `**Notes:** ${input.notes}\n\n` : ""}${input.text}`.slice(0, 8000) },
      },
      {
        id: "where",
        type: "list",
        title: "Where it ran",
        width: "half",
        data: { items: [{ text: input.directory, sub: "folder" }] },
      },
    ],
  });
  return { id: p.id, url: `${AGENTBOOK}/#/pages/${encodeURIComponent(p.id)}` };
}

/** A group whose brief is the session, kept in a folder on a machine of theirs. */
async function toGroup(cookie: string, input: { title: string; text: string; directory: string }): Promise<Page> {
  const g = await call<{ id: string }>(cookie, "POST", "/api/groups", {
    name: (input.title || "An OpenCode session").slice(0, 60),
    brief: `Started from an OpenCode session in ${input.directory}.\n\n${input.text}`.slice(0, 8000),
  });
  return { id: g.id, url: `${AGENTBOOK}/#/groups/${encodeURIComponent(g.id)}` };
}

export const main: Plugin.MainSetup = (ctx) => {
  let cookie: Promise<string> | null = null;
  const signedIn = () => (cookie ??= signIn());

  ctx.provide(Agentbook, {
    async run(input) {
      // The desktop app's log: the panel's own steps and failures, since the window shows an error once and the page
      // never says what the plugin tried. `data` is serialized as it is.
      const log = (level: "info" | "error", message: string, data?: Record<string, unknown>) => ctx.log.write(level, message, data);
      log("info", "agentbook panel: run", { action: input.action, session: input.sessionId, directory: input.directory });
      try {
        const c = await signedIn();
        if (input.action === "promote") {
          const made = await promote(c, input);
          // The talk it made has no name of its own; the session's thread may have one, if agentbook follows it too.
          const page = await pageThread(signedIn, input.sessionId);
          rememberThread(input.sessionId, { url: made.url, ...(page?.label ? { label: page.label } : {}) });
          log("info", "agentbook panel: promoted", { session: input.sessionId, id: made.id, url: made.url, label: page?.label });
          return made;
        }
        if (input.action === "page") {
          const made = await toPage(c, input);
          // The page is its own record on agentbook; put the session's thread on it, so the page and the panel agree
          // on which thread it belongs to. A thread already on a page keeps that one.
          await putOnThread(c, made.id, input.sessionId).catch((e) => log("error", "agentbook panel: couldn't put the thread on the page", { page: made.id, session: input.sessionId, error: (e as Error).message }));
          log("info", "agentbook panel: page made", { session: input.sessionId, id: made.id, url: made.url });
          return made;
        }
        if (input.action === "group") {
          const made = await toGroup(c, input);
          log("info", "agentbook panel: group made", { session: input.sessionId, id: made.id, url: made.url });
          return made;
        }
        throw new Error(`agentbook: unknown action "${input.action}".`);
      } catch (e) {
        log("error", "agentbook panel: run failed", { action: input.action, session: input.sessionId, error: (e as Error).message });
        throw e;
      }
    },
    async links(input) {
      const c = await signedIn();
      const detail = await call<{ page?: string | null; group?: string | null }>(c, "GET", `/api/sessions/${encodeURIComponent(input.sessionId)}`);
      const pages = [];
      if (detail.page) {
        const p = await call<{ title?: string }>(c, "GET", `/api/pages/${encodeURIComponent(detail.page)}`).catch(() => null);
        pages.push({ id: detail.page, title: p?.title || detail.page });
      }
      const groups = [];
      if (detail.group) {
        const g = await call<{ name?: string }>(c, "GET", `/api/groups/${encodeURIComponent(detail.group)}`).catch(() => null);
        groups.push({ id: detail.group, name: g?.name || detail.group });
      }
      return { pages, groups };
    },
    async thread(input) {
      const known = threads()[input.sessionId];
      // The page can name a thread this panel made too: the session may be one agentbook also follows.
      const page = await pageThread(signedIn, input.sessionId);
      // A thread agentbook's ACP adapter started is on the page under the ACP id, not the session's: ask that too.
      const viaAcp = page ? null : await pageThread(signedIn, acpThreadId(input.sessionId));
      const found = page || viaAcp;
      ctx.log.write("debug", "agentbook panel: thread lookup", {
        session: input.sessionId,
        own: !!page,
        acp: !!viaAcp,
        known: !!known,
        ...(found?.label ? { label: found.label } : {}),
      });
      if (known) {
        const label = found?.label || known.label;
        // Keep the name, so the pill still has one when the page is off or this machine isn't signed in.
        if (label && label !== known.label) rememberThread(input.sessionId, { url: known.url, label });
        return { url: known.url, ...(label ? { label } : {}), ...(found?.title ? { title: found.title } : {}) };
      }
      // Under its own id, or the ACP adapter's when that is the one that answered.
      const id = page ? input.sessionId : acpThreadId(input.sessionId);
      if (found) return { url: `${AGENTBOOK}/#/threads/${encodeURIComponent(id)}`, ...found };
      return { url: "" };
    },
    // sunset: reads the parked proxy's install note. `__dirname` doesn't exist in this bundle (see the note above), so
    // it threw; the line that called it is out of `gui.tsx` too. Revive all three together, with a path this bundle
    // can actually find.
    // help() {
    //   const file = path.resolve(__dirname, "..", "README.md");
    //   return { url: fs.existsSync(file) ? `file://${file}` : "https://github.com/jakedowns/opencode-helpers" };
    // },
  });
};
