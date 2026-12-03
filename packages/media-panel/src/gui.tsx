/**
 * Media: a session-scoped panel of the images, videos, audio, files and links
 * that passed through the conversation, beside the conversation.
 *
 * Loaded from disk, not npm: see "plugins" in ~/.config/opencode/opencode.jsonc.
 * The session's messages are read once with the same client call agentbook's
 * panel uses, then split into three tabs that stay newest-first and deduped.
 */

import { createEffect, createMemo, createResource, createSignal, ErrorBoundary, For, on, onCleanup, onMount, Show } from "solid-js";
import { MenuItem, Panel, Plugin, Registry, type IconName, type MountedSession, type PanelTab } from "@opencode/plugin/gui";
import { loadMessages, mediaHash, type Attachment, type AttachmentKind, type LinkItem } from "./collect";
import { Annotator, inlineBase64 } from "./annotate";

/** Replaced at build time by Vite's `define`: the footer's proof of which build loaded. */
declare const __MEDIA_BUILD__: string;

const TAB = "media";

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
const PAGE = 50;
/** The media grid starts smaller: tiles are tall, so ten fill the first screen. */
const MEDIA_PAGE = 10;
/** The list view's rows are short; forty is about a screenful. */
const MEDIA_LIST_PAGE = 40;
/** How many of the newest sessions "All media" reads at once, and how many per round trip. */
const ALL_SESSIONS = 12;
const ALL_BATCH = 4;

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

/**
 * Row variants composed once, at module scope. Written inline as
 * `style={{ ...rowStyle, "grid-template-columns": … }}` the compiler hoists the
 * literal half into the template and then re-applies the spread at runtime,
 * which restores rowStyle's 22px first column and squeezes the row's text into a
 * sliver. An identifier keeps the whole object dynamic and the override last.
 */
const mediaRowStyle = {
  ...rowStyle,
  "grid-template-columns": "34px minmax(0, 1fr)",
  padding: "4px 8px",
} as const;

const linkRowStyle = {
  ...rowStyle,
  "grid-template-columns": "minmax(0, 1fr)",
  padding: "8px 10px",
} as const;

/** A failure report reads like a log: monospace, wraps anywhere, scrolls. */
const reportText = {
  margin: "0",
  "font-size": "12px",
  "line-height": "1.5",
  "white-space": "pre-wrap",
  "overflow-wrap": "anywhere",
  "max-height": "45vh",
  overflow: "auto",
  "font-family": "ui-monospace, SFMono-Regular, Menlo, monospace",
} as const;

/** The footer's build stamp: the fastest answer to "did the reload pick this up?". */
const footerRow = {
  display: "flex",
  "align-items": "baseline",
  gap: "6px",
  padding: "5px 12px",
  "border-top": "1px solid rgba(127,127,127,0.18)",
  color: "rgba(127,127,127,1)",
  opacity: "0.8",
  "font-size": "10.5px",
  "line-height": "1.4",
  "user-select": "none",
} as const;

