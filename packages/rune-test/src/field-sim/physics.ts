/**
 * Blocks: the OpenCode E as a small axis-aligned simulation.
 *
 * Ported from packages/rune-test-luau/physics.luau so both hosts run the same
 * numbers: gravity, walls, restitution, two passes of pairwise resolution and
 * sleeping bodies. It works in canvas pixels and draws with Canvas 2D.
 */

import { css, type Palette } from "./theme";

type Kind = "logo" | "guy";

type Block = {
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  loose: boolean;
  asleep: boolean;
  rest: number;
  kind: Kind;
};

export type Blocks = {
  step(dt: number): boolean;
  draw(ctx: CanvasRenderingContext2D, palette: Palette): void;
  pointerDown(x: number, y: number): void;
  shove(x: number, y: number): void;
  reset(): void;
  popGuy(): boolean;
  knockAll(): void;
  looseCount(): number;
};

/** The OpenCode E, five wide and seven tall. 1 draws a block. */
const E: ReadonlyArray<ReadonlyArray<0 | 1>> = [
  [1, 1, 1, 1, 1],
  [1, 0, 0, 0, 0],
  [1, 0, 0, 0, 0],
  [1, 1, 1, 1, 0],
  [1, 0, 0, 0, 0],
  [1, 0, 0, 0, 0],
  [1, 1, 1, 1, 1],
];

const CELL = 24;
const GAP = 2;
const SIDE = CELL - GAP;
const GRAVITY = 1400;
const RESTITUTION = 0.34;
const DAMPING = 0.998;
const SLEEP_SPEED = 10;
const SLEEP_AFTER = 0.35;

