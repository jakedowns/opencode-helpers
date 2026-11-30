/**
 * Bevel and Cube: the two staged demos, ported from the Luau bench
 * (lighting.luau and cube.luau). Both draw with Canvas 2D primitives, so the
 * field has one way to put pixels on screen.
 */

import { css, shade, type Palette } from "./theme";

export type Bevel = {
  lightAt(nx: number, ny: number): void;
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

export function createBevel(width: number, height: number): Bevel {
  let lightX = width / 2;
  let lightY = height * 0.2;

  const byWidth = Math.floor((width - GAP * (COLS - 1) - 32) / COLS);
  const byHeight = Math.floor((height - GAP * (ROWS - 1) - 24) / ROWS);
  const tile = Math.max(8, Math.min(byWidth, byHeight));
  const left = (width - (COLS * tile + (COLS - 1) * GAP)) / 2;
  const top = (height - (ROWS * tile + (ROWS - 1) * GAP)) / 2;

  function draw(ctx: CanvasRenderingContext2D, palette: Palette): void {
    const socket = css(shade(palette.surface, 0.16));

    for (let row = 0; row < ROWS; row += 1) {
      for (let col = 0; col < COLS; col += 1) {
        const x = left + col * (tile + GAP);
        const y = top + row * (tile + GAP);
        const cx = x + tile / 2;
        const cy = y + tile / 2;

        const dx = lightX - cx;
        const dy = lightY - cy;
        const len = Math.max(1, Math.sqrt(dx * dx + dy * dy + LIGHT_Z * LIGHT_Z));
        const hx = dx / len;
        const hy = dy / len;
        const hz = LIGHT_Z / len;

        // The socket reads as a recess; the face sits inside it.
        ctx.fillStyle = socket;
        ctx.fillRect(x, y, tile, tile);

        const face = shade(palette.surface, 0.62 + 0.5 * hz);
        ctx.fillStyle = css(face);
        ctx.fillRect(x + 3, y + 3, tile - 6, tile - 6);

        // Rims: the two sides the light reaches get bright, the others fall away.
        const bright = css(shade(face, 1.55));
        const dim = css(shade(face, 0.55));
        const strongTop = hy < -0.28;
        const strongBottom = hy > 0.28;
        const strongLeft = hx < -0.28;
        const strongRight = hx > 0.28;

        ctx.fillStyle = strongTop ? bright : dim;
        ctx.fillRect(x + 3, y + 3, tile - 6, 2);
        ctx.fillStyle = strongBottom ? bright : dim;
        ctx.fillRect(x + 3, y + tile - 5, tile - 6, 2);
        ctx.fillStyle = strongLeft ? bright : dim;
        ctx.fillRect(x + 3, y + 3, 2, tile - 6);
        ctx.fillStyle = strongRight ? bright : dim;
        ctx.fillRect(x + tile - 5, y + 3, 2, tile - 6);

        // Specular: a small hot spot on the face, pulled toward the light.
        const sx = cx + hx * tile * 0.24;
        const sy = cy + hy * tile * 0.24;
        ctx.fillStyle = css(shade(palette.lift, 1.4));
        ctx.fillRect(sx - 5, sy - 5, 10, 10);
        ctx.fillStyle = "rgba(255,255,255,1)";
        ctx.fillRect(sx - 2, sy - 2, 4, 4);
      }
    }
  }

  return {
    lightAt(nx: number, ny: number): void {
      lightX = nx * width;
      lightY = ny * height;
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
