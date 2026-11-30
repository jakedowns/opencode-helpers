/**
 * Rune test bench: a side panel to try Luau and Rune's own surfaces.
 *
 * Two halves:
 *   - Luau: a snippet list, an editor, and a Run button that hands the code to
 *     the main process, which writes it to a real file and runs `luau` on it.
 *     The panel shows stdout, stderr and timing.
 *   - Rune: one button per surface this app exposes to plugins -- the integrated
 *     terminal, the Changes (diff) view, a changed file, and this snippet as a
 *     file in the side panel -- so a click either opens it or says why not.
 *
 * Loaded from disk, not npm: see "plugins" in ~/.config/opencode/opencode.jsonc.
 */

import { For, Show, createSignal, onMount } from "solid-js";
import {
  Command,
  MenuItem,
  Panel,
  Plugin,
  Registry,
  type IconName,
  type MountedSession,
  type PanelTab,
} from "@opencode/plugin/gui";
import { Luau, type LuauStatus, type RunResult } from "./contract";
import { Field } from "./field";
import { main } from "./main";
import { SNIPPETS, type Snippet } from "./snippets";

const TAB = "bench";
const ICON = "flask" as const;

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
const CODE_KEY = "rune-test.code";
const SNIPPET_KEY = "rune-test.snippet";

const muted = { color: "rgba(127,127,127,1)", opacity: "0.9" } as const;

const mono = (size: number) => ({
  "font-family": "ui-monospace, SFMono-Regular, Menlo, monospace",
  "font-size": `${size}px`,
} as const);

const chip = {
  padding: "1px 7px",
  border: "1px solid rgba(127,127,127,0.32)",
  "border-radius": "999px",
  background: "transparent",
  color: "inherit",
  font: "inherit",
  "font-size": "10.5px",
  cursor: "pointer",
} as const;

const button = {
  padding: "5px 10px",
  border: "1px solid rgba(127,127,127,0.32)",
  "border-radius": "7px",
  background: "transparent",
  color: "inherit",
  font: "inherit",
  "font-size": "11.5px",
  cursor: "pointer",
} as const;

const primary = {
  ...button,
  border: "1px solid rgba(90,160,240,0.8)",
  background: "rgba(90,160,240,0.18)",
  "font-weight": "600",
} as const;

const row = { display: "flex", gap: "6px", "flex-wrap": "wrap", "align-items": "center" } as const;

const sectionTitle = {
  display: "flex",
  "align-items": "baseline",
  gap: "6px",
  padding: "16px 2px 6px",
  "font-size": "11px",
  "letter-spacing": "0.08em",
  "text-transform": "uppercase",
} as const;

