/**
 * New package: a launcher shortcut for starting a package.
 *
 * The tile asks for a name and a description, creates a session in the chosen
 * workspace with the name as its title, and leaves the description in the
 * composer (or sends it as the first message). The session is where the package
 * gets written; this plugin only opens it.
 *
 * The tile is published to the Launcher panel's registry, with the same handoff
 * the other helper packages use: while that page owns the New tab view, this
 * package withdraws its own `session.panel` row.
 */

import { createEffect, createMemo, createSignal, Show } from "solid-js";
import {
  Command,
  MenuItem,
  Plugin,
  Registry,
  type DialogHandle,
  type IconName,
} from "@opencode/plugin/gui";

const ORDER = 160;
const ICON = "puzzle" as const;

type LauncherTile = {
  /** Unique across packages. */
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly icon: IconName;
  readonly order: number;
  /** The tile's tab is already open; draws the dot. This tile opens a dialog. */
  readonly opened: boolean;
  run(): void;
};
const LauncherTiles = Registry.define<LauncherTile>("@jakedowns/opencode-launcher-panel.tiles");
const LauncherOwner = Registry.define<{ readonly ownsNewTab: boolean }>(
  "@jakedowns/opencode-launcher-panel.owner",
);

/** The app's TextInput look, for the one field it does not cover: the description. */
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

/** The last path segment, for a project without a local name. */
function folderName(directory: string): string {
  return directory.split("/").filter(Boolean).pop() ?? directory;
}

export default Plugin.define({
  i18n: {
    en: {
      title: "New package",
      description: "Start a session for a new package",
      command: "New package: start a session",
    },
  },
  setup(ctx) {
    /**
     * The description a freshly opened session still needs in its composer.
     * The route takes a moment to reach the new session, so the effect waits
     * for it instead of writing into whichever session is mounted now.
     */
    const [seed, setSeed] = createSignal<{ readonly id: string; readonly text: string } | null>(
      null,
    );
    createEffect(() => {
      const pending = seed();
      if (!pending) return;
      const current = ctx.sessions.current();
      if (!current || current.id !== pending.id) return;
      const composer = ctx.screen.current()?.composer;
      if (!composer) return;
      composer.setText(pending.text);
      setSeed(null);
    });

    const server = () => {
      const current = ctx.sessions.current();
      if (current) return current.server;
      return ctx.servers
        .list()
        .map((id) => ctx.servers.get(id))
        .find((candidate) => candidate?.connected);
    };

    /** Projects of the active server, the current session's workspace included. */
    const workspaces = () => {
      const active = server();
      const here = ctx.sessions.current()?.location?.directory;
      const options: { value: string; label: string }[] = [];
      const seen = new Set<string>();
      const add = (directory: string | undefined, label?: string) => {
        if (!directory || seen.has(directory)) return;
        seen.add(directory);
        options.push({ value: directory, label: label || folderName(directory) });
      };
      for (const project of active?.data.project.list() ?? []) {
        add(project.canonical, project.name);
        for (const sandbox of project.sandboxes) {
          add(sandbox, project.name ? project.name + " · " + folderName(sandbox) : undefined);
        }
      }
      add(here);
      return options;
    };

    function Form(props: { dialog: DialogHandle }) {
      const options = createMemo(workspaces);
      const fallback = () => {
        const here = ctx.sessions.current()?.location?.directory;
        return options().some((option) => option.value === here) ? here : options()[0]?.value;
      };
      const [picked, setPicked] = createSignal<string>();
      const directory = () => picked() ?? fallback();

      const [name, setName] = createSignal("");
      const [description, setDescription] = createSignal("");
      const [send, setSend] = createSignal(false);
      const [busy, setBusy] = createSignal(false);
      const [error, setError] = createSignal("");

      const submit = async () => {
        const title = name().trim();
        if (!title) return setError("Name the package first.");
        const active = server();
        if (!active) return setError("No server is connected.");
        if (!active.compatible) return setError(active.name + " is not compatible with this app.");
        const target = directory();
        if (!target) return setError("Pick a workspace.");
        setBusy(true);
        setError("");
        try {
          const session = await active.client.session.create({
            title,
            location: { directory: target },
          });
          ctx.tabs.open({ server: active.id, id: session.id }, { focus: true });
          const text = description().trim();
          if (text) {
            if (send()) await active.client.session.prompt({ sessionID: session.id, text });
            else setSeed({ id: session.id, text });
          }
          props.dialog.close();
        } catch (thrown) {
          setError(thrown instanceof Error ? thrown.message : String(thrown));
          setBusy(false);
        }
      };

      return (
        <ctx.ui.Dialog
          title={ctx.t("title")}
          size="fit"
          footer={
            <>
              <ctx.ui.Button variant="ghost" onClick={() => props.dialog.close()}>
                Cancel
              </ctx.ui.Button>
              <ctx.ui.Button
                variant="contrast"
                onClick={() => void submit()}
                busy={busy()}
                disabled={!name().trim() || !directory()}
              >
                Start session
              </ctx.ui.Button>
            </>
          }
        >
          <div style={{ display: "grid", gap: "12px" }}>
            <ctx.ui.TextInput
              label="Package name"
              value={name()}
              placeholder="my-package"
              onInput={setName}
              onSubmit={() => void submit()}
              autofocus
            />
            <label style={{ display: "grid", gap: "6px", "font-size": "12.5px" }}>
              <span style={{ opacity: 0.75 }}>Description</span>
              <textarea
                rows={4}
                value={description()}
                placeholder="What the package should do, and anything the session needs to know…"
                onInput={(event) => setDescription(event.currentTarget.value)}
                style={field}
              />
            </label>
            <ctx.ui.Select
              label="Workspace"
              options={options()}
              value={directory()}
              onChange={setPicked}
              placeholder="No workspace found"
              disabled={options().length === 0}
            />
            <ctx.ui.Switch
              label="Send the description as the first message"
              description="Off leaves it in the composer for you to edit and send."
              checked={send()}
              onChange={setSend}
            />
            <Show when={error()}>
              <p style={{ margin: "0", color: "rgba(220,80,60,1)", "font-size": "12.5px" }}>
                {error()}
              </p>
            </Show>
          </div>
        </ctx.ui.Dialog>
      );
    }

    const startDialog = () => {
      ctx.dialogs.open((dialog) => <Form dialog={dialog} />);
    };

    ctx.add(LauncherTiles, (): LauncherTile => ({
      id: "new-package",
      title: ctx.t("title"),
      description: ctx.t("description"),
      icon: ICON,
      order: ORDER,
      opened: false,
      run: startDialog,
    }));

    // The host's own New tab page and + menu, until the Launcher page owns the
    // New tab view and lists the tile above instead.
    ctx.add(MenuItem, (): MenuItem | undefined => {
      if (ctx.list(LauncherOwner).some((owner) => owner.ownsNewTab)) return undefined;
      return {
        menu: "session.panel",
        id: "new-package",
        title: ctx.t("title"),
        description: ctx.t("description"),
        icon: ICON,
        order: ORDER,
        run: startDialog,
      };
    });

    ctx.add(Command, () => ({
      id: "start",
      title: ctx.t("command"),
      description: ctx.t("description"),
      group: "New package",
      run: startDialog,
    }));
  },
});
