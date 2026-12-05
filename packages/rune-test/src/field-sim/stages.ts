/**
 * Bevel and Cube: the two staged demos, ported from the Luau bench
 * (lighting.luau and cube.luau). Both draw with Canvas 2D primitives, so the
 * field has one way to put pixels on screen.
 */

import { css, mix, shade, type Palette, type Rgb } from "./theme";

export type BevelConfig = {
  /** 0..1: the light's apparent size. Small is sharp and directional, big is washed. */
  readonly lightSize: number;
  /** 0..1: how fast the light dies with distance from the pointer. */
  readonly falloff: number;
  /** 0..1: how deep the receiver is cut: wider recess, wider rim strips. */
  readonly bevel: number;
};

export type Bevel = {
  lightAt(nx: number, ny: number): void;
  /** The pointer left the canvas, so nothing is hovered and everything cools. */
  pointerLeave(): void;
  configure(config: BevelConfig): void;
  /** Advances the heat ramp; true while any tile is still warming or cooling. */
  step(dt: number): boolean;
  draw(ctx: CanvasRenderingContext2D, palette: Palette): void;
};

export type Cube = {
  step(dt: number): void;
  draw(ctx: CanvasRenderingContext2D): void;
};

const COLS = 4;
const ROWS = 3;
const GAP = 12;
const LIGHT_Z = 130;
const REACH = 150;
const HEAT_UP = 1.1; // per second: about 0.91 s from cold to full
const HEAT_DOWN = 0.45; // per second: about 2.22 s from full to cold

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * Blackbody colour for a heat of 0..1 over 800..3400 K (Tanner Helland's fit,
 * clipped to the range where it is smooth), then dimmed with the heat itself.
 */
function blackbody(heat: number): Rgb {
  const kelvin = 800 + clamp01(heat) * 2600;
  const red = 255;
  let green: number;
  let blue: number;
  if (kelvin <= 6600) {
    green = 99.4708025861 * Math.log(kelvin / 100) - 161.1195681661;
    blue = kelvin <= 1900 ? 0 : 138.5177312231 * Math.log(kelvin / 100 - 10) - 305.0447927307;
  } else {
    green = 288.1221695283 * Math.pow(kelvin / 100 - 60, -0.0755148492);
    blue = 255;
  }
  const glow = Math.pow(clamp01(heat), 0.7);
  return [
    Math.min(255, Math.max(0, red * glow)),
    Math.min(255, Math.max(0, green * glow)),
    Math.min(255, Math.max(0, blue * glow)),
  ];
}

/**
 * A soft, round light: a radial gradient over a square bounding box, so the
 * gradient clips itself. Three interpolated stops approximate the Luau
 * glow()'s squared falloff (alpha = (1 - d)^2 * strength).
 */
function glow(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  color: Rgb,
  strength: number,
): void {
  if (radius <= 0 || strength <= 0) return;
  const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
  const stops: ReadonlyArray<readonly [number, number]> = [
    [0, strength],
    [0.35, strength * 0.42],
    [0.7, strength * 0.09],
    [1, 0],
  ];
  for (const [offset, alpha] of stops) {
    gradient.addColorStop(offset, css(color, Math.min(1, Math.max(0, alpha))));
  }
  ctx.fillStyle = gradient;
  ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
}