function read(key: string): string | undefined {
  try {
    return localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // private mode: the panel still works for this session
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default Plugin.define({
  i18n: {
    en: {
      title: "Rune test bench",
      description: "Run Luau snippets, and open Rune's terminal, file and reveal surfaces",
    },
  },

  setup(ctx) {
    // The Ipc sits under the plugin's id. Ask for the client once: a mismatch
    // throws here, and the panel shows why instead of rendering nothing.
    const ipc = (() => {
      try {
        return { api: ctx.main(Luau), error: undefined as string | undefined };
      } catch (error) {
        return { api: undefined, error: message(error) };
      }
    })();

    function openPanel() {
      const session = ctx.sessions.current();
      if (!session) {
        ctx.toast.show({ title: "Rune test bench", description: "Open a session first", variant: "error" });
        return;
      }
      ctx.layout.open(`${ctx.id}:${TAB}`, session, { tab: "select" });
    }

    function Body(props: { session: () => MountedSession }) {
      const api = ipc.api;

      const [picked, setPicked] = createSignal<string>(read(SNIPPET_KEY) ?? SNIPPETS[0]!.id);
      const [code, setCode] = createSignal<string>(read(CODE_KEY) ?? SNIPPETS[0]!.code);
      const [result, setResult] = createSignal<RunResult>();
      const [status, setStatus] = createSignal<LuauStatus>();
      const [busy, setBusy] = createSignal(false);
      const [hook, setHook] = createSignal<string>();

      onMount(() => {
        if (!api) return setStatus({ installed: false, error: ipc.error });
        api
          .status()
          .then(setStatus)
          .catch((error: unknown) =>
            setStatus({ installed: false, error: `the main process is not answering (${message(error)})` }),
          );
      });

      const snippet = (id: string) => SNIPPETS.find((item) => item.id === id);

      function pick(item: Snippet) {
        setPicked(item.id);
        setCode(item.code);
        write(SNIPPET_KEY, item.id);
        write(CODE_KEY, item.code);
      }

      function edit(next: string) {
        setCode(next);
        write(CODE_KEY, next);
      }

      async function run() {
        if (busy()) return;
        if (!api) {
          setResult({ ok: false, stdout: "", stderr: "", ms: 0, timedOut: false, error: ipc.error });
          return;
        }
        setBusy(true);
        setHook(undefined);
        try {
          setResult(await api.run({ code: code(), directory: props.session().directory }));
        } catch (error) {
          setResult({
            ok: false,
            stdout: "",
            stderr: "",
            ms: 0,
            timedOut: false,
            error: `the main process is not answering (${message(error)})`,
          });
        } finally {
          setBusy(false);
        }
      }

      function terminal() {
        setHook(ctx.commands.run("terminal.toggle") ? "Terminal: opened" : "Terminal: not available");
      }

      function openSnippet() {
        const file = result()?.file;
        if (!file) return setHook("File: run a snippet first");
        const opened = ctx.links.open({ href: file, session: props.session(), exact: true });
        setHook(opened ? `File: opened ${file}` : `File: nothing handled ${file}`);
      }

      function reveal() {
        const file = result()?.file;
        if (!file) return setHook("Reveal: run a snippet first");
        if (!ctx.desktop) return setHook("Reveal: desktop only");
        void ctx.desktop.reveal(file).then((ok) => setHook(ok ? `Reveal: showed ${file}` : "Reveal: could not"));
      }

      const verdict = (): { text: string; color: string } => {
        const r = result();
        if (!r) return { text: "not run yet", color: "rgba(127,127,127,1)" };
        if (r.ok) return { text: `ok · ${r.ms} ms · ${r.file ?? ""}`, color: "rgba(80,180,120,1)" };
        if (r.timedOut) return { text: `timed out · ${r.ms} ms`, color: "rgba(230,170,70,1)" };
        return { text: `exit ${r.exitCode ?? "?"} · ${r.ms} ms`, color: "rgba(220,80,60,1)" };
      };

      return (
        <div style={{ display: "flex", "flex-direction": "column", height: "100%", "min-height": "0" }}>
          <div
            style={{
              flex: "1",
              "min-height": "0",
              "overflow-y": "auto",
              display: "flex",
              "flex-direction": "column",
              gap: "2px",
              padding: "10px",
            }}
          >
          <Field />

          <div style={sectionTitle}>Luau</div>
          <div style={{ ...muted, "font-size": "11.5px", "line-height": "1.45" }}>
            A snippet, run by the real <code>luau</code> CLI on this machine.
          </div>

          <div style={{ display: "flex", gap: "5px", "flex-wrap": "wrap", padding: "8px 0 6px" }}>
            <For each={SNIPPETS}>
              {(item) => (
                <button
                  type="button"
                  onClick={() => pick(item)}
                  style={{
                    ...chip,
                    padding: "3px 9px",
                    "font-size": "11px",
                    ...(picked() === item.id
                      ? { "border-color": "rgba(90,160,240,0.8)", background: "rgba(90,160,240,0.16)" }
                      : {}),
                  }}
                  title={item.note}
                >
                  {item.title}
                </button>
              )}
            </For>
          </div>

          <Show when={snippet(picked())}>
            {(item) => (
              <div style={{ ...muted, "font-size": "11px", padding: "0 0 6px" }}>{item().note}</div>
            )}
          </Show>

          <textarea
            spellcheck={false}
            value={code()}
            onInput={(event) => edit(event.currentTarget.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                void run();
              }
            }}
            style={{
              ...mono(11.5),
              "min-height": "190px",
              resize: "vertical",
              padding: "8px 9px",
              "border-radius": "8px",
              border: "1px solid rgba(127,127,127,0.28)",
              background: "rgba(127,127,127,0.06)",
              color: "inherit",
              "line-height": "1.5",
              "tab-size": "2",
            }}
          />

          <div style={{ ...row, padding: "8px 0 0" }}>
            <button type="button" onClick={() => void run()} disabled={busy()} style={busy() ? { ...primary, opacity: "0.6" } : primary}>
              {busy() ? "Running…" : "Run ⌘↵"}
            </button>
            <button type="button" onClick={() => void ctx.system.copy(code())} style={button}>
              Copy
            </button>
            <button
              type="button"
              onClick={() => void ctx.system.save({ name: `${picked()}.luau`, content: code() })}
              style={button}
            >
              Save…
            </button>
            <span style={{ ...muted, "font-size": "10.5px", "margin-left": "auto" }}>
              <Show
                when={status()}
                fallback={<>checking luau…</>}
              >
                {(value) =>
                  value().installed ? (
                    <>luau {value().version ?? "?"} · {value().path}</>
                  ) : (
                    <span style={{ color: "rgba(230,170,70,1)" }}>{value().error}</span>
                  )
                }
              </Show>
            </span>
          </div>

          <Show when={result()}>
            {(value) => (
              <div style={{ padding: "10px 0 0" }}>
                <div style={{ ...row, "font-size": "11px" }}>
                  <span style={{ color: verdict().color, "font-weight": "600" }}>{verdict().text}</span>
                  <button
                    type="button"
                    style={{ ...chip, "margin-left": "auto" }}
                    onClick={() => void ctx.system.copy(`${value().stdout}${value().stderr}`)}
                  >
                    copy output
                  </button>
                </div>
                <Show when={value().stdout}>
                  <pre
                    style={{
                      ...mono(11.5),
                      margin: "6px 0 0",
                      padding: "8px 9px",
                      "border-radius": "8px",
                      background: "rgba(127,127,127,0.08)",
                      "white-space": "pre-wrap",
                      "word-break": "break-word",
                      "max-height": "260px",
                      overflow: "auto",
                    }}
                  >
                    {value().stdout}
                  </pre>
                </Show>
                <Show when={value().stderr}>
                  <pre
                    style={{
                      ...mono(11.5),
                      margin: "6px 0 0",
                      padding: "8px 9px",
                      "border-radius": "8px",
                      border: "1px solid rgba(220,80,60,0.35)",
                      background: "rgba(220,80,60,0.08)",
                      color: "rgba(230,110,90,1)",
                      "white-space": "pre-wrap",
                      "word-break": "break-word",
                      "max-height": "220px",
                      overflow: "auto",
                    }}
                  >
                    {value().stderr}
                  </pre>
                </Show>
                <Show when={value().error}>
                  <div style={{ margin: "6px 0 0", color: "rgba(230,110,90,1)", "font-size": "11.5px" }}>
                    {value().error}
                  </div>
                </Show>
              </div>
            )}
          </Show>

          <div style={sectionTitle}>Rune</div>
          <div style={{ ...muted, "font-size": "11.5px", "line-height": "1.45", padding: "0 0 8px" }}>
            The surfaces this app hands to plugins. Each button says what happened.
          </div>
          <div style={row}>
            <button type="button" onClick={terminal} style={button}>
              Terminal
            </button>
            <button type="button" onClick={openSnippet} style={button}>
              Open snippet file
            </button>
            <button type="button" onClick={reveal} style={button}>
              Reveal in Finder
            </button>
          </div>
          <Show when={hook()}>
            {(text) => (
              <div style={{ margin: "8px 0 0", ...mono(11.5), color: "rgba(127,127,127,1)" }}>
                {text()}
              </div>
            )}
          </Show>
          </div>
        </div>
      );
    }

    const tab: PanelTab = {
      id: TAB,
      get title() {
        return "Rune test bench";
      },
      closable: "compact",
      fallback: true,
    };

    ctx.add(Panel, {
      id: TAB,
      region: "side",
      width: 400,
      mobile: {
        get title() {
          return "Rune test bench";
        },
        order: 27,
        kind: "menu",
        icon: ICON,
      },
      list: (input) => (input.open.includes(TAB) ? [tab] : []),
      render: (input) => <Body session={() => input.session} />,
    });

    ctx.add(Command, {
      id: "open",
      title: "Rune: open the Luau test bench",
      description: "Run a Luau snippet, and open Rune's terminal, file and reveal surfaces",
      keywords: "rune luau lua test bench snippet playground script",
      group: "Rune",
      section: "general",
      bind: "alt+shift+l",
      slash: { name: "luau" },
      suggested: true,
      run: openPanel,
    });

    const panelOpened = () => {
      const current = ctx.sessions.current();
      return !!current && ctx.layout.state(`${ctx.id}:${TAB}`, current) !== "closed";
    };

    ctx.add(LauncherTiles, (): LauncherTile => ({
      id: TAB,
      title: "Rune test bench",
      description: "Try Luau, and Rune's terminal, file and diff",
      icon: ICON,
      order: 27,
      opened: panelOpened(),
      run: openPanel,
    }));

    ctx.add(MenuItem, (): MenuItem | undefined => {
      if (ctx.list(LauncherOwner).some((owner) => owner.ownsNewTab)) return undefined;
      return {
        menu: "session.panel",
        id: "open",
        title: "Rune test bench",
        description: "Try Luau, and Rune's terminal, file and diff",
        icon: ICON,
        order: 27,
        run: openPanel,
      };
    });
  },

  main,
});
