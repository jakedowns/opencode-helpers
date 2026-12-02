// Annotate a picture in the media panel: click a spot, say what about it, and get a copy with
// numbered marks drawn on it plus the comments as text — the same shape agentbook's thread viewer
// uses (web/components/thread/viewer-marks.tsx), cut down to what a read-only browser needs.
//
// Video: pause on a frame, "Annotate this frame" bakes it to a PNG and annotates that, with the
// timestamp in the text so the other end knows which frame. Still images annotate directly.
//
// Output is the clipboard (image + text). The panel has no composer of its own, so pasting into the
// conversation is the delivery step; when a send path exists, it takes this one callback.

import { For, Show, createSignal } from "solid-js";

export interface Pin {
  x: number; // 0..1 across the picture
  y: number;
  text: string;
}

const MARK = "#6a4fd1";
const EDGE = "rgba(18, 24, 33, 0.55)";

/** The picture with its marks drawn on it, as a PNG. Null when the canvas can't read the bytes. */
export async function markedCopy(img: HTMLImageElement, pins: Pin[], name: string): Promise<File | null> {
  if (!img) return null;
  if (!img.complete) await img.decode().catch(() => {});
  const w0 = img.naturalWidth || img.width;
  const h0 = img.naturalHeight || img.height;
  if (!w0 || !h0) return null;
  // Big enough to read, small enough to paste: the thread viewer uses the same 2400 cap.
  const k = Math.min(1, 2400 / Math.max(w0, h0));
  const [w, h] = [Math.round(w0 * k), Math.round(h0 * k)];
  const c = Object.assign(document.createElement("canvas"), { width: w, height: h });
  const g = c.getContext("2d");
  if (!g) return null;
  g.drawImage(img, 0, 0, w, h);
  const r = Math.max(12, Math.min(30, Math.round(Math.min(w, h) * 0.026)));
  pins.forEach((p, i) => {
    const [x, y] = [p.x * w, p.y * h];
    g.save();
    g.shadowColor = "rgba(18, 24, 33, 0.35)";
    g.shadowBlur = r * 0.5;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fillStyle = MARK;
    g.fill();
    g.restore();
    g.lineWidth = Math.max(2, r * 0.16);
    g.strokeStyle = "#fff";
    g.stroke();
    // A dark edge outside the white one, so a mark shows on white and on violet alike.
    g.beginPath();
    g.arc(x, y, r + g.lineWidth / 2 + 0.75, 0, Math.PI * 2);
    g.lineWidth = 1.5;
    g.strokeStyle = EDGE;
    g.stroke();
    g.fillStyle = "#fff";
    g.font = `700 ${Math.round(r * (i >= 9 ? 0.95 : 1.1))}px ${getComputedStyle(document.body).fontFamily}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(String(i + 1), x, y + r * 0.04);
  });
  try {
    const blob = await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("no bytes"))), "image/png"));
    const base = String(name).replace(/\.[^.]+$/, "").replace(/[^\w.-]+/g, "-").slice(0, 60) || "picture";
    return new File([blob], `marked-${base}.png`, { type: "image/png" });
  } catch {
    return null; // a picture from another origin: the canvas won't hand over its bytes
  }
}

/** A file's bytes as base64, for a prompt attachment (source: "inline"). */
export async function inlineBase64(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

const clock = (s: number) => {
  const m = Math.floor(s / 60);
  const rest = Math.floor(s % 60);
  return `${m}:${String(rest).padStart(2, "0")}`;
};

/** The comments as text: where each is, what it says. */
export function annotationsText(name: string, pins: Pin[], at?: number): string {
  const where = at != null ? ` (frame at ${clock(at)})` : "";
  const lines = pins.map((p, i) => `${i + 1}. (${Math.round(p.x * 100)}%, ${Math.round(p.y * 100)}%) ${p.text.trim()}`);
  return `Annotations on ${name}${where}:\n${lines.join("\n")}`;
}

async function copyOut(file: File | null, text: string): Promise<"both" | "text" | "none"> {
  let image = false;
  if (file && "clipboard" in navigator && "write" in navigator.clipboard) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": file })]);
      image = true;
    } catch {
      image = false;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    return image ? "both" : "none";
  }
  return image ? "both" : "text";
}

/**
 * The annotator: the picture (or a captured video frame) with its marks, a comment box for the open
 * one, and a bar with the comments, Clear and Copy.
 */
export function Annotator(props: {
  src: string;
  kind: "image" | "video";
  name: string;
  /** Where a marked copy goes. Defaults to the clipboard. */
  onCopy?: (file: File | null, text: string) => void;
}) {
  const [pins, setPins] = createSignal<Pin[]>([]);
  const [open, setOpen] = createSignal<number | null>(null);
  const [frame, setFrame] = createSignal<string | null>(null); // the captured video frame, as a data URL
  const [at, setAt] = createSignal<number | undefined>(undefined);
  const [note, setNote] = createSignal("");
  let media: HTMLImageElement | undefined;
  let player: HTMLVideoElement | undefined;

  const said = () => pins().filter((p) => p.text.trim());
  const picture = () => (props.kind === "video" ? frame() : props.src);
  const full = () => props.name;

  const add = (event: MouseEvent & { currentTarget: HTMLImageElement }) => {
    if (open() != null && !pins()[open()!]?.text.trim()) {
      // A mark you wrote nothing on goes when you place the next one.
      setPins((ps) => ps.filter((_, i) => i !== open()));
    }
    const r = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - r.left) / r.width;
    const y = (event.clientY - r.top) / r.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return;
    setPins((ps) => [...ps, { x, y, text: "" }]);
    setOpen(pins().length - 1);
  };

  const capture = () => {
    const v = player;
    if (!v) return;
    const w = v.videoWidth;
    const h = v.videoHeight;
    if (!w || !h) return;
    const c = Object.assign(document.createElement("canvas"), { width: w, height: h });
    c.getContext("2d")?.drawImage(v, 0, 0, w, h);
    try {
      setFrame(c.toDataURL("image/png"));
      setAt(v.currentTime);
      v.pause();
    } catch {
      setNote("Couldn't read this video's frames (another origin).");
    }
  };

  const copy = async () => {
    const only = said();
    if (!only.length) return;
    const file = media ? await markedCopy(media, only, props.kind === "video" && at() != null ? `${only.length}-frames-${Math.round(at()!)}` : full()) : null;
    const text = annotationsText(full(), only, at());
    if (props.onCopy) return props.onCopy(file, text);
    const how = await copyOut(file, text);
    setNote(
      how === "both"
        ? `Copied ${only.length === 1 ? "the mark" : `${only.length} marks`} and the comments.`
        : how === "text"
          ? "Copied the comments. The picture couldn't go to the clipboard."
          : "Couldn't reach the clipboard.",
    );
  };

  return (
    <div style={{ display: "flex", "flex-direction": "column", gap: "10px", "align-items": "stretch" }}>
      <Show
        when={picture()}
        fallback={
          <div style={{ display: "flex", "flex-direction": "column", gap: "8px", "align-items": "center" }}>
            <video
              ref={player}
              src={props.src}
              controls
              autoplay
              style={{ "max-width": "100%", "max-height": "68vh", "border-radius": "10px" }}
            />
            <button type="button" onClick={capture} style={button}>
              Annotate this frame
            </button>
            <p style={hint}>Pause where it matters, then annotate the frame you're looking at.</p>
          </div>
        }
      >
        <div style={{ position: "relative", display: "inline-block", "max-width": "100%" }}>
          <img
            ref={media}
            src={picture()!}
            alt={full()}
            draggable={false}
            onClick={add}
            style={{
              "max-width": "100%",
              "max-height": "68vh",
              "object-fit": "contain",
              display: "block",
              "border-radius": "10px",
              cursor: "crosshair",
            }}
          />
          <For each={pins()}>
            {(p, i) => (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpen(open() === i() ? null : i());
                }}
                style={{
                  position: "absolute",
                  left: `${(p.x * 100).toFixed(3)}%`,
                  top: `${(p.y * 100).toFixed(3)}%`,
                  transform: "translate(-50%, -50%)",
                  width: "24px",
                  height: "24px",
                  "border-radius": "50%",
                  border: "2px solid #fff",
                  background: MARK,
                  color: "#fff",
                  "font-weight": 700,
                  "font-size": "12px",
                  "line-height": "20px",
                  padding: 0,
                  cursor: "pointer",
                  "box-shadow": `0 0 0 1.5px ${EDGE}, 0 2px 6px rgba(18,24,33,0.35)`,
                }}
                aria-label={`Mark ${i() + 1}`}
              >
                {i() + 1}
              </button>
            )}
          </For>
          <Show when={open() != null && pins()[open()!]}>
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                position: "absolute",
                left: "12px",
                bottom: "12px",
                right: "12px",
                background: "rgba(20,22,28,0.96)",
                border: "1px solid rgba(255,255,255,0.16)",
                "border-radius": "10px",
                padding: "8px",
                display: "flex",
                gap: "8px",
                "align-items": "flex-end",
              }}
            >
              <textarea
                rows={2}
                autofocus
                placeholder="What about this spot?"
                value={pins()[open()!].text}
                onInput={(e) => {
                  const v = e.currentTarget.value;
                  setPins((ps) => ps.map((p, i) => (i === open() ? { ...p, text: v } : p)));
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    setOpen(null);
                  }
                }}
                style={{ flex: 1, resize: "vertical", "min-height": "42px", background: "transparent", color: "inherit", border: "1px solid rgba(255,255,255,0.16)", "border-radius": "8px", padding: "6px 8px" }}
              />
              <button
                type="button"
                onClick={() => {
                  setPins((ps) => ps.filter((_, i) => i !== open()));
                  setOpen(null);
                }}
                style={button}
              >
                Remove
              </button>
            </div>
          </Show>
        </div>
      </Show>

      <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap", "align-items": "center" }}>
        <Show
          when={said().length}
          fallback={<p style={hint}>{picture() ? "Click anywhere on the picture to comment on that spot." : ""}</p>}
        >
          <For each={pins()}>
            {(p, i) => (
              <button
                type="button"
                onClick={() => setOpen(i())}
                style={{
                  ...button,
                  "max-width": "220px",
                  overflow: "hidden",
                  "text-overflow": "ellipsis",
                  "white-space": "nowrap",
                  "border-color": open() === i() ? MARK : "rgba(255,255,255,0.16)",
                }}
                title={p.text}
              >
                <b>{i() + 1}</b> {p.text.trim() || "Say something…"}
              </button>
            )}
          </For>
          <button type="button" onClick={() => { setPins([]); setOpen(null); }} style={button}>
            Clear
          </button>
          <button type="button" onClick={copy} style={{ ...button, "border-color": MARK }}>
            Copy {said().length === 1 ? "the mark" : `${said().length} marks`}
          </button>
        </Show>
      </div>
      <Show when={note()}>
        <p style={hint}>{note()}</p>
      </Show>
      <Show when={props.kind === "video" && frame()}>
        <button type="button" onClick={() => { setFrame(null); setAt(undefined); setPins([]); setOpen(null); }} style={button}>
          Back to the video
        </button>
      </Show>
    </div>
  );
}

const button: Record<string, string | number> = {
  background: "transparent",
  color: "inherit",
  border: "1px solid rgba(255,255,255,0.16)",
  "border-radius": "8px",
  padding: "6px 10px",
  "font-size": "12px",
  cursor: "pointer",
};

const hint: Record<string, string | number> = {
  margin: 0,
  color: "rgba(255,255,255,0.55)",
  "font-size": "12px",
};