export function createBevel(width: number, height: number): Bevel {
  let lightX = width / 2;
  let lightY = height * 0.2;

  let lightSize = 0.45;
  let falloff = 0.5;
  let bevel = 0.5;

  const byWidth = Math.floor((width - GAP * (COLS - 1) - 32) / COLS);
  const byHeight = Math.floor((height - GAP * (ROWS - 1) - 24) / ROWS);
  const tile = Math.max(8, Math.min(byWidth, byHeight));
  const left = (width - (COLS * tile + (COLS - 1) * GAP)) / 2;
  const top = (height - (ROWS * tile + (ROWS - 1) * GAP)) / 2;
  const count = COLS * ROWS;

  // Per-tile state: where it is, and how hot it is (0..1).
  const centreX: number[] = [];
  const centreY: number[] = [];
  const heat: number[] = new Array<number>(count).fill(0);
  for (let index = 0; index < count; index += 1) {
    const col = index % COLS;
    const row = Math.floor(index / COLS);
    centreX.push(left + col * (tile + GAP) + tile / 2);
    centreY.push(top + row * (tile + GAP) + tile / 2);
  }
  let hovered: number | undefined;

  function tileAt(nx: number, ny: number): number | undefined {
    const px = nx * width;
    const py = ny * height;
    const half = tile / 2;
    for (let index = 0; index < count; index += 1) {
      if (Math.abs(px - centreX[index]!) <= half && Math.abs(py - centreY[index]!) <= half) {
        return index;
      }
    }
    return undefined;
  }

  function draw(ctx: CanvasRenderingContext2D, palette: Palette): void {
    const base = palette.surface;
    const lift = palette.lift;
    const socket = css(shade(base, 0.16));

    const dirWeight = 1 - lightSize * 0.62;
    const power = 0.7 + falloff * 2.6;
    const rimWidth = Math.floor(1 + bevel * 5);
    const socketPad = Math.floor(bevel * 4);
    const facePad = socketPad + 2;
    const specRadius = 3 + lightSize * 11;

    // Who each hot tile warms: a soft inverse-square in tile space.
    const warm: number[] = new Array<number>(count).fill(0);
    for (let source = 0; source < count; source += 1) {
      const h = heat[source]!;
      if (h <= 0.01) continue;
      for (let target = 0; target < count; target += 1) {
        if (target === source) continue;
        const dx = centreX[source]! - centreX[target]!;
        const dy = centreY[source]! - centreY[target]!;
        warm[target] = warm[target]! + (h * 0.9) / (1 + Math.pow(Math.sqrt(dx * dx + dy * dy) / 78, 2));
      }
    }

    for (let index = 0; index < count; index += 1) {
      const col = index % COLS;
      const row = Math.floor(index / COLS);
      let x = left + col * (tile + GAP);
      let y = top + row * (tile + GAP);
      let cx = centreX[index]!;
      let cy = centreY[index]!;

      const dx = lightX - cx;
      const dy = lightY - cy;
      const flat = Math.sqrt(dx * dx + dy * dy);
      const len = Math.max(1, Math.sqrt(flat * flat + LIGHT_Z * LIGHT_Z));
      const hx = dx / len;
      const hy = dy / len;
      const hz = LIGHT_Z / len;

      const atten = Math.min(1, Math.max(0.04, 1 / (1 + Math.pow(flat / REACH, power))));

      // Its own heat, plus what its neighbours are throwing at it.
      const own = heat[index]!;

      // Heat makes it shake. The amplitude grows with the temperature, and the light
      // moves with the tile, so a hot one buzzes in place instead of glowing still.
      if (own > 0.02) {
        const shake = own * (1.2 + 2.6 * own);
        const ox = (Math.random() - 0.5) * 2 * shake;
        const oy = (Math.random() - 0.5) * 2 * shake;
        x += ox;
        y += oy;
        cx += ox;
        cy += oy;
      }
      const cast = Math.min(1, Math.max(0, warm[index]!));
      const ember = blackbody(own);
      const neighbour = blackbody(Math.max(0.25, cast));

      // The halo: a wide, soft radial glow under the tile, then a tighter warm
      // core, so an ember bleeds into the field instead of sitting in a square.
      if (own > 0.03) {
        glow(ctx, cx, cy, tile * 0.55 + 34 * own, ember, 0.14 + 0.4 * own);
        glow(ctx, cx, cy, tile * 0.4 + 8 * own, ember, 0.2 + 0.5 * own);
      }

      // The socket reads as a recess; the face sits inside it.
      ctx.fillStyle = socket;
      ctx.fillRect(x, y, tile, tile);

      let face = shade(base, 0.34 + (0.72 * hz + 0.2) * atten);
      face = mix(face, neighbour, cast * 0.5);
      face = mix(face, ember, own * 0.92);
      ctx.fillStyle = css(face);
      ctx.fillRect(x + facePad, y + facePad, tile - 2 * facePad, tile - 2 * facePad);

      // Rims: the two sides the light reaches get bright, the others fall away.
      const topK = 1 + (Math.max(0, -hy) * 1.5 - Math.max(0, hy) * 0.55) * dirWeight * atten;
      const bottomK = 1 + (Math.max(0, hy) * 1.5 - Math.max(0, -hy) * 0.55) * dirWeight * atten;
      const leftK = 1 + (Math.max(0, -hx) * 1.5 - Math.max(0, hx) * 0.55) * dirWeight * atten;
      const rightK = 1 + (Math.max(0, hx) * 1.5 - Math.max(0, -hx) * 0.55) * dirWeight * atten;

      const span = tile - 2 * facePad;
      const rimTop = mix(shade(face, topK), ember, own * 0.7);
      const rimBottom = mix(shade(face, bottomK), ember, own * 0.7);
      const rimLeft = mix(shade(face, leftK), ember, own * 0.7);
      const rimRight = mix(shade(face, rightK), ember, own * 0.7);

      ctx.fillStyle = css(rimTop);
      ctx.fillRect(x + facePad, y + facePad, span, rimWidth);
      ctx.fillStyle = css(rimBottom);
      ctx.fillRect(x + facePad, y + tile - facePad - rimWidth, span, rimWidth);
      ctx.fillStyle = css(rimLeft);
      ctx.fillRect(x + facePad, y + facePad, rimWidth, span);
      ctx.fillStyle = css(rimRight);
      ctx.fillRect(x + tile - facePad - rimWidth, y + facePad, rimWidth, span);

      // Specular from the pointer, dimmer while the tile glows: it is lit from within.
      const sx = cx + hx * tile * 0.24;
      const sy = cy + hy * tile * 0.24;
      glow(ctx, sx, sy, specRadius * 2.3, lift, 0.16 + 0.26 * atten);
      glow(ctx, sx, sy, specRadius, mix([255, 255, 255], ember, own * 0.8), 0.22 + 0.55 * atten);
    }
  }

  return {
    lightAt(nx: number, ny: number): void {
      lightX = nx * width;
      lightY = ny * height;
      hovered = tileAt(nx, ny);
    },
    pointerLeave(): void {
      hovered = undefined;
    },
    configure(config: BevelConfig): void {
      lightSize = clamp01(config.lightSize);
      falloff = clamp01(config.falloff);
      bevel = clamp01(config.bevel);
    },
    step(dt: number): boolean {
      let stepped = false;
      for (let index = 0; index < count; index += 1) {
        const target = index === hovered ? 1 : 0;
        const value = heat[index]!;
        if (value !== target) {
          const rate = target > value ? HEAT_UP : HEAT_DOWN;
          const next = value + (target > value ? rate * dt : -rate * dt);
          heat[index] =
            (target > value && next >= target) || (target < value && next <= target)
              ? target
              : Math.min(1, Math.max(0, next));
          stepped = true;
        }
        // A warm tile shakes, so the frame has to keep coming even once the ramp settles.
        if (heat[index]! > 0.01) stepped = true;
      }
      return stepped;
    },
    draw,
  };
}

