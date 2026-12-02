/**
 * Agentbook's desktop panel: a stub that will show this session's thread beside
 * the conversation. Today it can write the session into agentbook — as a thread
 * of yours, as a page (directly, or through the agent), or as a group — and
 * opens what it made in the default browser.
 *
 * Loaded from disk, not npm: see "plugins" in ~/.config/opencode/opencode.jsonc.
 */

import { createResource, createSignal } from "solid-js";
import { MenuItem, Panel, Plugin, Registry, type IconName, type MountedSession, type PanelTab, type Ui } from "@opencode/plugin/gui";
import { Agentbook, type AgentbookAction } from "./contract";
import { main } from "./main";

const TAB = "thread";

/**
 * The Launcher panel's handoff: it reads these tiles and, while its owner row
 * says it owns the New tab view, this package withdraws its own row below. The
 * ids are fixed so neither package imports the other; without the Launcher the
 * row registers as usual.
 */
type LauncherTile = {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly icon: IconName;
  readonly order: number;
  readonly opened: boolean;
  run(): void;
};
const LauncherTiles = Registry.define<LauncherTile>("@jakedowns/opencode-launcher-panel.tiles");
const LauncherOwner = Registry.define<{ readonly ownsNewTab: boolean }>(
  "@jakedowns/opencode-launcher-panel.owner",
);
const AGENTBOOK = "http://127.0.0.1:4310";

// The hand-written way in, for the status line: the package README's section on adding the MCP server to a session
// agentbook didn't start. On GitHub so it works from wherever the panel is open.
// sunset: the manual install note, for the panel's "install it" line. See `sunset/opencode-mcp-proxy/`.
// const MANUAL = "https://github.com/jakedowns/opencode-helpers/blob/master/packages/agentbook-plugin/README.md#every-other-session-add-the-server-yourself";

const muted = { color: "rgba(127,127,127,1)", opacity: "0.9" } as const;

/** A thread's birdname on agentbook, as a small tag beside the heading. */
const bird = {
  padding: "1px 8px",
  border: "1px solid rgba(127,127,127,0.35)",
  "border-radius": "999px",
  "font-size": "11.5px",
  "letter-spacing": "0.02em",
  "white-space": "nowrap",
} as const;

type GlyphName = "thread" | "page" | "group";

const Actions: { action: AgentbookAction; label: string; note: string; glyph: GlyphName }[] = [
  { action: "promote", label: "Promote to agentbook thread", note: "A thread of yours, with this session written into it", glyph: "thread" },
  { action: "page", label: "Convert to agentbook page", note: "A page with this session in it; add notes first if you like", glyph: "page" },
  { action: "group", label: "Start agentbook group", note: "A group briefed with this session, in a folder on one of your machines", glyph: "group" },
];

const button = {
  "justify-self": "stretch",
  padding: "7px 12px",
  border: "1px solid rgba(127,127,127,0.35)",
  "border-radius": "8px",
  background: "transparent",
  color: "inherit",
  font: "inherit",
  cursor: "pointer",
  "text-align": "left",
} as const;

const link = {
  background: "none",
  border: 0,
  padding: 0,
  margin: 0,
  font: "inherit",
  color: "inherit",
  "text-decoration": "underline",
  cursor: "pointer",
} as const;

const field = {
  width: "100%",
  "box-sizing": "border-box",
  padding: "8px 10px",
  border: "1px solid rgba(127,127,127,0.35)",
  "border-radius": "8px",
  background: "transparent",
  color: "inherit",
  font: "inherit",
  resize: "vertical",
} as const;

/** A small line drawing for each action: a speech bubble, a page, two heads. */
function Glyph(props: { name: GlyphName }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      style={{ flex: "none", "margin-top": "1px", opacity: "0.85" }}
      aria-hidden="true"
    >
      {props.name === "thread" ? (
        <>
          <path d="M2.75 3.25h10.5v7.5H7.5L4 13.5v-2.75H2.75z" />
          <path d="M5.25 6h5.5M5.25 8.5h3.5" />
        </>
      ) : props.name === "page" ? (
        <>
          <path d="M4 2.25h5.5L12 4.75v9H4z" />
          <path d="M9.5 2.25v2.5H12" />
          <path d="M5.75 7h4.5M5.75 9.25h4.5M5.75 11.5h3" />
        </>
      ) : (
        <>
          <circle cx="6" cy="5.75" r="2" />
          <path d="M2.5 13c0-1.9 1.6-3.1 3.5-3.1s3.5 1.2 3.5 3.1" />
          <circle cx="11.5" cy="6.5" r="1.6" />
          <path d="M10.4 12.9c0-1.4 1-2.3 2.1-2.3.9 0 1.6.5 2 1.2" />
        </>
      )}
    </svg>
  );
}

