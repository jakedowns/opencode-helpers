/**
 * The Field: one canvas, three demos.
 *
 * Blocks runs the falling-E simulation from the Luau bench, Bevel lights a
 * grid of tiles from the pointer, and Cube spins a transparent cube. All three
 * draw straight into a 2D context from a single animation frame loop; the
 * component's signals move on a click, plus the fps meter once a second — never
 * per frame.
 */

import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { createBlocks } from "./field-sim/physics";
import { createBevel, createCube } from "./field-sim/stages";
import { resolvePalette, type Palette } from "./field-sim/theme";

const WIDTH = 320;
const HEIGHT = 200;

type Mode = "blocks" | "bevel" | "cube";

const MODES: ReadonlyArray<{ id: Mode; label: string }> = [
  { id: "blocks", label: "Blocks" },
  { id: "bevel", label: "Bevel" },
  { id: "cube", label: "Cube" },
];

const muted = { color: "rgba(127,127,127,1)", opacity: "0.9" } as const;

const row = { display: "flex", gap: "6px", "flex-wrap": "wrap", "align-items": "center" } as const;

const sectionTitle = {
  display: "flex",
  "align-items": "baseline",
  gap: "6px",
  padding: "0 2px 6px",
  "font-size": "11px",
  "letter-spacing": "0.08em",
  "text-transform": "uppercase",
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

const chip = {
  ...button,
  padding: "3px 9px",
  "border-radius": "999px",
  "font-size": "11px",
} as const;

/** The bevel dials: muted track and thumb, small enough to sit under the field. */
const slider = {
  display: "block",
  width: "100%",
  height: "16px",
  "accent-color": "rgba(127,127,127,0.85)",
  cursor: "pointer",
} as const;

/** Used for the first frame or two, before the element reports the app's colours. */
const initialPalette: Palette = {
  ink: [212, 212, 212],
  accent: [90, 160, 240],
  surface: [44, 46, 50],
  lift: [150, 152, 156],
};

export function Field() {
  const [mode, setMode] = createSignal<Mode>("blocks");
  const [paused, setPaused] = createSignal(false);
  const [loose, setLoose] = createSignal(0);
  const [note, setNote] = createSignal<string>();
  const [lightSize, setLightSize] = createSignal(0.45);
  const [falloff, setFalloff] = createSignal(0.5);
  const [bevelDepth, setBevelDepth] = createSignal(0.5);
  const [meter, setMeter] = createSignal("-- fps · paint -- ms");

  const blocks = createBlocks(WIDTH, HEIGHT);
  const bevel = createBevel(WIDTH, HEIGHT);
  const cube = createCube(WIDTH, HEIGHT);

  const applyBevel = () => {
    bevel.configure({ lightSize: lightSize(), falloff: falloff(), bevel: bevelDepth() });
  };
  applyBevel();

  let canvas: HTMLCanvasElement | undefined;
  let dragging = false;
  let frame = 0;
  let live = true;
  let palette: Palette = initialPalette;

  onCleanup(() => {
    live = false;
    cancelAnimationFrame(frame);
  });

  onMount(() => {
    const element = canvas;
    if (!element) return;
    const context = element.getContext("2d");
    if (!context) return;

    const refresh = () => {
      palette = resolvePalette(element);
    };
    refresh();

    const scheme =
      typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : undefined;
    const onScheme = () => refresh();
    const onFocus = () => refresh();
    scheme?.addEventListener("change", onScheme);
    window.addEventListener("focus", onFocus);

    let last = performance.now();
    let frames = 0;
    let meterStart = performance.now();
    let paintMs = 0;
    const draw = (now: number) => {
      if (!live) return;
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;

      // Backing store follows the display; the CSS box stays 320x200.
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      const w = Math.round(WIDTH * dpr);
      const h = Math.round(HEIGHT * dpr);
      if (element.width !== w || element.height !== h) {
        element.width = w;
        element.height = h;
      }
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, WIDTH, HEIGHT);

      const paintStart = performance.now();
      const current = mode();
      if (current === "blocks") {
        if (!paused()) blocks.step(dt);
        blocks.draw(context, palette);
        const count = blocks.looseCount();
        if (count !== loose()) setLoose(count);
      } else if (current === "bevel") {
        bevel.step(dt);
        bevel.draw(context, palette);
      } else {
        cube.step(dt);
        cube.draw(context);
      }
      paintMs = performance.now() - paintStart;

      // A second's worth of frames gives the rate; the text moves once a second,
      // never per frame, so the canvas keeps its signals quiet.
      frames += 1;
      const elapsed = now - meterStart;
      if (elapsed >= 1000) {
        setMeter(`${Math.round((frames * 1000) / elapsed)} fps · paint ${paintMs.toFixed(1)} ms`);
        frames = 0;
        meterStart = now;
      }

      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);

    onCleanup(() => {
      scheme?.removeEventListener("change", onScheme);
      window.removeEventListener("focus", onFocus);
    });
  });

  function point(event: PointerEvent): { x: number; y: number; nx: number; ny: number } {
    const element = canvas;
    if (!element) return { x: 0, y: 0, nx: 0, ny: 0 };
    const rect = element.getBoundingClientRect();
    const nx = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0;
    const ny = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0;
    const clampedX = Math.min(1, Math.max(0, nx));
    const clampedY = Math.min(1, Math.max(0, ny));
    return { x: clampedX * WIDTH, y: clampedY * HEIGHT, nx: clampedX, ny: clampedY };
  }

  function choose(next: Mode): void {
    setMode(next);
    setNote(undefined);
    dragging = false;
    if (canvas) palette = resolvePalette(canvas);
  }

  function reset(): void {
    blocks.reset();
    setLoose(0);
    setNote(undefined);
  }

  function pop(): void {
    if (!blocks.popGuy()) setNote("The guy is already out.");
    else setNote(undefined);
  }

  function knock(): void {
    blocks.knockAll();
    setNote(undefined);
  }

  return (
    <div style={{ display: "flex", "flex-direction": "column", gap: "2px" }}>
      <div style={sectionTitle}>
        <span>Field</span>
        <span style={{ ...muted, "font-size": "9.5px", "letter-spacing": "0.04em" }}>
          canvas
        </span>
      </div>
      <div style={{ ...muted, "font-size": "11.5px", "line-height": "1.45", padding: "0 0 2px" }}>
        Three demos drawn by this window: blocks in motion, pointer-lit tiles, a transparent cube.
      </div>

      <div style={{ display: "flex", gap: "5px", "flex-wrap": "wrap", padding: "8px 0 6px" }}>
        <For each={MODES}>
          {(item) => (
            <button
              type="button"
              onClick={() => choose(item.id)}
              style={{
                ...chip,
                ...(mode() === item.id
                  ? { "border-color": "rgba(90,160,240,0.8)", background: "rgba(90,160,240,0.16)" }
                  : {}),
              }}
              title={`Show the ${item.label.toLowerCase()} demo`}
            >
              {item.label}
            </button>
          )}
        </For>
      </div>

      <canvas
        ref={(element) => {
          canvas = element;
        }}
        width={WIDTH}
        height={HEIGHT}
        role="img"
        aria-label="Live demo canvas"
        onPointerDown={(event) => {
          const p = point(event);
          if (mode() === "blocks") {
            blocks.pointerDown(p.x, p.y);
            dragging = true;
            event.currentTarget.setPointerCapture(event.pointerId);
          } else if (mode() === "bevel") {
            bevel.lightAt(p.nx, p.ny);
          }
        }}
        onPointerMove={(event) => {
          const p = point(event);
          if (mode() === "bevel") bevel.lightAt(p.nx, p.ny);
          else if (mode() === "blocks" && dragging) blocks.shove(p.x, p.y);
        }}
        onPointerLeave={() => {
          if (mode() === "bevel") bevel.pointerLeave();
        }}
        onPointerUp={(event) => {
          dragging = false;
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
        }}
        onPointerCancel={(event) => {
          dragging = false;
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
        }}
        style={{
          display: "block",
          width: `${WIDTH}px`,
          height: `${HEIGHT}px`,
          "border-radius": "8px",
          border: "1px solid rgba(127,127,127,0.28)",
          background: "rgba(127,127,127,0.06)",
          "touch-action": "none",
          cursor: mode() === "blocks" ? "pointer" : mode() === "bevel" ? "crosshair" : "default",
        }}
      />

      <Show when={mode() === "blocks"}>
        <div style={{ ...row, padding: "8px 0 0" }}>
          <button type="button" onClick={reset} style={button}>
            Reset
          </button>
          <button type="button" onClick={pop} style={button}>
            Pop the guy
          </button>
          <button type="button" onClick={knock} style={button}>
            Knock all
          </button>
          <button type="button" onClick={() => setPaused((value) => !value)} style={button}>
            {paused() ? "Resume" : "Pause"}
          </button>
        </div>
        <div style={{ ...muted, "font-size": "10.5px", padding: "6px 0 0" }}>
          {loose()} loose block(s) · click one to knock it out, drag to shove
        </div>
        <Show when={note()}>
          {(text) => (
            <div style={{ ...muted, "font-size": "10.5px", color: "rgba(230,170,70,1)" }}>{text()}</div>
          )}
        </Show>
      </Show>

      <Show when={mode() === "bevel"}>
        <div style={{ display: "flex", "flex-direction": "column", gap: "3px", padding: "8px 0 0" }}>
          <For
            each={[
              { label: "Light size", value: lightSize, set: setLightSize },
              { label: "Falloff", value: falloff, set: setFalloff },
              { label: "Bevel depth", value: bevelDepth, set: setBevelDepth },
            ]}
          >
            {(item) => (
              <div>
                <div
                  style={{
                    ...muted,
                    display: "flex",
                    "justify-content": "space-between",
                    "font-size": "12px",
                    "line-height": "1.4",
                  }}
                >
                  <span>{item.label}</span>
                  <span>{Math.round(item.value() * 100)}%</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  value={item.value()}
                  aria-label={item.label}
                  onInput={(event) => {
                    item.set(Number(event.currentTarget.value));
                    applyBevel();
                  }}
                  style={slider}
                />
              </div>
            )}
          </For>
        </div>
      </Show>

      {/* Two lines, like the Luau bench: the hint wraps on its own and the meter gets the
          next one, instead of being squeezed off the end of the same row. */}
      <div
        style={{
          ...muted,
          display: "flex",
          "flex-direction": "column",
          gap: "2px",
          padding: "6px 0 0",
          "font-size": "10.5px",
          "line-height": "1.4",
        }}
      >
        <span>
          {mode() === "blocks"
            ? "Click one to knock it out; drag to shove."
            : mode() === "bevel"
              ? "Hover a tile: the light follows, and it heats along a blackbody ramp."
              : "Six half-alpha faces, projected and sorted back to front."}
        </span>
        <span style={{ "font-size": "10px", opacity: "0.9" }}>{meter()}</span>
      </div>
    </div>
  );
}