const ALPHA = 0.5;
const FOCAL = 420;
const CAMERA = 5;

type Vec = readonly [number, number, number];
type Face = { readonly corners: readonly number[]; readonly color: readonly [number, number, number] };

const CORNERS: ReadonlyArray<Vec> = [
  [-1, -1, -1],
  [1, -1, -1],
  [1, 1, -1],
  [-1, 1, -1],
  [-1, -1, 1],
  [1, -1, 1],
  [1, 1, 1],
  [-1, 1, 1],
];

const FACES: ReadonlyArray<Face> = [
  { corners: [0, 1, 2, 3], color: [92, 156, 240] },
  { corners: [4, 5, 6, 7], color: [240, 120, 92] },
  { corners: [0, 1, 5, 4], color: [120, 220, 150] },
  { corners: [3, 2, 6, 7], color: [232, 194, 96] },
  { corners: [1, 2, 6, 5], color: [170, 130, 240] },
  { corners: [0, 3, 7, 4], color: [92, 210, 220] },
];

export function createCube(width: number, height: number): Cube {
  let rx = 0.42;
  let ry = 0;

  function draw(ctx: CanvasRenderingContext2D): void {
    const cosX = Math.cos(rx);
    const sinX = Math.sin(rx);
    const cosY = Math.cos(ry);
    const sinY = Math.sin(ry);

    const points: Array<{ x: number; y: number }> = [];
    const depths: number[] = [];
    for (const v of CORNERS) {
      // Rotate around Y, then X, then divide by depth.
      const x1 = v[0] * cosY + v[2] * sinY;
      const z1 = -v[0] * sinY + v[2] * cosY;
      const y1 = v[1] * cosX - z1 * sinX;
      const z2 = v[1] * sinX + z1 * cosX;
      const depth = z2 + CAMERA;
      const scale = FOCAL / depth;
      points.push({ x: width / 2 + x1 * scale, y: height / 2 + y1 * scale });
      depths.push(depth);
    }

    // Painter's order: farthest first, so the half-alpha faces layer correctly.
    const order = FACES.map((face) => {
      let depth = 0;
      for (const index of face.corners) depth += depths[index]!;
      return { face, depth: depth / face.corners.length };
    }).sort((a, b) => b.depth - a.depth);

    for (const { face } of order) {
      const [r, g, b] = face.color;
      ctx.fillStyle = css([r, g, b], ALPHA);
      ctx.beginPath();
      face.corners.forEach((index, corner) => {
        const point = points[index]!;
        if (corner === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      });
      ctx.closePath();
      ctx.fill();
    }
  }

  return {
    step(dt: number): void {
      rx += 0.45 * dt;
      ry += 0.78 * dt;
    },
    draw,
  };
}