function overlaps(a: Block, b: Block): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function createBlocks(width: number, height: number): Blocks {
  let blocks: Block[] = [];
  let guy: Block | undefined;

  function block(x: number, y: number, kind: Kind): Block {
    return { x, y, w: SIDE, h: SIDE, vx: 0, vy: 0, loose: false, asleep: true, rest: 0, kind };
  }

  function rebuild(): void {
    blocks = [];
    guy = undefined;
    const left = (width - 5 * CELL) / 2;
    const top = (height - 7 * CELL) / 2;
    for (let row = 0; row < E.length; row += 1) {
      const line = E[row]!;
      for (let col = 0; col < line.length; col += 1) {
        if (line[col] !== 1) continue;
        blocks.push(block(left + col * CELL + GAP / 2, top + row * CELL + GAP / 2, "logo"));
      }
    }
    // The little guy waits inside the E's middle bar, out of sight and out of the way.
    guy = block(left + 2 * CELL + GAP / 2, top + 3 * CELL + GAP / 2, "guy");
  }

  rebuild();

  function blockAt(x: number, y: number): Block | undefined {
    return blocks.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
  }

  function shove(x: number, y: number): void {
    for (const b of blocks) {
      if (!b.loose) continue;
      const bx = b.x + b.w / 2 - x;
      const by = b.y + b.h / 2 - y;
      const d2 = bx * bx + by * by;
      if (d2 < 34 * 34 && d2 > 1) {
        const d = Math.sqrt(d2);
        b.asleep = false;
        b.vx += (bx / d) * 900 * 0.016;
        b.vy += (by / d) * 900 * 0.016;
      }
    }
  }

  function popGuy(): boolean {
    const g = guy;
    if (!g || g.loose) return false;
    g.loose = true;
    g.asleep = false;
    g.vy = -620;
    g.vx = 220;
    blocks.push(g);
    guy = undefined;
    return true;
  }

  function knockAll(): void {
    for (const b of blocks) {
      if (!b.loose) {
        b.loose = true;
        b.asleep = false;
        b.vx = (b.x + b.w / 2 - width / 2) * 2.4 + (Math.random() - 0.5) * 120;
        b.vy = -260 - Math.random() * 220;
      } else {
        b.asleep = false;
      }
    }
    if (guy) {
      popGuy();
      knockAll();
    }
  }

  function resolvePair(a: Block, b: Block): void {
    if (!overlaps(a, b)) return;
    const penX = Math.min(a.x + a.w - b.x, b.x + b.w - a.x);
    const penY = Math.min(a.y + a.h - b.y, b.y + b.h - a.y);
    if (penX <= 0 || penY <= 0) return;

    if (penX < penY) {
      const dir = a.x + a.w / 2 < b.x + b.w / 2 ? -1 : 1;
      a.x += dir * penX;
      if (b.loose && !b.asleep) b.x -= dir * penX * 0.5;
      a.vx = a.vx * 0.6 + dir * 90;
    } else {
      const dir = a.y + a.h / 2 < b.y + b.h / 2 ? -1 : 1;
      a.y += dir * penY;
      if (b.loose && !b.asleep) b.y -= dir * penY * 0.5;
      a.vy = a.vy * 0.55 + dir * 40;
      a.vx *= 0.96;
    }
  }

  function step(dt: number): boolean {
    const clamped = Math.min(dt, 1 / 20);
    let awake = 0;
    for (const b of blocks) if (b.loose && !b.asleep) awake += 1;
    if (awake === 0) return false;

    for (const b of blocks) {
      if (!b.loose || b.asleep) continue;
      b.vy += GRAVITY * clamped;
      b.vx *= DAMPING;
      b.x += b.vx * clamped;
      b.y += b.vy * clamped;
    }

    for (const b of blocks) {
      if (!b.loose || b.asleep) continue;
      if (b.x < 0) {
        b.x = 0;
        b.vx = Math.abs(b.vx) * RESTITUTION;
      } else if (b.x + b.w > width) {
        b.x = width - b.w;
        b.vx = -Math.abs(b.vx) * RESTITUTION;
      }
      if (b.y < 0) {
        b.y = 0;
        b.vy = Math.abs(b.vy) * RESTITUTION;
      } else if (b.y + b.h > height) {
        b.y = height - b.h;
        b.vy = -Math.abs(b.vy) * RESTITUTION;
        b.vx *= 0.9;
      }
    }

    for (let pass = 0; pass < 2; pass += 1) {
      for (let i = 0; i < blocks.length; i += 1) {
        const a = blocks[i]!;
        if (!a.loose || a.asleep) continue;
        for (let j = 0; j < blocks.length; j += 1) {
          if (i !== j) resolvePair(a, blocks[j]!);
        }
      }
    }

    for (const b of blocks) {
      if (!b.loose || b.asleep) continue;
      if (Math.abs(b.vx) < SLEEP_SPEED && Math.abs(b.vy) < SLEEP_SPEED) {
        b.rest += clamped;
        if (b.rest > SLEEP_AFTER) {
          b.asleep = true;
          b.vx = 0;
          b.vy = 0;
        }
      } else {
        b.rest = 0;
      }
    }
    return true;
  }

  function draw(ctx: CanvasRenderingContext2D, palette: Palette): void {
    for (const b of blocks) {
      ctx.fillStyle = css(b.kind === "guy" ? palette.ink : b.loose ? palette.accent : palette.ink);
      ctx.fillRect(b.x, b.y, b.w, b.h);

      if (b.kind === "guy" && b.w >= 12) {
        // Eyes are holes: clearing shows the panel through the block, the same
        // hollow the Luau surface paints with bg-base.
        const eye = Math.max(2, Math.floor(b.w / 5));
        const eyeY = b.y + Math.floor(b.h * 0.3);
        ctx.save();
        ctx.globalCompositeOperation = "destination-out";
        ctx.fillStyle = "rgba(0,0,0,1)";
        ctx.fillRect(b.x + Math.floor(b.w * 0.22), eyeY, eye, eye);
        ctx.fillRect(b.x + Math.floor(b.w * 0.62), eyeY, eye, eye);
        ctx.restore();
      }
    }
  }

  function pointerDown(x: number, y: number): void {
    const hit = blockAt(x, y);
    if (hit) {
      hit.loose = true;
      hit.asleep = false;
      const dx = hit.x + hit.w / 2 - x;
      const dy = hit.y + hit.h / 2 - y;
      const len = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      hit.vx = (dx / len) * 260 + (x - width / 2) * 2.2;
      hit.vy = (dy / len) * 160 - 260;
      return;
    }
    // Nothing under the pointer: a shove for whatever is already loose.
    for (const b of blocks) {
      if (!b.loose) continue;
      const bx = b.x + b.w / 2 - x;
      const by = b.y + b.h / 2 - y;
      const d2 = bx * bx + by * by;
      if (d2 < 90 * 90) {
        const d = Math.max(1, Math.sqrt(d2));
        b.asleep = false;
        b.vx = (bx / d) * 420;
        b.vy = (by / d) * 320 - 160;
      }
    }
  }

  function looseCount(): number {
    let n = 0;
    for (const b of blocks) if (b.loose) n += 1;
    if (guy?.loose) n += 1;
    return n;
  }

  return {
    step,
    draw,
    pointerDown,
    shove,
    reset(): void {
      rebuild();
    },
    popGuy,
    knockAll,
    looseCount,
  };
}
