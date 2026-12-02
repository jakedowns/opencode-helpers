/**
 * Review: a session-scoped inbox of the sessions with unread activity, beside
 * the conversation.
 *
 * There is no API to write `time.viewed`, so the panel keeps its own marks in
 * GUI storage: `readAt` covers sessions marked read without opening them, and
 * `keep` pins a row so it survives opening. Opening a row also opens its
 * shell tab; the app records `viewed` itself.
 *
 * Loaded from disk, not npm: see "plugins" in ~/.config/opencode/opencode.jsonc.
 */

import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { MenuItem, Panel, Plugin, Registry, type IconName, type MountedSession, type PanelTab } from "@opencode/plugin/gui";
import { Schema } from "effect";
import {
  buildRows,
  EMPTY_STATE,
  filterRows,
  loadReviewSessions,
  needsPrune,
  pruneState,
  relativeAge,
  type ReviewRow,
  type ReviewState,
} from "./review";

const TAB = "review";
const PAGE = 50;
const POLL_MS = 4_000;
const ICON = "checklist" as const;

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

const StateSchema = Schema.Struct({
  readAt: Schema.Record(Schema.String, Schema.Number),
  keep: Schema.Record(Schema.String, Schema.Number),
});

const muted = { color: "rgba(127,127,127,1)", opacity: "0.9" } as const;

const ellipsis = {
  overflow: "hidden",
  "text-overflow": "ellipsis",
  "white-space": "nowrap",
} as const;

const loadingStyle = { margin: "10px 6px", ...muted, "font-size": "12.5px" } as const;

const errorStyle = {
  margin: "10px 6px",
  color: "rgba(220,80,60,1)",
  "font-size": "12.5px",
  "white-space": "pre-wrap",
} as const;

const filterInput = {
  width: "100%",
  "box-sizing": "border-box",
  padding: "5px 8px",
  border: "1px solid rgba(127,127,127,0.28)",
  "border-radius": "7px",
  background: "transparent",
  color: "inherit",
  font: "inherit",
  "font-size": "12.5px",
} as const;

const iconButton = {
  width: "24px",
  height: "24px",
  display: "inline-flex",
  "align-items": "center",
  "justify-content": "center",
  border: "1px solid rgba(127,127,127,0.28)",
  "border-radius": "7px",
  background: "transparent",
  color: "inherit",
  cursor: "pointer",
  "font-size": "13px",
  "line-height": "1",
} as const;

const moreButton = {
  padding: "4px 12px",
  border: "1px solid rgba(127,127,127,0.35)",
  "border-radius": "999px",
  background: "transparent",
  color: "inherit",
  font: "inherit",
  "font-size": "12px",
  cursor: "pointer",
} as const;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function ReviewRowView(props: {
  row: ReviewRow;
  working: () => boolean;
  onOpen: () => void;
  onKeep: () => void;
  onRead: () => void;
}) {
  return (
    <div
      class="review-row"
      role="button"
      tabIndex={0}
      aria-label={props.row.title}
      title={props.row.title + " · " + props.row.directory}
      onClick={props.onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          props.onOpen();
        }
      }}
    >
      <span class="review-status" aria-hidden="true">
        <Show when={props.row.unread}>
          <span class="review-dot" />
        </Show>
      </span>
      <span class="review-body">
        <span class="review-title-line">
          <span class="review-title">{props.row.title}</span>
          <span class="review-age">{relativeAge(props.row.updated)}</span>
        </span>
        <span class="review-meta">
          <Show when={props.row.agent}>
            {(agent) => (
              <>
                <span class="review-agent">{agent()}</span>
                <span class="review-sep"> · </span>
              </>
            )}
          </Show>
          <span class="review-dir">{props.row.directory}</span>
          <Show when={props.working()}>
            <span class="review-sep"> · </span>
            <span class="review-busy">working</span>
          </Show>
        </span>
      </span>
      <span class="review-row-actions">
        <button
          type="button"
          class="review-action"
          title="Keep this session in the review list"
          onClick={(event) => {
            event.stopPropagation();
            props.onKeep();
          }}
        >
          Keep unread
        </button>
        <button
          type="button"
          class="review-action"
          title="Mark this session read"
          onClick={(event) => {
            event.stopPropagation();
            props.onRead();
          }}
        >
          Mark read
        </button>
      </span>
    </div>
  );
}

