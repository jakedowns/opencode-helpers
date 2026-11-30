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
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Plugin } from "@opencode/plugin/gui";
import { Agentbook } from "./contract";

const run = promisify(execFile);

// The bundle is CommonJS in the desktop app's main process, where this is its dist/ folder.
declare const __dirname: string;

const AGENTBOOK = "http://127.0.0.1:4310";

// Which thread each OpenCode session has in agentbook: the ones this panel
// promoted, by session id. A session agentbook started is found on the page
// instead, by its own id. Kept beside the rest of OpenCode's config.
const THREADS = path.join(os.homedir(), ".config", "opencode", "agentbook-panel-threads.json");

function threads(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(THREADS, "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
}

function rememberThread(sessionId: string, url: string): void {
  const all = threads();
  all[sessionId] = url;
  try {
    fs.mkdirSync(path.dirname(THREADS), { recursive: true });
    fs.writeFileSync(THREADS, JSON.stringify(all, null, 2) + "\n", { mode: 0o600 });
  } catch {
    // A map that can't be written still works for this run, through the page.
  }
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
      const c = await signedIn();
      if (input.action === "promote") {
        const made = await promote(c, input);
        rememberThread(input.sessionId, made.url);
        return made;
      }
      if (input.action === "page") return toPage(c, input);
      if (input.action === "group") return toGroup(c, input);
      throw new Error(`agentbook: unknown action "${input.action}".`);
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
      if (known) return { url: known };
      // A thread agentbook started is on the page under the session's own id.
      try {
        const c = await signedIn();
        const res = await fetch(`${AGENTBOOK}/api/sessions/${encodeURIComponent(input.sessionId)}`, { headers: { cookie: c } });
        if (res.ok) {
          const detail = (await res.json().catch(() => ({}))) as { label?: string | null; title?: string | null };
          return {
            url: `${AGENTBOOK}/#/threads/${encodeURIComponent(input.sessionId)}`,
            ...(detail.label ? { label: detail.label } : {}),
            ...(detail.title ? { title: detail.title } : {}),
          };
        }
      } catch {
        // Not signed in, or the page is off: no thread to open.
      }
      return { url: "" };
    },
    help() {
      const file = path.resolve(__dirname, "..", "README.md");
      return { url: fs.existsSync(file) ? `file://${file}` : "https://github.com/jakedowns/opencode-helpers" };
    },
  });
};
