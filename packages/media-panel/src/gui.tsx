/**
 * Media: a session-scoped panel of the images, videos, audio, files and links
 * that passed through the conversation, beside the conversation.
 *
 * Loaded from disk, not npm: see "plugins" in ~/.config/opencode/opencode.jsonc.
 * The session's messages are read once with the same client call agentbook's
 * panel uses, then split into three tabs that stay newest-first and deduped.
 */

import { createEffect, createMemo, createResource, createSignal, For, on, Show } from "solid-js";
import { MenuItem, Panel, Plugin, type MountedSession, type PanelTab } from "@opencode/plugin/gui";
import { loadMessages, mediaHash, type Attachment, type AttachmentKind, type LinkItem } from "./collect";

const TAB = "media";
const PAGE = 50;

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

const tabButton = {
  padding: "3px 8px",
  border: "1px solid transparent",
  "border-radius": "999px",
  background: "transparent",
  color: "inherit",
  font: "inherit",
  "font-size": "12.5px",
  cursor: "pointer",
} as const;

const tabActive = {
  background: "rgba(127,127,127,0.16)",
  "border-color": "rgba(127,127,127,0.24)",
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

const rowStyle = {
  display: "grid",
  "grid-template-columns": "22px minmax(0, 1fr)",
  gap: "9px",
  "align-items": "center",
  width: "100%",
  padding: "7px 8px",
  border: "1px solid transparent",
  "border-radius": "8px",
  background: "transparent",
  color: "inherit",
  font: "inherit",
  cursor: "pointer",
  "text-align": "left",
} as const;

const tileCaption = {
  position: "absolute",
  left: "0",
  right: "0",
  bottom: "0",
  padding: "16px 6px 5px",
  background: "linear-gradient(to top, rgba(0,0,0,0.62), rgba(0,0,0,0))",
  color: "#fff",
  "font-size": "10.5px",
  "line-height": "1.3",
  "white-space": "nowrap",
  overflow: "hidden",
  "text-overflow": "ellipsis",
  "pointer-events": "none",
} as const;

const tileFallback = {
  position: "absolute",
  inset: "0",
  display: "flex",
  "flex-direction": "column",
  "align-items": "center",
  "justify-content": "center",
  gap: "6px",
  color: "rgba(127,127,127,1)",
} as const;

const playBadge = {
  position: "absolute",
  top: "7px",
  right: "7px",
  width: "20px",
  height: "20px",
  display: "flex",
  "align-items": "center",
  "justify-content": "center",
  "border-radius": "999px",
  background: "rgba(0,0,0,0.55)",
  color: "#fff",
  "font-size": "10px",
  "line-height": "1",
  "pointer-events": "none",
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

type TabId = "media" | "files" | "links";
type GlyphName = AttachmentKind | "link" | "archive" | "code";

function bytesLabel(size: number | undefined): string {
  if (!size || size <= 0) return "";
  if (size < 1024) return size + " B";
  const units = ["KB", "MB", "GB", "TB"];
  let value = size / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return (value >= 10 ? value.toFixed(0) : value.toFixed(1)) + " " + units[unit];
}

function relative(at: number): string {
  if (!at) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - at) / 1000));
  if (seconds < 45) return "just now";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m ago";
  if (seconds < 86400) return Math.floor(seconds / 3600) + "h ago";
  if (seconds < 604800) return Math.floor(seconds / 86400) + "d ago";
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : "";
}

function typeLabel(item: Attachment): string {
  if (item.kind === "image") return "Image";
  if (item.kind === "video") return "Video";
  if (item.kind === "audio") return "Audio";
  const ext = extensionOf(item.name);
  return ext ? ext.toUpperCase() : "File";
}

function glyphFor(item: Attachment): GlyphName {
  if (item.kind !== "file") return item.kind;
  const ext = extensionOf(item.name);
  if (["zip", "tar", "gz", "tgz", "rar", "7z", "bz2", "xz"].includes(ext)) return "archive";
  if (
    ["js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rb", "go", "rs", "sh", "bash", "zsh", "json", "html", "css", "scss", "xml", "yml", "yaml", "toml", "md", "txt", "sql", "java", "c", "h", "cpp"].includes(ext)
  ) {
    return "code";
  }
  return "file";
}