// sunset: what the MCP list said of agentbook, for the panel's status line.
// function mcpLabel(status: string | undefined): string {
//   switch (status) {
//     case "connected":
//       return "connected here";
//     case "pending":
//       return "starting…";
//     case "needs_auth":
//       return "needs sign-in";
//     case "disabled":
//       return "turned off";
//     case "failed":
//       return "failed to start";
//     case "unknown":
//       return "couldn't tell";
//     default:
//       return "not set up for this workspace";
//   }
// }

/** The optional-notes step, in the app's dialog: create the page, or ask the agent to. */
function PageForm(props: {
  /** The app's own components: its dialog frame draws the surface these forms used to leave transparent. */
  ui: Ui;
  canAgent: boolean;
  onCreate: (notes: string) => Promise<void>;
  onAgent: (notes: string) => Promise<void>;
  onClose: () => void;
}) {
  const [notes, setNotes] = createSignal("");
  const [busy, setBusy] = createSignal<"direct" | "agent" | null>(null);
  const [err, setErr] = createSignal<string | null>(null);

  const run = async (mode: "direct" | "agent") => {
    if (busy()) return;
    setBusy(mode);
    setErr(null);
    try {
      await (mode === "direct" ? props.onCreate(notes()) : props.onAgent(notes()));
      props.onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <props.ui.Dialog
      title="Convert to agentbook page"
      description="Optional notes or context to include, before the page is made."
      footer={
        <div style={{ display: "flex", gap: "8px", "justify-content": "flex-end", "align-items": "center" }}>
          <props.ui.Button variant="neutral" onClick={props.onClose} disabled={busy() !== null}>
            Cancel
          </props.ui.Button>
          <span title={props.canAgent ? "Ask the agent in this session to write the page with ab_page_write" : "Only a thread agentbook started can write a page; this session isn't one"}>
            <props.ui.Button variant="neutral" onClick={() => void run("agent")} disabled={busy() !== null || !props.canAgent}>
              {busy() === "agent" ? "Asking…" : "Ask the agent to write it"}
            </props.ui.Button>
          </span>
          <props.ui.Button variant="contrast" onClick={() => void run("direct")} disabled={busy() !== null}>
            {busy() === "direct" ? "Creating…" : "Create page"}
          </props.ui.Button>
        </div>
      }
    >
      <div style={{ display: "grid", gap: "10px", "font-size": "13px", "line-height": "1.5" }}>
        <textarea
          value={notes()}
          onInput={(e) => setNotes(e.currentTarget.value)}
          rows={4}
          placeholder="What this page is for, what to keep, anything the session doesn't say…"
          style={field}
        />
        {err() ? <p style={{ margin: "0", color: "rgba(220,80,60,1)", "font-size": "12.5px", "white-space": "pre-wrap" }}>{err()}</p> : null}
      </div>
    </props.ui.Dialog>
  );
}

/** The thread step, in the app's dialog: its title and description, editable before it's pushed. */
function ThreadForm(props: {
  ui: Ui;
  title: string;
  description: string;
  onCreate: (title: string, description: string) => Promise<void>;
  onClose: () => void;
}) {
  const [title, setTitle] = createSignal(props.title);
  const [description, setDescription] = createSignal(props.description);
  const [busy, setBusy] = createSignal(false);
  const [err, setErr] = createSignal<string | null>(null);

  const run = async () => {
    if (busy()) return;
    setBusy(true);
    setErr(null);
    try {
      await props.onCreate(title().trim(), description().trim());
      props.onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <props.ui.Dialog
      title="Convert to agentbook thread"
      description="Its title and description, as they'll show on agentbook. Edit either before it's pushed."
      size="large"
      footer={
        <div style={{ display: "flex", gap: "8px", "justify-content": "flex-end", "align-items": "center" }}>
          <props.ui.Button variant="neutral" onClick={props.onClose} disabled={busy()}>
            Cancel
          </props.ui.Button>
          <span title={title().trim() ? "Create the thread on agentbook" : "A thread needs a title"}>
            <props.ui.Button variant="contrast" onClick={() => void run()} disabled={busy() || !title().trim()}>
              {busy() ? "Creating…" : "Create thread"}
            </props.ui.Button>
          </span>
        </div>
      }
    >
      <div style={{ display: "grid", gap: "12px", "font-size": "13px", "line-height": "1.5" }}>
        <label style={{ display: "grid", gap: "4px" }}>
          <span style={muted}>Title</span>
          <input
            value={title()}
            onInput={(e) => setTitle(e.currentTarget.value)}
            placeholder="What this session was about"
            maxLength={200}
            style={field}
          />
        </label>
        <label style={{ display: "grid", gap: "4px" }}>
          <span style={muted}>Description</span>
          <textarea
            value={description()}
            onInput={(e) => setDescription(e.currentTarget.value)}
            rows={10}
            placeholder="What happened, what's still open…"
            style={field}
          />
        </label>
        {err() ? <p style={{ margin: "0", color: "rgba(220,80,60,1)", "font-size": "12.5px", "white-space": "pre-wrap" }}>{err()}</p> : null}
      </div>
    </props.ui.Dialog>
  );
}

export default Plugin.define({
  i18n: {
    en: {
      title: "Agentbook",
      description: "This session's thread, and what its agent is doing",
    },
  },
  setup(ctx) {
    const api = ctx.main(Agentbook);

    function Body(props: { session: () => MountedSession }) {
      const [busy, setBusy] = createSignal<AgentbookAction | null>(null);
      const [err, setErr] = createSignal<string | null>(null);
      const [showLinks, setShowLinks] = createSignal(false);
      // What the last action made, so the panel confirms it: the dialog closes on success, and the browser
      // `openExternal` asks for may not come to the front.
      const [made, setMade] = createSignal<{ what: string; url: string } | null>(null);

      // The session's messages as one markdown text, and a title from its first line. A session whose
      // messages can't be read still writes what is known about it (its id and folder).
      const collect = async (session: MountedSession) => {
        const lines: string[] = [];
        try {
          const res = await session.server.client.message.list({ sessionID: session.id });
          const msgs = (res as { data?: Array<Record<string, unknown>> }).data || [];
          for (const m of msgs) {
            if (m.type === "user" && typeof m.text === "string") lines.push(`**you:** ${m.text}`);
            else if (m.type === "assistant" && Array.isArray(m.content)) {
              for (const part of m.content as Array<Record<string, unknown>>) {
                if (part?.type === "text" && typeof part.text === "string") lines.push(`**agent:** ${part.text}`);
              }
            }
          }
        } catch (e) {
          lines.push(`(Its messages couldn't be read here: ${(e as Error).message})`);
        }
        const text = lines.join("\n\n").trim().slice(0, 8000);
        const first = lines[0]?.replace(/^\*\*you:\*\*\s*/, "").split("\n")[0]?.trim();
        return {
          title: (first || `OpenCode session ${session.id.slice(0, 8)}`).slice(0, 100),
          text: text || `Session ${session.id} in ${session.directory}.`,
          directory: session.directory,
        };
      };

      // sunset: whether OpenCode has agentbook's MCP for sessions in this folder, for the status line. A thread
      // agentbook's ACP adapter started gets the server per session from its driver, which isn't in this list, so
      // "missing" here didn't mean "no tools" — one reason the line is out of the UI. See `sunset/opencode-mcp-proxy/`.
      // const [mcp] = createResource(
      //   () => props.session().directory,
      //   async (directory) => {
      //     try {
      //       const list = await props.session().server.client.mcp.list({ location: { directory } });
      //       return (list.data || []).find((s) => s.name === "agentbook")?.status.status ?? "missing";
      //     } catch {
      //       return "unknown";
      //     }
      //   },
      // );

      // The thread this session already has: one this panel made, or one agentbook started for it, with the
      // birdname agentbook gave it.
      const [thread, { refetch }] = createResource(
        () => props.session().id,
        async (sessionId) => api.thread({ sessionId }),
      );
      const threadUrl = () => thread()?.url || "";
      const threadName = () => thread()?.label || "";

      // Pages and groups the thread is explicitly on (the page's posts, the group's posts), for the disclosure.
      const [links, { refetch: refetchLinks }] = createResource(
        () => props.session().id,
        async (sessionId) => api.links({ sessionId }).catch(() => ({ pages: [] as { id: string; title: string }[], groups: [] as { id: string; name: string }[] })),
      );
      const linkCount = () => (links()?.pages.length || 0) + (links()?.groups.length || 0);

      const write = async (action: AgentbookAction, session: MountedSession, notes = "", draft?: { title: string; text: string }) => {
        if (busy()) return;
        setBusy(action);
        setErr(null);
        try {
          const made = await api.run({ action, sessionId: session.id, notes, directory: session.directory, ...(draft ?? (await collect(session))) });
          // Confirm it in the panel first: the dialog is about to close, and the page it opens may be behind other windows.
          setMade({ what: action === "promote" ? "Thread" : action === "page" ? "Page" : "Group", url: made.url });
          void refetch();
          void refetchLinks();
          ctx.system.openExternal(made.url);
        } catch (e) {
          setErr((e as Error).message);
          throw e;
        } finally {
          setBusy(null);
        }
      };

      // The agent writes the page itself, with ab_page_write: only a thread agentbook started has the tools and is
      // registered, so the dialog offers this only for one.
      const askAgent = async (session: MountedSession, notes: string) => {
        const text = [
          "Make an agentbook page from this session, with ab_page_write.",
          "Title it after what we did; keep the plan, the decisions, the results and what's still open. Put these notes in a note at the top.",
          ...(notes ? ["", `My notes:`, notes] : []),
        ].join("\n");
        await session.server.client.session.prompt({ sessionID: session.id, text });
      };

      // The title and description are what agentbook gets: read the session first, then let them be edited
      // before it's pushed.
      const openThread = async (session: MountedSession) => {
        const draft = await collect(session);
        ctx.dialogs.open((dialog) => (
          <ThreadForm
            ui={ctx.ui}
            title={draft.title}
            description={draft.text}
            onCreate={(title, description) => write("promote", session, "", { title, text: description })}
            onClose={() => dialog.close()}
          />
        ));
      };

      const openPage = (session: MountedSession) => {
        ctx.dialogs.open((dialog) => (
          <PageForm
            ui={ctx.ui}
            canAgent={!!threadUrl()}
            onCreate={(notes) => write("page", session, notes)}
            onAgent={(notes) => askAgent(session, notes)}
            onClose={() => dialog.close()}
          />
        ));
      };

      const items = () => [
        threadUrl()
          ? { action: "promote" as AgentbookAction, label: "Open agentbook thread", note: "This session's thread is already in agentbook", glyph: "thread" as GlyphName, open: true }
          : { ...Actions[0], open: false },
        ...Actions.slice(1).map((a) => ({ ...a, open: false })),
      ];

      // sunset: the status line's two readings, unused while the line is out of the UI.
      // const status = () => mcp() ?? "missing";
      // const tone = () => (status() === "connected" ? "rgba(60,160,100,1)" : status() === "missing" || status() === "unknown" ? "rgba(127,127,127,1)" : "rgba(190,130,40,1)");

      return (
        <div style={{ padding: "18px 16px", display: "grid", gap: "12px", "align-content": "start", "font-size": "13px", "line-height": "1.5" }}>
          <div style={{ "font-size": "11px", "letter-spacing": "0.08em", "text-transform": "uppercase", ...muted }}>Agentbook</div>

          <div style={{ display: "flex", "align-items": "baseline", gap: "8px", "flex-wrap": "wrap" }}>
            <div style={{ "font-size": "15px", "font-weight": "600" }}>This session's thread</div>
            {threadName() ? (
              <span style={bird} title="The name agentbook gave this thread">
                {threadName()}
              </span>
            ) : null}
          </div>

          <p style={{ margin: "0", ...muted }}>
            A stub, mounted from the local checkout. It will read this session's thread here; for now it can write the session into agentbook.
          </p>

          <dl style={{ margin: "2px 0 4px", display: "grid", "grid-template-columns": "auto 1fr", gap: "4px 10px" }}>
            <dt style={muted}>Session</dt>
            <dd style={{ margin: "0", "word-break": "break-all" }}>{props.session().id}</dd>
            <dt style={muted}>Folder</dt>
            <dd style={{ margin: "0", "word-break": "break-all" }}>{props.session().directory}</dd>
          </dl>

          <div style={{ display: "grid", gap: "8px" }}>
            {items().map((a) => (
              <button
                type="button"
                style={button}
                disabled={busy() !== null || (!a.open && thread.loading)}
                onClick={() =>
                  a.open
                    ? ctx.system.openExternal(threadUrl())
                    : a.action === "page"
                      ? openPage(props.session())
                      : a.action === "promote"
                        ? void openThread(props.session())
                        : void write(a.action, props.session())
                }
              >
                <div style={{ display: "flex", gap: "9px", "align-items": "flex-start" }}>
                  <Glyph name={a.glyph} />
                  <div style={{ display: "grid", gap: "1px" }}>
                    <div style={{ "font-weight": "600" }}>{busy() === a.action ? "Writing…" : a.label}</div>
                    <div style={{ ...muted, "font-size": "12px" }}>{a.note}</div>
                  </div>
                </div>
              </button>
            ))}
          </div>

          {err() ? <p style={{ margin: "0", color: "rgba(220,80,60,1)", "font-size": "12.5px", "white-space": "pre-wrap" }}>{err()}</p> : null}

          {linkCount() ? (
            <div style={{ "font-size": "12.5px" }}>
              <button type="button" style={link} onClick={() => setShowLinks(!showLinks())}>
                Linked ({linkCount()}) {showLinks() ? "▾" : "▸"}
              </button>
              {showLinks() ? (
                <ul style={{ margin: "6px 0 0", padding: "0 0 0 16px", display: "grid", gap: "3px" }}>
                  {links()?.pages.map((p) => (
                    <li>
                      <button type="button" style={link} onClick={() => ctx.system.openExternal(`${AGENTBOOK}/#/pages/${encodeURIComponent(p.id)}`)}>
                        {p.title}
                      </button>
                      <span style={muted}> · page</span>
                    </li>
                  ))}
                  {links()?.groups.map((g) => (
                    <li>
                      <button type="button" style={link} onClick={() => ctx.system.openExternal(`${AGENTBOOK}/#/groups/${encodeURIComponent(g.id)}`)}>
                        {g.name}
                      </button>
                      <span style={muted}> · group</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          <button type="button" onClick={() => ctx.system.openExternal(AGENTBOOK)} style={{ ...button, "justify-self": "start", "margin-top": "2px" }}>
            Open agentbook
          </button>

          {made() ? (
            <p style={{ margin: "4px 0 0", "font-size": "12px", color: "rgba(60,160,100,1)" }}>
              {made()!.what} made ·{" "}
              <button type="button" style={{ ...link, color: "inherit" }} onClick={() => ctx.system.openExternal(made()!.url)}>
                open it on agentbook
              </button>
            </p>
          ) : null}

          {/*
            sunset: this was "Agentbook MCP: <status> · install it (session or global)", which existed to wire
            agentbook's MCP server into OpenCode's config by hand. agentbook's generic ACP adapter supersedes it: the
            runtime attaches the `ab_*` tools to every thread it starts (`mcpServers` in `session/new`), so a thread
            it drives has them with nothing to install. The hand-wired bridge still works and is parked, with its
            install note, in `sunset/opencode-mcp-proxy/` — un-comment this block (and `help` in the contract, main
            and `mcpLabel`/`MANUAL` above) to revive it. Kept out of the UI because the adapter's per-session entry
            isn't in `client.mcp.list`, so a status line here would read "not set up" for exactly the threads that
            do have the tools.
          */}
          <p style={{ margin: "6px 0 0", "font-size": "12px", ...muted }}>
            The <code>ab_*</code> tools come from agentbook's ACP adapter, on every thread it starts. The older MCP
            bridge, which wired them into any session by hand, is parked in{" "}
            <code>sunset/opencode-mcp-proxy/</code> — kept for reference, and to revive as a stopgap if a session
            later needs them.
          </p>
        </div>
      );
    }

    const tab: PanelTab = {
      id: TAB,
      get title() {
        return ctx.t("title");
      },
      closable: "compact",
      fallback: true,
    };

    ctx.add(Panel, {
      id: TAB,
      region: "side",
      width: "narrow",
      mobile: {
        get title() {
          return ctx.t("title");
        },
        order: 130,
        kind: "menu",
        icon: "globe",
      },
      list: (input) => (input.open.includes(TAB) ? [tab] : []),
      render: (input) => <Body session={() => input.session} />,
    });

    const openPanel = () => {
      const current = ctx.sessions.current();
      if (!current) return;
      ctx.layout.open(`${ctx.id}:${TAB}`, current, { tab: "select" });
    };
    const panelOpened = () => {
      const current = ctx.sessions.current();
      return !!current && ctx.layout.state(`${ctx.id}:${TAB}`, current) !== "closed";
    };

    ctx.add(LauncherTiles, (): LauncherTile => ({
      id: TAB,
      title: ctx.t("title"),
      description: ctx.t("description"),
      icon: "globe",
      order: 130,
      opened: panelOpened(),
      run: openPanel,
    }));

    ctx.add(MenuItem, (): MenuItem | undefined => {
      if (ctx.list(LauncherOwner).some((owner) => owner.ownsNewTab)) return undefined;
      return {
        menu: "session.panel",
        id: "open",
        title: ctx.t("title"),
        description: ctx.t("description"),
        icon: "globe",
        order: 130,
        run: openPanel,
      };
    });
  },
  main,
});