const mediaThumb = {
  width: "34px",
  height: "34px",
  "border-radius": "7px",
  overflow: "hidden",
  display: "flex",
  "align-items": "center",
  "justify-content": "center",
  background: "rgba(127,127,127,0.12)",
  color: "inherit",
  flex: "none",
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

/** Two lines of URL: domain on its own line, then the path wrapped, never collapsed to nothing. */
const linkPath = {
  ...muted,
  "min-width": "0",
  "font-size": "11.5px",
  "line-height": "1.35",
  "white-space": "normal",
  "overflow-wrap": "anywhere",
  display: "-webkit-box",
  "-webkit-line-clamp": "3",
  "-webkit-box-orient": "vertical",
  overflow: "hidden",
} as const;

const navButton = {
  width: "34px",
  height: "34px",
  flex: "none",
  display: "inline-flex",
  "align-items": "center",
  "justify-content": "center",
  border: "1px solid rgba(255,255,255,0.28)",
  "border-radius": "999px",
  background: "rgba(255,255,255,0.08)",
  color: "#fff",
  "font-size": "18px",
  "line-height": "1",
  cursor: "pointer",
} as const;

const navDisabled = { opacity: "0.35", cursor: "default" } as const;

const pagerButton = {
  width: "28px",
  height: "28px",
  flex: "none",
  display: "inline-flex",
  "align-items": "center",
  "justify-content": "center",
  border: "1px solid rgba(127,127,127,0.35)",
  "border-radius": "999px",
  background: "transparent",
  color: "inherit",
  "font-size": "15px",
  "line-height": "1",
  cursor: "pointer",
} as const;

const lightboxBackdrop = {
  position: "fixed",
  inset: "0",
  "z-index": "1000",
  // The app's dialog layer is `pointer-events: none` and only its own panel opts
  // back in, so plugin content inherits "no clicks": the lightbox must opt in
  // itself or every button inside it is dead.
  "pointer-events": "auto",
  background: "rgba(0,0,0,0.82)",
  display: "flex",
  "align-items": "center",
  "justify-content": "center",
  padding: "24px",
} as const;

const lightboxPanel = {
  width: "min(94vw, 1100px)",
  "max-height": "92vh",
  display: "flex",
  "flex-direction": "column",
  gap: "10px",
  color: "#fff",
  "font-size": "13px",
} as const;

const lightboxTop = { display: "flex", "align-items": "center", gap: "10px", "min-width": "0" } as const;
const lightboxStage = { display: "flex", "align-items": "center", "justify-content": "center", "min-height": "160px", "min-width": "0" } as const;
const lightboxCaption = { display: "grid", gap: "2px", "min-width": "0" } as const;
const lightboxActions = { display: "flex", gap: "8px", "flex-wrap": "wrap", "align-items": "center" } as const;

const lightboxButton = {
  padding: "5px 12px",
  border: "1px solid rgba(255,255,255,0.3)",
  "border-radius": "999px",
  background: "transparent",
  color: "#fff",
  font: "inherit",
  "font-size": "12px",
  cursor: "pointer",
} as const;

const lightboxPrimary = {
  border: "1px solid rgba(120,180,255,0.9)",
  background: "rgba(80,150,255,0.22)",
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

/** The URL Open can use: http(s), or a media: ref served by the session's server. */
function remoteTarget(item: Attachment | undefined, serverUrl: string): string | undefined {
  if (!item) return undefined;
  if (item.url && /^https?:\/\//i.test(item.url)) return item.url;
  const hash = mediaHash(item.url);
  if (hash) return serverUrl.replace(/\/+$/, "") + "/api/experimental/media/" + hash;
  return undefined;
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

/** Where a long scan is: the newest count first, then a bar when there is a total. */
function ProgressBar(props: { label: string; done: number; total?: number }) {
  const percent = () =>
    props.total && props.total > 0
      ? Math.min(100, Math.max(0, Math.round((props.done / props.total) * 100)))
      : undefined;
  return (
    <div style={{ padding: "6px 12px 8px", display: "grid", gap: "4px" }}>
      <div style={{ display: "flex", gap: "8px", "align-items": "baseline", color: "rgba(127,127,127,1)", "font-size": "10.5px" }}>
        <span style={{ "min-width": "0", ...ellipsis }}>{props.label}</span>
        <span style={{ "margin-left": "auto", "white-space": "nowrap" }}>
          {props.total ? `${props.done} / ${props.total}` : props.done}
        </span>
      </div>
      <div style={{ height: "3px", "border-radius": "2px", background: "rgba(127,127,127,0.2)", overflow: "hidden" }}>
        <div
          style={{
            height: "100%",
            width: percent() === undefined ? "30%" : percent() + "%",
            background: "rgba(80,150,255,0.9)",
            transition: "width 120ms linear",
          }}
        />
      </div>
    </div>
  );
}

function MediaTile(props: { item: Attachment; src: string | undefined; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={props.onOpen}
      title={props.item.path ?? props.item.url ?? props.item.name}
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

/** The list view of the media grid: same items, one per row, with a small still. */
function MediaRow(props: { item: Attachment; src: string | undefined; onOpen: () => void }) {
  const meta = () => [typeLabel(props.item), bytesLabel(props.item.size), relative(props.item.createdAt)].filter(Boolean).join(" · ");
  return (
    <button
      type="button"
      onClick={props.onOpen}
      title={props.item.path ?? props.item.url ?? props.item.name}
      style={mediaRowStyle}
    >
      <span style={mediaThumb}>
        <Show
          when={props.item.kind === "image" && props.src}
          fallback={<Glyph name={props.item.kind} size={16} />}
        >
          <img
            src={props.src}
            alt=""
            loading="lazy"
            style={{ width: "100%", height: "100%", "object-fit": "cover", display: "block" }}
          />
        </Show>
      </span>
      <span style={{ display: "grid", gap: "1px", "min-width": "0" }}>
        <span style={ellipsis}>{props.item.name}</span>
        <span style={{ ...muted, "font-size": "11.5px", ...ellipsis }}>{meta()}</span>
      </span>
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
    <button
      type="button"
      onClick={props.onOpen}
      title={props.item.url}
      style={linkRowStyle}
    >
      <span style={{ display: "grid", gap: "3px", "min-width": "0" }}>
        <span style={{ display: "flex", gap: "8px", "align-items": "baseline", "min-width": "0" }}>
          <span style={{ "font-weight": "600", "min-width": "0", ...ellipsis }}>{props.item.domain}</span>
          <span style={{ ...muted, "font-size": "11px", "margin-left": "auto", flex: "none", "white-space": "nowrap" }}>
            {relative(props.item.createdAt)}
          </span>
        </span>
        <span style={linkPath}>{props.item.path}</span>
      </span>
    </button>
  );
}

function MediaPager(props: { page: number; pages: number; total: number; onPrev: () => void; onNext: () => void }) {
  return (
    <div style={{ display: "flex", "justify-content": "center", "align-items": "center", gap: "10px", padding: "12px 0 4px" }}>
      <button
        type="button"
        onClick={props.onPrev}
        disabled={props.page <= 1}
        aria-label="Previous page"
        style={{ ...pagerButton, ...(props.page <= 1 ? navDisabled : {}) }}
      >
        ‹
      </button>
      <span style={{ ...muted, "font-size": "11.5px", "white-space": "nowrap" }}>
        Page {props.page} / {props.pages} · {props.total} total
      </span>
      <button
        type="button"
        onClick={props.onNext}
        disabled={props.page >= props.pages}
        aria-label="Next page"
        style={{ ...pagerButton, ...(props.page >= props.pages ? navDisabled : {}) }}
      >
        ›
      </button>
    </div>
  );
}

function LightboxMedia(props: { item: Attachment; src: string | undefined; onSend?: (text: string, file: File | null) => void }) {
  const [annotating, setAnnotating] = createSignal(false);
  const annotatable = () => !!props.src && (props.item.kind === "image" || props.item.kind === "video");
  return (
    <div style={{ display: "flex", "flex-direction": "column", gap: "10px", "align-items": "center" }}>
      <Show
        when={annotating() && annotatable()}
        fallback={
          <Show
            when={props.src}
            fallback={
              <div
                style={{
                  width: "240px",
                  height: "180px",
                  display: "flex",
                  "align-items": "center",
                  "justify-content": "center",
                  border: "1px solid rgba(255,255,255,0.16)",
                  "border-radius": "10px",
                  color: "rgba(255,255,255,0.6)",
                }}
              >
                <Glyph name={props.item.kind} size={42} />
              </div>
            }
          >
            <Show
              when={props.item.kind === "image"}
              fallback={
                props.item.kind === "video" ? (
                  <video
                    src={props.src}
                    controls
                    autoplay
                    style={{ "max-width": "100%", "max-height": "68vh", "border-radius": "10px" }}
                  />
                ) : (
                  <audio src={props.src} controls autoplay style={{ width: "min(70vw, 460px)" }} />
                )
              }
            >
              <img
                src={props.src}
                alt={props.item.name}
                style={{ "max-width": "100%", "max-height": "68vh", "object-fit": "contain", display: "block", "border-radius": "10px" }}
              />
            </Show>
          </Show>
        }
      >
        <Annotator
          src={props.src!}
          kind={props.item.kind === "video" ? "video" : "image"}
          name={props.item.name}
          onCopy={props.onSend ? (file, text) => props.onSend!(text, file) : undefined}
        />
      </Show>
      <Show when={annotatable()}>
        <button
          type="button"
          onClick={() => setAnnotating(!annotating())}
          style={{
            background: "transparent",
            color: "inherit",
            border: "1px solid rgba(255,255,255,0.2)",
            "border-radius": "8px",
            padding: "6px 12px",
            "font-size": "12px",
            cursor: "pointer",
          }}
        >
          {annotating() ? "Done annotating" : "Annotate"}
        </button>
      </Show>
    </div>
  );
}

function Lightbox(props: {
  items: readonly Attachment[];
  index: number;
  serverUrl: string;
  onClose: () => void;
  onReveal: (item: Attachment) => void;
  onOpen: (item: Attachment) => void;
  onJump: (item: Attachment) => void;
  /** Where an annotated copy goes: into this session, with the comments as the message. */
  onSend?: (text: string, file: File | null) => void;
}) {
  const [index, setIndex] = createSignal(props.index);
  const current = createMemo(() => props.items[index()] ?? props.items[0]);
  const count = () => props.items.length;

  const go = (delta: number) => {
    const total = count();
    if (!total) return;
    setIndex((index() + delta + total) % total);
  };

  onMount(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        props.onClose();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        go(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        go(1);
      }
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });

  const remote = () => remoteTarget(current(), props.serverUrl);
  const inline = () => {
    const item = current();
    return !!item && !item.path && !remote();
  };

  /**
   * A native click listener on the button itself. Solid's JSX handlers are
   * delegated at the document, and inside an app dialog that delegation has been
   * observed to never run, so every control here binds its own listener.
   */
  const press = (label: string, run: () => void) => (el: HTMLButtonElement) => {
    el.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      console.info("[media] lightbox button", label);
      run();
    });
  };

  return (
    <div
      style={lightboxBackdrop}
      ref={(el) => {
        el.addEventListener("click", (event) => {
          console.info("[media] lightbox backdrop click");
          if (event.target === el) props.onClose();
        });
      }}
    >
      <div
        style={lightboxPanel}
        ref={(el) => {
          // Capture phase, so the log says whether an event reached the DOM at
          // all, whatever a dialog host does further up.
          el.addEventListener(
            "click",
            (event) => {
              const target = event.target as HTMLElement | null;
              console.info("[media] lightbox panel click", target?.tagName, (target?.textContent ?? "").slice(0, 30));
            },
            true,
          );
        }}
      >
        <div style={lightboxTop}>
          <button type="button" ref={press("previous", () => go(-1))} aria-label="Previous" style={navButton}>
            ‹
          </button>
          <span style={{ ...muted, color: "rgba(255,255,255,0.75)" }}>
            {index() + 1} / {count()}
          </span>
          <button type="button" ref={press("next", () => go(1))} aria-label="Next" style={navButton}>
            ›
          </button>
          <span style={{ flex: "1" }} />
          <button type="button" ref={press("close", props.onClose)} aria-label="Close" style={navButton}>
            ✕
          </button>
        </div>

        <div style={lightboxStage}>
          <Show when={current()} keyed fallback={<p style={{ ...muted, color: "#fff" }}>No media.</p>}>
            {(item) => <LightboxMedia item={item} src={sourceOf(item, props.serverUrl)} onSend={props.onSend} />}
          </Show>
        </div>

        <Show when={current()}>
          {(item) => (
            <>
              <div style={lightboxCaption}>
                <div style={{ ...ellipsis, "font-weight": "600" }} title={item().path ?? item().url ?? item().name}>
                  {item().name}
                </div>
                <div style={{ ...muted, color: "rgba(255,255,255,0.7)", "font-size": "11.5px" }}>
                  {[typeLabel(item()), bytesLabel(item().size), relative(item().createdAt)].filter(Boolean).join(" · ")}
                </div>
              </div>
              <div style={lightboxActions}>
                <Show when={item().path}>
                  <button
                    type="button"
                    ref={press("reveal", () => props.onReveal(item()))}
                    style={{ ...lightboxButton, ...lightboxPrimary }}
                  >
                    Reveal in Finder
                  </button>
                </Show>
                <Show when={remote()}>
                  <button type="button" ref={press("open", () => props.onOpen(item()))} style={lightboxButton}>
                    Open
                  </button>
                </Show>
                <Show when={item().messageID}>
                  <button
                    type="button"
                    ref={press("jump", () => props.onJump(item()))}
                    style={{ ...lightboxButton, ...(inline() ? lightboxPrimary : {}) }}
                  >
                    Jump to chat
                  </button>
                </Show>
              </div>
            </>
          )}
        </Show>
      </div>
    </div>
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
    /** The timeline anchors each message as message-<id>; this is how the app's own jump scrolls. */
    const timelineScroller = (): HTMLElement | null => {
      // Cached timelines stay mounted while another tab is shown: only the one
      // with a box on screen is the session that was just opened.
      for (const title of document.querySelectorAll<HTMLElement>("[data-session-title]")) {
        if (!title.getClientRects().length) continue;
        let node: HTMLElement | null = title;
        while (node) {
          const overflow = getComputedStyle(node).overflowY;
          if ((overflow === "auto" || overflow === "scroll") && node.scrollHeight > node.clientHeight + 8) return node;
          node = node.parentElement;
        }
      }
      return null;
    };

    /**
     * Opens on the message a hit came from rather than the end of the session.
     * Messages only exist in the DOM once the timeline mounts their page, so
     * when the anchor is missing this walks back through history until it appears.
     */
    const revealMessage = async (sessionID: string, messageID?: string): Promise<void> => {
      if (!messageID) return;
      const anchor = "message-" + messageID;
      // Let the picked tab route before reading its timeline.
      for (let tries = 0; tries < 40; tries++) {
        if (ctx.sessions.current()?.id === sessionID) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const before = timelineScroller()?.scrollTop ?? 0;
      const started = Date.now();
      let height = -1;
      let quiet = 0;
      while (Date.now() - started < 9000) {
        const element = document.getElementById(anchor);
        if (element?.getClientRects().length) {
          element.scrollIntoView({ block: "center", behavior: "smooth" });
          const outline = element.style.outline;
          const offset = element.style.outlineOffset;
          element.style.outline = "2px solid rgba(80, 160, 255, 0.9)";
          element.style.outlineOffset = "4px";
          setTimeout(() => {
            element.style.outline = outline;
            element.style.outlineOffset = offset;
          }, 1800);
          return;
        }
        const scroller = timelineScroller();
        if (!scroller) {
          await new Promise((resolve) => setTimeout(resolve, 150));
          continue;
        }
        if (scroller.scrollTop > 2) {
          scroller.scrollTop = 0;
          height = scroller.scrollHeight;
          quiet = 0;
        } else if (scroller.scrollHeight === height) {
          if (++quiet > 10) break;
        } else {
          height = scroller.scrollHeight;
          quiet = 0;
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      // Not mounted, even after loading back: leave the session where it was.
      const scroller = timelineScroller();
      if (scroller) scroller.scrollTop = before;
    };

    function Body(props: { session: () => MountedSession }) {
      const [tab, setTab] = createSignal<TabId>("media");
      /** Tiles are tall; rows fit many more per screen, so each view pages differently. */
      const [mediaView, setMediaView] = createSignal<"grid" | "list">("grid");
      /**
       * This session's media, or every session's on this server. The wide scan
       * reads the newest page of each session rather than the whole transcript:
       * old messages cost more than they are worth.
       */
      const [scope, setScope] = createSignal<"session" | "all">("session");
      const [mediaPage, setMediaPage] = createSignal(1);
      const [fileLimit, setFileLimit] = createSignal(PAGE);
      const [linkLimit, setLinkLimit] = createSignal(PAGE);
      /**
       * Media keys whose file the workspace file model says is gone. History keeps
       * the message, but pasted uploads and tool output are written to temp
       * directories that get cleaned, so a tile can outlive what it points at.
       */
      const [gone, setGone] = createSignal<ReadonlySet<string>>(new Set<string>());
      /** Where a long read or on-disk check stands, for the progress bar. */
      const [scan, setScan] = createSignal<{ label: string; done: number; total?: number } | undefined>();

      /** The app version, when the host reports one. */
      const appVersion = (): string => {
        try {
          return ctx.app?.version ?? "";
        } catch {
          return "";
        }
      };

      /** `__MEDIA_BUILD__` is an ISO stamp from Vite; show it short and local. */
      const buildStamp = (): string => {
        const at = new Date(__MEDIA_BUILD__);
        if (Number.isNaN(at.getTime())) return __MEDIA_BUILD__;
        return at.toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        });
      };

      // Visible in the app's renderer.log. Reveal runs in the main process, so the
      // only way to see what the panel asked for is to write it down here.
      try {
        console.info("[media] desktop bridge", Boolean(ctx.desktop), ctx.app?.platform, ctx.desktop?.os);
      } catch {
        console.info("[media] desktop bridge unknown");
      }

      /** Newest first, one tile per file, across the sessions the wide scan has read. */
      const [allMedia, setAllMedia] = createSignal<readonly Attachment[]>([]);
      const [allStatus, setAllStatus] = createSignal<{
        scanning: boolean;
        scanned: number;
        total: number;
        error?: string;
      }>({ scanning: false, scanned: 0, total: 0 });
      /** How many of the newest sessions the wide scan reads; "Scan older" grows it. */
      const [allSessions, setAllSessions] = createSignal(ALL_SESSIONS);

      // The app's synced session carries `time.updated`: the cheap last-modified
      // stamp. Reading it here makes the resource re-run when the session changes,
      // and the collector can answer from its cache when nothing has.
      const updatedOf = (session: MountedSession): number | undefined => {
        try {
          const synced = session.server.data;
          if (!synced || synced.session.missing(session.id)) return undefined;
          return synced.session.get(session.id)?.time?.updated;
        } catch {
          return undefined;
        }
      };

      /**
       * How much there is to read. `time.updated` is the cheap stamp, but it is
       * one field of a synced store and can lag a message that already arrived;
       * the loaded message count moves with the transcript itself, so the panel
       * rescans for an attachment even when the stamp has not caught up.
       */
      const messageCountOf = (session: MountedSession): number => {
        try {
          return session.server.data?.session?.message?.list(session.id).length ?? 0;
        } catch {
          return 0;
        }
      };

      const loadOf = (session: MountedSession): string => {
        try {
          const synced = session.server.data;
          if (!synced || synced.session.missing(session.id)) return `${updatedOf(session) ?? 0}:0`;
          const updated = synced.session.get(session.id)?.time?.updated ?? 0;
          return `${updated}:${messageCountOf(session)}`;
        } catch {
          return `${updatedOf(session) ?? 0}:0`;
        }
      };

      let controller: AbortController | undefined;
      let forceNext = false;
      onCleanup(() => controller?.abort());

      const [data, { refetch }] = createResource(
        () => `${props.session().key}\0${loadOf(props.session())}`,
        async () => {
          controller?.abort();
          controller = new AbortController();
          const session = props.session();
          const force = forceNext;
          forceNext = false;
          return loadMessages(session.server.client, session.id, {
            cacheKey: session.key,
            updated: updatedOf(session),
            revision: messageCountOf(session),
            signal: controller.signal,
            force,
            onProgress: ({ messages, done }) => {
              if (done) return;
              setScan({ label: "Reading messages", done: messages });
            },
          });
        },
      );

      createEffect(
        on(
          () => props.session().key,
          () => {
            setMediaPage(1);
            setFileLimit(PAGE);
            setLinkLimit(PAGE);
            setTab("media");
            setGone(new Set<string>());
          },
          { defer: true },
        ),
      );

      /**
       * Whether a path is still on disk. The host checks by listing its directory,
       * on the session's own server, so it works for workspace files and temp
       * uploads alike. Undefined when the file model is not the routed session's:
       * the panel then keeps the item rather than guessing it away.
       */
      const fileExists = async (path: string): Promise<boolean | undefined> => {
        const screen = ctx.screen.current();
        const current = ctx.sessions.current();
        const session = props.session();
        if (!screen || !current || current.id !== session.id || current.server.id !== session.server.id) {
          return undefined;
        }
        try {
          return await screen.file.exists(path);
        } catch {
          return undefined;
        }
      };

      let checkRun = 0;

      /** Re-checks every collected path once the messages load, and hides the ones that are gone. */
      const PRUNE_BATCH = 4;

      /**
       * Asks the host about each path, a few at a time and yielding between
       * batches. Each answer lists a directory on the server, so firing a
       * session's worth at once was enough to stall the whole window.
       */
      const pruneMissing = async (items: readonly Attachment[]) => {
        const paths = [...new Set(items.map((item) => item.path).filter((path): path is string => !!path))];
        if (!paths.length) {
          setScan(undefined);
          return;
        }
        const mine = ++checkRun;
        const checks: (readonly [string, boolean | undefined])[] = [];
        setScan({ label: "Checking files on disk", done: 0, total: paths.length });
        for (let index = 0; index < paths.length; index += PRUNE_BATCH) {
          if (mine !== checkRun) return;
          const batch = paths.slice(index, index + PRUNE_BATCH);
          checks.push(...(await Promise.all(batch.map(async (path) => [path, await fileExists(path)] as const))));
          if (mine !== checkRun) return;
          setScan({
            label: "Checking files on disk",
            done: Math.min(paths.length, index + batch.length),
            total: paths.length,
          });
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        if (mine !== checkRun) return;
        setScan(undefined);
        // Nothing could be checked: leave the grid as it was.
        if (!checks.some(([, present]) => present !== undefined)) return;
        const missing = new Set(checks.filter(([, present]) => present === false).map(([path]) => path));
        setGone(new Set(items.filter((item) => item.path && missing.has(item.path)).map((item) => item.key)));
      };

      createEffect(
        on(
          () => [data(), ctx.screen.current(), ctx.sessions.current()] as const,
          ([collected]) => {
            if (collected) void pruneMissing(collected.media);
            else setScan(undefined);
          },
        ),
      );

      const collected = createMemo(() => data()?.media ?? []);
      const sessionMedia = createMemo(() => {
        const lost = gone();
        return lost.size ? collected().filter((item) => !lost.has(item.key)) : collected();
      });
      const media = createMemo(() => (scope() === "all" ? allMedia() : sessionMedia()));
      const files = createMemo(() => data()?.files ?? []);
      const links = createMemo(() => data()?.links ?? []);
      const mediaStep = () => (mediaView() === "list" ? MEDIA_LIST_PAGE : MEDIA_PAGE);
      const mediaPages = createMemo(() => Math.max(1, Math.ceil(media().length / mediaStep())));
      const mediaShown = createMemo(() => {
        const page = Math.min(mediaPage(), mediaPages());
        const step = mediaStep();
        return media().slice((page - 1) * step, page * step);
      });
      const filesShown = createMemo(() => files().slice(0, fileLimit()));
      const linksShown = createMemo(() => links().slice(0, linkLimit()));

      /** Newest first, one tile per file: the same file named twice is still one file. */
      const mergeMedia = (items: readonly Attachment[]): Attachment[] => {
        const seen = new Set<string>();
        const sorted = [...items].sort((left, right) => right.createdAt - left.createdAt);
        const merged: Attachment[] = [];
        for (const item of sorted) {
          if (seen.has(item.key)) continue;
          seen.add(item.key);
          merged.push(item);
        }
        return merged;
      };

      let allRun = 0;
      let allController: AbortController | undefined;
      onCleanup(() => allController?.abort());

      /**
       * Reads the newest sessions on this server and merges what they carry. One
       * page of each, in small batches, publishing as it goes: the grid fills in
       * rather than waiting on the slowest session.
       */
      const scanAll = async (force: boolean) => {
        const session = props.session();
        allController?.abort();
        const controller = new AbortController();
        allController = controller;
        const mine = ++allRun;
        setAllStatus({ scanning: true, scanned: 0, total: 0 });
        try {
          const response = await session.server.client.session.list(
            { limit: allSessions(), order: "desc" },
            { signal: controller.signal },
          );
          const sessions = Array.isArray(response.data) ? response.data : [];
          const found: Attachment[] = [];
          let scanned = 0;
          const publish = (scanning: boolean) => {
            if (mine !== allRun) return;
            setAllMedia(mergeMedia(found));
            setAllStatus({ scanning, scanned, total: sessions.length });
          };
          publish(true);
          for (let index = 0; index < sessions.length; index += ALL_BATCH) {
            const batch = sessions.slice(index, index + ALL_BATCH);
            const results = await Promise.all(
              batch.map(async (entry) => {
                const collected = await loadMessages(session.server.client, entry.id, {
                  cacheKey: session.server.id + "\n" + entry.id,
                  updated: entry.time?.updated,
                  signal: controller.signal,
                  force,
                  pages: 1,
                });
                return collected.media.map((item) => ({ ...item, sessionID: entry.id }));
              }),
            );
            if (mine !== allRun) return;
            for (const result of results) found.push(...result);
            scanned += batch.length;
            publish(true);
          }
          publish(false);
        } catch (error: unknown) {
          if (controller.signal.aborted || mine !== allRun) return;
          console.error("[media] scan failed", errorText(error));
          setAllStatus((current) => ({ ...current, scanning: false, error: errorText(error) }));
          fail("Couldn't scan sessions", errorText(error), error);
        }
      };

      createEffect(
        on(
          scope,
          (value) => {
            setMediaPage(1);
            if (value === "all") void scanAll(false);
          },
          { defer: true },
        ),
      );

      // Switching sessions stops a scan for the old one; another server's media
      // never lands in this session's panel.
      createEffect(
        on(
          () => props.session().key,
          () => {
            allController?.abort();
            allRun += 1;
            setAllMedia([]);
            setAllSessions(ALL_SESSIONS);
            if (scope() === "all") void scanAll(false);
          },
          { defer: true },
        ),
      );

      // A shrinking media list can leave the page past the end.
      createEffect(() => {
        const pages = mediaPages();
        if (mediaPage() > pages) setMediaPage(pages);
      });

      /**
       * A failure the user can read and keep: a toast that says what happened,
       * with the full report one click away (and copyable), so nothing fails
       * silently. Every error also goes to the renderer log.
       */
      const report = (title: string, detail: string) => {
        console.error("[media]", title, detail);
        ctx.dialogs.open((dialog) => (
          <ctx.ui.Dialog
            title={title}
            size="normal"
            footer={
              <>
                <ctx.ui.Button
                  onClick={() => {
                    void ctx.system.copy(detail);
                    dialog.close();
                  }}
                >
                  Copy
                </ctx.ui.Button>
                <ctx.ui.Button variant="contrast" onClick={() => dialog.close()}>
                  Close
                </ctx.ui.Button>
              </>
            }
          >
            <pre style={reportText}>{detail}</pre>
          </ctx.ui.Dialog>
        ));
      };

      const fail = (title: string, description: string, error?: unknown) => {
        const detail = [description, error ? errorText(error) : ""].filter(Boolean).join("\n");
        console.error("[media]", title, detail);
        ctx.toast.show({
          title,
          description,
          variant: "error",
          actions: [
            { label: "Details", run: () => report(title, detail) },
            { label: "Copy", run: () => void ctx.system.copy(detail) },
          ],
        });
      };

      /** Drops a tile whose file is gone, without waiting for the next check. */
      const forget = (item: Attachment) => {
        setGone((current) => {
          if (current.has(item.key)) return current;
          const next = new Set(current);
          next.add(item.key);
          return next;
        });
      };

      /**
       * Reveals a path in Finder, after checking it is still there: a pruned item
       * is dropped and says why, instead of handing Finder a path it can only
       * ignore. Resolves false when nothing was revealed, so a lightbox can close
       * and let the toast show above the grid rather than behind its backdrop.
       */
      const revealItem = async (item: Attachment, origin: "lightbox" | "panel" = "panel"): Promise<boolean> => {
        console.info("[media] reveal click", origin, item.key, item.path ?? "(no path)");
        if (!item.path) {
          fail("Can't reveal this file", "The message didn't carry a file path.");
          return false;
        }
        const desktop = ctx.desktop;
        if (!desktop) {
          fail("Can't reveal this file", "This build has no Finder reveal (no desktop bridge).");
          return false;
        }
        const path = item.path;
        // The host's reveal is `exists()` then `showItemInFolder`, all in the main
        // process. Ask it to reveal first; only explain a failure afterwards, so an
        // unhelpful file model can never stop a reveal that would have worked.
        console.info("[media] reveal", path, "desktop:", Boolean(desktop));
        try {
          const shown = await desktop.reveal(path);
          console.info("[media] reveal result", shown, path);
          if (shown) return true;
          if ((await fileExists(path)) === false) {
            forget(item);
            fail("That file is gone", "It is no longer at " + path);
            return false;
          }
          fail("Finder couldn't reveal it", path);
          return false;
        } catch (error: unknown) {
          console.error("[media] reveal failed", path, errorText(error));
          fail("Can't reveal this file", errorText(error), error);
          return false;
        }
      };

      const jumpToMessage = (item: Attachment) => {
        if (!item.messageID) return;
        // "All media" mixes sessions: go back to the one the item came from.
        const sessionID = item.sessionID ?? props.session().id;
        ctx.tabs.open({ server: props.session().server.id, id: sessionID }, { focus: true });
        void revealMessage(sessionID, item.messageID);
      };

      const openRemote = (item: Attachment, serverUrl: string) => {
        const target = remoteTarget(item, serverUrl);
        if (target) ctx.system.openExternal(target);
      };

      const openAttachment = (item: Attachment) => {
        if (item.path) {
          void revealItem(item);
          return;
        }
        const target = remoteTarget(item, props.session().server.url);
        if (target) {
          ctx.system.openExternal(target);
          return;
        }
        if (item.messageID) {
          jumpToMessage(item);
          return;
        }
        fail("Can't open this attachment", "It is inline in the message and has no file path to open.");
      };

      /** Inline bytes with nowhere on disk are a chat item: jump there. Everything else previews. */
      const openMedia = (item: Attachment) => {
        if (!item.path && !remoteTarget(item, props.session().server.url) && item.messageID) {
          jumpToMessage(item);
          return;
        }
        openLightbox(item);
      };

      /** Annotations go straight into this session: the comments as text, the marked picture as an inline file. */
      const sendAnnotations = async (text: string, file: File | null) => {
        const session = props.session();
        const files = file
          ? [
              {
                uri: `data:${file.type || "image/png"};base64,${await inlineBase64(file)}`,
                source: { type: "inline" as const },
                name: file.name,
              },
            ]
          : undefined;
        await session.server.client.session.prompt({
          sessionID: session.id,
          text,
          ...(files ? { files } : {}),
        });
      };

      const openLightbox = (item: Attachment) => {
        const items = media();
        if (!items.length) return;
        const start = Math.max(0, items.findIndex((entry) => entry.key === item.key));
        const serverUrl = props.session().server.url;
        ctx.dialogs.open((dialog) => (
          <Lightbox
            items={items}
            index={start}
            serverUrl={serverUrl}
            onSend={(text, file) => void sendAnnotations(text, file)}
            onClose={() => dialog.close()}
            onReveal={(picked) => {
              void revealItem(picked, "lightbox").then((shown) => {
                if (!shown) dialog.close();
              });
            }}
            onOpen={(picked) => openRemote(picked, serverUrl)}
            onJump={(picked) => {
              dialog.close();
              jumpToMessage(picked);
            }}
          />
        ));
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
            <Show when={tab() === "media"}>
              <button
                type="button"
                aria-pressed={mediaView() === "grid"}
                onClick={() => setMediaView("grid")}
                title="Grid view"
                aria-label="Grid view"
                style={{ ...iconButton, ...(mediaView() === "grid" ? tabActive : {}) }}
              >
                ▦
              </button>
              <button
                type="button"
                aria-pressed={mediaView() === "list"}
                onClick={() => setMediaView("list")}
                title="List view"
                aria-label="List view"
                style={{ ...iconButton, ...(mediaView() === "list" ? tabActive : {}) }}
              >
                ☰
              </button>
            </Show>
            <button
              type="button"
              onClick={() => {
                if (scope() === "all") {
                  void scanAll(true);
                  return;
                }
                forceNext = true;
                void refetch();
                // A refresh also asks about the disk: the messages may be unchanged
                // since a file behind them was deleted, which only this can notice.
                void pruneMissing(collected());
              }}
              title="Refresh"
              aria-label="Refresh"
              style={iconButton}
            >
              ↻
            </button>
          </div>

          <Show when={tab() === "media"}>
            <div style={{ display: "flex", "align-items": "center", gap: "4px", padding: "0 10px 8px" }}>
              <button
                type="button"
                aria-pressed={scope() === "session"}
                onClick={() => setScope("session")}
                style={{ ...tabButton, ...(scope() === "session" ? tabActive : {}) }}
              >
                This session
              </button>
              <button
                type="button"
                aria-pressed={scope() === "all"}
                onClick={() => setScope("all")}
                style={{ ...tabButton, ...(scope() === "all" ? tabActive : {}) }}
              >
                All media
              </button>
              <span style={{ flex: "1" }} />
              <Show when={scope() === "all" && allStatus().total > 0}>
                <span style={{ ...muted, "font-size": "11px", "white-space": "nowrap" }}>
                  {allStatus().scanning
                    ? `Scanning ${allStatus().scanned} / ${allStatus().total} sessions…`
                    : `${allStatus().total} sessions`}
                </span>
              </Show>
            </div>
          </Show>

          <Show when={scan()}>
            {(state) => <ProgressBar label={state().label} done={state().done} total={state().total} />}
          </Show>
          <Show when={scope() === "all" && allStatus().scanning}>
            <ProgressBar
              label="Scanning sessions"
              done={allStatus().scanned}
              total={allStatus().total || undefined}
            />
          </Show>

          <div style={{ flex: "1", "min-height": "0", "overflow-y": "auto", padding: "10px" }}>
            <Show when={data.loading}>
              <p style={loadingStyle}>Loading…</p>
            </Show>
            <Show when={data.error && (data.error as Error)?.name !== "AbortError"}>
              <p style={errorStyle}>{errorText(data.error)}</p>
            </Show>

            <Show when={tab() === "media"}>
              <Show when={scope() === "all" || (!data.loading && !data.error)}>
                <Show
                  when={media().length > 0}
                  fallback={
                    <Empty
                      text={
                        scope() === "all"
                          ? allStatus().scanning
                            ? "Scanning sessions…"
                            : "No media in the scanned sessions."
                          : "No images, videos, or audio yet."
                      }
                    />
                  }
                >
                  <Show
                    when={mediaView() === "grid"}
                    fallback={
                      <div style={{ display: "grid", gap: "2px" }}>
                        <For each={mediaShown()}>
                          {(item) => (
                            <MediaRow
                              item={item}
                              src={sourceOf(item, props.session().server.url)}
                              onOpen={() => openMedia(item)}
                            />
                          )}
                        </For>
                      </div>
                    }
                  >
                    <div style={{ display: "grid", "grid-template-columns": "repeat(3, minmax(0, 1fr))", gap: "6px" }}>
                      <For each={mediaShown()}>
                        {(item) => (
                          <MediaTile
                            item={item}
                            src={sourceOf(item, props.session().server.url)}
                            onOpen={() => openMedia(item)}
                          />
                        )}
                      </For>
                    </div>
                  </Show>
                  <MediaPager
                    page={Math.min(mediaPage(), mediaPages())}
                    pages={mediaPages()}
                    total={media().length}
                    onPrev={() => setMediaPage(Math.max(1, mediaPage() - 1))}
                    onNext={() => setMediaPage(Math.min(mediaPages(), mediaPage() + 1))}
                  />
                  <Show when={scope() === "all" && allStatus().error}>
                    <p style={errorStyle}>{allStatus().error}</p>
                  </Show>
                  <Show when={scope() === "all" && !allStatus().scanning && allStatus().total >= allSessions()}>
                    <div style={{ display: "flex", "justify-content": "center", padding: "6px 0 2px" }}>
                      <button
                        type="button"
                        style={moreButton}
                        onClick={() => {
                          setAllSessions(allSessions() + ALL_SESSIONS);
                          void scanAll(false);
                        }}
                      >
                        Scan older sessions
                      </button>
                    </div>
                  </Show>
                </Show>
              </Show>
            </Show>

            <Show when={!data.loading && !data.error}>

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

          <div style={footerRow} title={`build ${__MEDIA_BUILD__}`}>
            <span style={{ "min-width": "0", ...ellipsis }}>media panel</span>
            <span style={{ flex: "1" }} />
            <Show when={appVersion()}>
              {(version) => <span>app {version()}</span>}
            </Show>
            <span>·</span>
            <span style={{ "white-space": "nowrap" }}>build {buildStamp()}</span>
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
      width: 400,
      mobile: {
        get title() {
          return ctx.t("title");
        },
        order: 125,
        kind: "menu",
        icon: "photo",
      },
      list: (input) => (input.open.includes(TAB) ? [tab] : []),
      render: (input) => (
        <ErrorBoundary
          fallback={(error) => (
            <div style={{ padding: "12px", "font-size": "12.5px", color: "rgba(220,80,60,1)", "white-space": "pre-wrap" }}>
              <div style={{ "font-weight": "600", "margin-bottom": "6px" }}>The media panel hit an error</div>
              <div>{errorText(error)}</div>
            </div>
          )}
        >
          <Body session={() => input.session} />
        </ErrorBoundary>
      ),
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
      icon: "photo",
      order: 125,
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
        icon: "photo",
        order: 125,
        run: openPanel,
      };
    });
  },
});