function sourceOf(item: Attachment, serverUrl: string): string | undefined {
  if (item.src) return item.src;
  const hash = mediaHash(item.url);
  if (hash) return serverUrl.replace(/\/+$/, "") + "/api/experimental/media/" + hash;
  return item.url;
}

function filePathOf(url: string): string | undefined {
  try {
    return decodeURIComponent(new URL(url).pathname);
  } catch {
    return undefined;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A small line drawing for each kind: image, film, note, page, box, code, link. */
function Glyph(props: { name: GlyphName; size?: number }) {
  const size = () => props.size ?? 18;
  return (
    <svg
      viewBox="0 0 16 16"
      width={size()}
      height={size()}
      fill="none"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
      stroke-linejoin="round"
      style={{ flex: "none", opacity: "0.75" }}
      aria-hidden="true"
    >
      {props.name === "image" ? (
        <>
          <rect x="2" y="3" width="12" height="10" rx="1.5" />
          <circle cx="5.5" cy="6.5" r="1" />
          <path d="M3 11l3-3 2.5 2.5L10.5 8l2.5 3" />
        </>
      ) : props.name === "video" ? (
        <>
          <rect x="2" y="3.5" width="9.5" height="9" rx="1.5" />
          <path d="M11.5 7l2.5-1.5v5L11.5 9" />
        </>
      ) : props.name === "audio" ? (
        <>
          <path d="M6 12V5l5-1v7" />
          <circle cx="4.5" cy="12" r="1.5" />
          <circle cx="9.5" cy="11" r="1.5" />
        </>
      ) : props.name === "link" ? (
        <>
          <path d="M6.5 9.5l3-3" />
          <path d="M7 5l1.2-1.2a2.4 2.4 0 013.4 3.4L10.4 8.4" />
          <path d="M9 11l-1.2 1.2a2.4 2.4 0 01-3.4-3.4L5.6 7.6" />
        </>
      ) : props.name === "archive" ? (
        <>
          <path d="M2.5 5.25h11v8h-11z" />
          <path d="M2.5 5.25L4 2.75h8l1.5 2.5M6.5 8h3" />
        </>
      ) : props.name === "code" ? (
        <>
          <path d="M5.5 4.5L2.5 8l3 3.5M10.5 4.5L13.5 8l-3 3.5" />
        </>
      ) : (
        <>
          <path d="M4 2.25h5.5L12 4.75v9H4z" />
          <path d="M9.5 2.25v2.5H12" />
          <path d="M5.75 7h4.5M5.75 9.25h4.5M5.75 11.5h3" />
        </>
      )}
    </svg>
  );
}

function Empty(props: { text: string }) {
  return <p style={{ margin: "18px 6px", ...muted, "font-size": "12.5px" }}>{props.text}</p>;
}

function ShowMore(props: { total: number; shown: number; onClick: () => void }) {
  return (
    <div style={{ display: "flex", "justify-content": "center", "align-items": "center", gap: "8px", padding: "12px 0 4px" }}>
      <button type="button" onClick={props.onClick} style={moreButton}>
        Show all {props.total}
      </button>
      <span style={{ ...muted, "font-size": "11.5px" }}>
        {props.shown} of {props.total}
      </span>
    </div>
  );
}

function MediaTile(props: { item: Attachment; src: string | undefined; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={props.onOpen}
      title={props.item.name + " · " + typeLabel(props.item)}
      style={{
        position: "relative",
        display: "block",
        width: "100%",
        "aspect-ratio": "1",
        padding: "0",
        border: "1px solid rgba(127,127,127,0.22)",
        "border-radius": "10px",
        overflow: "hidden",
        background: "rgba(127,127,127,0.10)",
        color: "inherit",
        cursor: "pointer",
      }}
    >
      <Show
        when={props.item.kind === "image" && props.src}
        fallback={
          <div style={tileFallback}>
            <Glyph name={props.item.kind} size={26} />
            <span style={{ "font-size": "10px" }}>{typeLabel(props.item)}</span>
          </div>
        }
      >
        <img
          src={props.src}
          alt={props.item.name}
          loading="lazy"
          style={{ width: "100%", height: "100%", "object-fit": "cover", display: "block" }}
        />
      </Show>
      <Show when={props.item.kind !== "image"}>
        <span style={playBadge}>{props.item.kind === "audio" ? "♪" : "▶"}</span>
      </Show>
      <span style={tileCaption}>{props.item.name}</span>
    </button>
  );
}

function FileRow(props: { item: Attachment; onOpen: () => void }) {
  const meta = () => [typeLabel(props.item), bytesLabel(props.item.size), relative(props.item.createdAt)].filter(Boolean).join(" · ");
  return (
    <button
      type="button"
      onClick={props.onOpen}
      title={props.item.path ?? props.item.url ?? props.item.name}
      style={rowStyle}
    >
      <Glyph name={glyphFor(props.item)} />
      <span style={{ display: "grid", gap: "1px", "min-width": "0" }}>
        <span style={ellipsis}>{props.item.name}</span>
        <span style={{ ...muted, "font-size": "11.5px", ...ellipsis }}>{meta()}</span>
      </span>
    </button>
  );
}

function LinkRow(props: { item: LinkItem; onOpen: () => void }) {
  return (
    <button type="button" onClick={props.onOpen} title={props.item.url} style={{ ...rowStyle, "grid-template-columns": "minmax(0, 1fr)" }}>
      <span style={{ display: "grid", gap: "1px", "min-width": "0" }}>
        <span style={{ display: "flex", gap: "8px", "align-items": "baseline", "min-width": "0" }}>
          <span style={{ "font-weight": "600", ...ellipsis }}>{props.item.domain}</span>
          <span style={{ ...muted, "font-size": "11px", "margin-left": "auto", flex: "none" }}>{relative(props.item.createdAt)}</span>
        </span>
        <span style={{ ...muted, "font-size": "11.5px", ...ellipsis }}>{props.item.path}</span>
      </span>
    </button>
  );
}

export default Plugin.define({
  i18n: {
    en: {
      title: "Media",
      description: "Images, files and links from this session",
    },
  },
  setup(ctx) {
    function Body(props: { session: () => MountedSession }) {
      const [tab, setTab] = createSignal<TabId>("media");
      const [mediaLimit, setMediaLimit] = createSignal(PAGE);
      const [fileLimit, setFileLimit] = createSignal(PAGE);
      const [linkLimit, setLinkLimit] = createSignal(PAGE);

      const [data, { refetch }] = createResource(
        () => props.session().key,
        async () => {
          const session = props.session();
          return loadMessages(session.server.client, session.id);
        },
      );

      createEffect(
        on(
          () => props.session().key,
          () => {
            setMediaLimit(PAGE);
            setFileLimit(PAGE);
            setLinkLimit(PAGE);
            setTab("media");
          },
          { defer: true },
        ),
      );

      const media = createMemo(() => data()?.media ?? []);
      const files = createMemo(() => data()?.files ?? []);
      const links = createMemo(() => data()?.links ?? []);
      const mediaShown = createMemo(() => media().slice(0, mediaLimit()));
      const filesShown = createMemo(() => files().slice(0, fileLimit()));
      const linksShown = createMemo(() => links().slice(0, linkLimit()));

      const fail = (description: string) => {
        ctx.toast.show({ title: "Can't open this attachment", description, variant: "error" });
      };

      const openAttachment = (item: Attachment) => {
        const session = props.session();
        if (item.path) {
          if (ctx.desktop) {
            void ctx.desktop.launch(item.path).catch((error: unknown) => fail(errorText(error)));
            return;
          }
          fail("This build has no desktop file opener.");
          return;
        }

        const target = item.url;
        if (!target) {
          fail("The message didn't carry a path or URL.");
          return;
        }
        if (/^https?:\/\//i.test(target)) {
          ctx.system.openExternal(target);
          return;
        }
        if (target.startsWith("file://")) {
          const path = filePathOf(target);
          if (path && ctx.desktop) {
            void ctx.desktop.launch(path).catch((error: unknown) => fail(errorText(error)));
            return;
          }
          fail("This build has no desktop file opener.");
          return;
        }
        const hash = mediaHash(target);
        if (hash) {
          ctx.system.openExternal(session.server.url.replace(/\/+$/, "") + "/api/experimental/media/" + hash);
          return;
        }
        if (target.startsWith("data:")) {
          fail("It is inline in the message and has no file path to open.");
          return;
        }
        fail("The attachment has no openable location.");
      };

      const tabs: { id: TabId; label: string; count: () => number }[] = [
        { id: "media", label: "Media", count: () => media().length },
        { id: "files", label: "Files", count: () => files().length },
        { id: "links", label: "Links", count: () => links().length },
      ];

      return (
        <div style={{ display: "flex", "flex-direction": "column", height: "100%", "min-height": "0", "font-size": "13px", "line-height": "1.45" }}>
          <div style={{ display: "flex", "align-items": "center", gap: "4px", padding: "9px 10px", "border-bottom": "1px solid rgba(127,127,127,0.22)", "flex-wrap": "wrap" }}>
            <For each={tabs}>
              {(entry, index) => (
                <>
                  <Show when={index() > 0}>
                    <span style={{ ...muted, "font-size": "11px" }}>·</span>
                  </Show>
                  <button
                    type="button"
                    aria-pressed={tab() === entry.id}
                    onClick={() => setTab(entry.id)}
                    style={{ ...tabButton, ...(tab() === entry.id ? tabActive : {}) }}
                  >
                    {entry.label} <span style={{ opacity: "0.55" }}>{entry.count()}</span>
                  </button>
                </>
              )}
            </For>
            <span style={{ flex: "1" }} />
            <button type="button" onClick={() => void refetch()} title="Refresh" aria-label="Refresh" style={iconButton}>
              ↻
            </button>
          </div>

          <div style={{ flex: "1", "min-height": "0", "overflow-y": "auto", padding: "10px" }}>
            <Show when={data.loading}>
              <p style={loadingStyle}>Loading…</p>
            </Show>
            <Show when={data.error}>
              <p style={errorStyle}>{errorText(data.error)}</p>
            </Show>

            <Show when={!data.loading && !data.error}>
              <Show when={tab() === "media"}>
                <Show when={media().length > 0} fallback={<Empty text="No images, videos, or audio yet." />}>
                  <div style={{ display: "grid", "grid-template-columns": "repeat(3, minmax(0, 1fr))", gap: "6px" }}>
                    <For each={mediaShown()}>
                      {(item) => (
                        <MediaTile
                          item={item}
                          src={sourceOf(item, props.session().server.url)}
                          onOpen={() => openAttachment(item)}
                        />
                      )}
                    </For>
                  </div>
                  <Show when={media().length > mediaLimit()}>
                    <ShowMore total={media().length} shown={mediaLimit()} onClick={() => setMediaLimit(mediaLimit() + PAGE)} />
                  </Show>
                </Show>
              </Show>

              <Show when={tab() === "files"}>
                <Show when={files().length > 0} fallback={<Empty text="No files yet." />}>
                  <div style={{ display: "grid", gap: "2px" }}>
                    <For each={filesShown()}>
                      {(item) => <FileRow item={item} onOpen={() => openAttachment(item)} />}
                    </For>
                  </div>
                  <Show when={files().length > fileLimit()}>
                    <ShowMore total={files().length} shown={fileLimit()} onClick={() => setFileLimit(fileLimit() + PAGE)} />
                  </Show>
                </Show>
              </Show>

              <Show when={tab() === "links"}>
                <Show when={links().length > 0} fallback={<Empty text="No links yet." />}>
                  <div style={{ display: "grid", gap: "2px" }}>
                    <For each={linksShown()}>
                      {(item) => <LinkRow item={item} onOpen={() => ctx.system.openExternal(item.url)} />}
                    </For>
                  </div>
                  <Show when={links().length > linkLimit()}>
                    <ShowMore total={links().length} shown={linkLimit()} onClick={() => setLinkLimit(linkLimit() + PAGE)} />
                  </Show>
                </Show>
              </Show>
            </Show>

            <Show when={data()?.truncated}>
              <p style={{ ...muted, margin: "10px 6px 0", "font-size": "11.5px" }}>Older messages weren't read.</p>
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
        order: 25,
        kind: "menu",
        icon: "photo",
      },
      list: (input) => (input.open.includes(TAB) ? [tab] : []),
      render: (input) => <Body session={() => input.session} />,
    });

    ctx.add(MenuItem, {
      menu: "session.panel",
      id: "open",
      title: ctx.t("title"),
      description: ctx.t("description"),
      icon: "photo",
      order: 25,
      run: () => {
        const current = ctx.sessions.current();
        if (!current) return;
        ctx.layout.open(ctx.id + ":" + TAB, current, { tab: "select" });
      },
    });
  },
});