export default Plugin.define({
  i18n: {
    en: {
      title: "Review",
      description: "Sessions with unread activity",
    },
  },
  setup(ctx) {
    const store = ctx.storage.store("state", {
      schema: StateSchema,
      initial: { readAt: {}, keep: {} },
    });

    function Body(props: { session: () => MountedSession }) {
      const [query, setQuery] = createSignal("");
      const [limit, setLimit] = createSignal(PAGE);

      const [data, { refetch }] = createResource(
        () => props.session().key,
        async () => loadReviewSessions(props.session()),
      );

      const state = (): ReviewState => store.value ?? EMPTY_STATE;
      const rows = createMemo(() =>
        buildRows(data()?.sessions ?? [], state(), props.session().server.id),
      );
      const filtered = createMemo(() => filterRows(rows(), query()));
      const shown = createMemo(() => filtered().slice(0, limit()));
      const count = () => filtered().length;

      createEffect(on(() => props.session().key, () => setLimit(PAGE), { defer: true }));
      createEffect(on(query, () => setLimit(PAGE), { defer: true }));

      createEffect(
        on(data, (loaded) => {
          if (!loaded) return;
          const serverID = props.session().server.id;
          const present = new Set(loaded.sessions.map((session) => serverID + "\n" + session.id));
          if (needsPrune(state(), present, serverID, loaded.complete)) {
            store.update((draft) => {
              pruneState(draft, present, serverID, loaded.complete);
              return undefined;
            });
          }
        }),
      );

      onMount(() => {
        const timer = setInterval(() => void refetch(), POLL_MS);
        onCleanup(() => clearInterval(timer));
      });

      const openRow = (row: ReviewRow) => {
        store.update((draft) => {
          draft.readAt[row.key] = row.updated;
          return undefined;
        });
        ctx.tabs.open({ server: props.session().server.id, id: row.id }, { focus: true });
        void refetch();
      };

      const keepRow = (row: ReviewRow) => {
        store.update((draft) => {
          draft.keep[row.key] = row.updated;
          return undefined;
        });
        void refetch();
      };

      const readRow = (row: ReviewRow) => {
        store.update((draft) => {
          draft.readAt[row.key] = row.updated;
          delete draft.keep[row.key];
          return undefined;
        });
        void refetch();
      };

      const working = (row: ReviewRow) => () =>
        row.working || props.session().server.data.session.status(row.id) === "running";

      return (
        <div
          style={{
            display: "flex",
            "flex-direction": "column",
            height: "100%",
            "min-height": "0",
            "font-size": "13px",
            "line-height": "1.45",
          }}
        >
          <style>{`
            .review-row {
              display: flex;
              align-items: center;
              gap: 8px;
              width: 100%;
              box-sizing: border-box;
              padding: 7px 8px;
              border: 1px solid transparent;
              border-radius: 8px;
              cursor: pointer;
            }
            .review-row:hover,
            .review-row:focus-visible {
              background: rgba(127, 127, 127, 0.10);
              border-color: rgba(127, 127, 127, 0.20);
              outline: none;
            }
            .review-status {
              display: inline-flex;
              align-items: center;
              justify-content: center;
              width: 8px;
              flex: none;
            }
            .review-dot {
              width: 6px;
              height: 6px;
              border-radius: 999px;
              background: rgba(86, 145, 255, 1);
              box-shadow: 0 0 0 2px rgba(86, 145, 255, 0.18);
            }
            .review-body {
              display: grid;
              gap: 1px;
              min-width: 0;
              flex: 1;
            }
            .review-title-line {
              display: flex;
              align-items: baseline;
              gap: 8px;
              min-width: 0;
            }
            .review-title {
              flex: 1;
              min-width: 0;
              overflow: hidden;
              text-overflow: ellipsis;
              white-space: nowrap;
              font-weight: 600;
            }
            .review-age {
              flex: none;
              color: rgba(127, 127, 127, 1);
              font-size: 11.5px;
            }
            .review-meta {
              display: block;
              min-width: 0;
              overflow: hidden;
              text-overflow: ellipsis;
              white-space: nowrap;
              color: rgba(127, 127, 127, 1);
              font-size: 11.5px;
            }
            .review-agent {
              font-weight: 500;
            }
            .review-busy {
              color: rgba(86, 145, 255, 1);
              font-weight: 500;
            }
            .review-row-actions {
              display: inline-flex;
              align-items: center;
              gap: 4px;
              max-width: 0;
              overflow: hidden;
              opacity: 0;
              pointer-events: none;
              transition: max-width 140ms ease, opacity 120ms ease;
            }
            .review-row:hover .review-row-actions,
            .review-row:focus-within .review-row-actions {
              max-width: 220px;
              opacity: 1;
              pointer-events: auto;
            }
            .review-action {
              padding: 2px 7px;
              border: 1px solid rgba(127, 127, 127, 0.32);
              border-radius: 999px;
              background: transparent;
              color: inherit;
              font: inherit;
              font-size: 11px;
              white-space: nowrap;
              cursor: pointer;
            }
            .review-action:hover {
              background: rgba(127, 127, 127, 0.16);
            }
          `}</style>

          <div
            style={{
              display: "flex",
              "align-items": "center",
              gap: "4px",
              padding: "9px 10px",
              "border-bottom": "1px solid rgba(127,127,127,0.22)",
            }}
          >
            <span style={{ "font-weight": "600" }}>
              {rows().length === 0 ? "All caught up" : count() + " to review"}
            </span>
            <Show when={query().trim() !== "" && rows().length > 0}>
              <span style={{ ...muted, "font-size": "11.5px" }}>{rows().length} total</span>
            </Show>
            <span style={{ flex: "1" }} />
            <button
              type="button"
              onClick={() => void refetch()}
              title="Refresh"
              aria-label="Refresh"
              style={iconButton}
            >
              ↻
            </button>
          </div>

          <div style={{ padding: "8px 10px 4px" }}>
            <input
              type="search"
              value={query()}
              placeholder="Filter sessions"
              aria-label="Filter sessions"
              onInput={(event) => setQuery(event.currentTarget.value)}
              style={filterInput}
            />
          </div>

          <div style={{ flex: "1", "min-height": "0", "overflow-y": "auto", padding: "4px 10px 10px" }}>
            <Show when={data.error}>
              <p style={errorStyle}>Couldn't load sessions. {errorText(data.error)}</p>
            </Show>

            <Show when={!data.error && data.loading && !data()}>
              <p style={loadingStyle}>Loading…</p>
            </Show>

            <Show when={!data.error && data()}>
              <Show
                when={rows().length > 0}
                fallback={<p style={loadingStyle}>Nothing to review. You're all caught up.</p>}
              >
                <Show
                  when={filtered().length > 0}
                  fallback={<p style={loadingStyle}>No sessions match.</p>}
                >
                  <div style={{ display: "grid", gap: "2px" }}>
                    <For each={shown()}>
                      {(row) => (
                        <ReviewRowView
                          row={row}
                          working={working(row)}
                          onOpen={() => openRow(row)}
                          onKeep={() => keepRow(row)}
                          onRead={() => readRow(row)}
                        />
                      )}
                    </For>
                  </div>
                  <Show when={filtered().length > limit()}>
                    <div
                      style={{
                        display: "flex",
                        "justify-content": "center",
                        "align-items": "center",
                        gap: "8px",
                        padding: "12px 0 4px",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => setLimit(limit() + PAGE)}
                        style={moreButton}
                      >
                        Show all {filtered().length}
                      </button>
                      <span style={{ ...muted, "font-size": "11.5px" }}>
                        {Math.min(limit(), filtered().length)} of {filtered().length}
                      </span>
                    </div>
                  </Show>
                </Show>
              </Show>
            </Show>
          </div>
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
        order: 135,
        kind: "menu",
        icon: ICON,
      },
      list: (input) => (input.open.includes(TAB) ? [tab] : []),
      render: (input) => <Body session={() => input.session} />,
    });

    const openPanel = () => {
      const current = ctx.sessions.current();
      if (!current) return;
      ctx.layout.open(ctx.id + ":" + TAB, current, { tab: "select" });
    };
    const panelOpened = () => {
      const current = ctx.sessions.current();
      return !!current && ctx.layout.state(`${ctx.id}:${TAB}`, current) !== "closed";
    };

    ctx.add(LauncherTiles, (): LauncherTile => ({
      id: TAB,
      title: ctx.t("title"),
      description: ctx.t("description"),
      icon: ICON,
      order: 135,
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
        icon: ICON,
        order: 135,
        run: openPanel,
      };
    });
  },
});
