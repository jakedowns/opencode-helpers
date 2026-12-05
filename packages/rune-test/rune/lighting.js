"use strict";
// Hoisted once: under an interpreter a Math.* call is a property lookup on a global object plus
// a call, and in a per-pixel loop that is a large share of the cost.
const FLOOR = Math.floor;
const CEIL = Math.ceil;
const SQRT = Math.sqrt;
const MAX = Math.max;
const MIN = Math.min;
const ABS = Math.abs;
const LOG = Math.log;
// Bevel lighting: a grid of tiles lit from the pointer.
//
// Three dials, set by the panel's sliders:
//   lightSize  the light's apparent size: a small light makes a sharp, directional bevel and a
//              tight specular; a big one washes both sides and spreads the spot.
//   falloff    how fast the light dies with distance from the pointer.
//   bevel      how deep the receiver is cut: the recess and the rim strips widen.
//
// And one behaviour: hover a tile and it heats up slowly. Heat maps onto a blackbody ramp —
// 800 K ember, then orange, then a warm white — and a hot tile becomes a light of its own,
// tinting and brightening the tiles around it.

/**
 * @typedef {Object} Stage
 * @property {(dt: number) => boolean} step
 * @property {() => Uint8Array} paint
 * @property {(nx: number, ny: number) => void} pointerDown
 * @property {(nx: number, ny: number) => void} pointerMove
 * @property {() => void} pointerUp
 * @property {(lightSize: number, falloff: number, bevel: number) => void} configure
 * @property {() => boolean} resetShatter
 */

const COLS = 4;
const ROWS = 3;
const GAP = 12;
const LIGHT_Z = 130;
const REACH = 150;
const HEAT_UP = 1.1; // per second: about 0.91 s from cold to full
const HEAT_DOWN = 0.45; // per second: about 2.22 s from full to cold

// Shatter bits: a 3x3 jittered grid per tile, cached at launch, then loose physics boxes.
const SHARD_COLS = 3;
const SHARD_ROWS = 3;
const SHARD_GRAVITY = 1400;
const SHARD_RESTITUTION = 0.3;
const SHARD_DAMPING = 0.998;
const SHARD_SLEEP_SPEED = 10;
const SHARD_SLEEP_AFTER = 0.35;
const SHARD_IMPULSE = 150;
const SHARD_RETURN_SECONDS = 0.45;

/**
 * "#RRGGBB" as three channel values.
 * @param {string} hex
 * @returns {number[]}
 */
function parse(hex) {
    return [
        parseInt(hex.slice(1, 3), 16) || 0,
        parseInt(hex.slice(3, 5), 16) || 0,
        parseInt(hex.slice(5, 7), 16) || 0,
    ];
}

/**
 * @param {number[]} color
 * @param {number} k
 * @returns {number[]}
 */
function shade(color, k) {
    return [
        MIN(255, MAX(0, color[0] * k)),
        MIN(255, MAX(0, color[1] * k)),
        MIN(255, MAX(0, color[2] * k)),
    ];
}

/**
 * @param {number[]} a
 * @param {number[]} b
 * @param {number} t
 * @returns {number[]}
 */
function mix(a, b, t) {
    const k = MIN(1, MAX(0, t));
    return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

/**
 * Blackbody colour for a heat of 0..1, mapped over 800..3400 K (Tanner Helland's fit,
 * clipped to the range where it is smooth), then dimmed with the heat itself.
 * @param {number} heat
 * @returns {number[]}
 */
function blackbody(heat) {
    const kelvin = 800 + MIN(1, MAX(0, heat)) * 2600;
    const red = 255;
    let green;
    let blue;
    if (kelvin <= 6600) {
        green = 99.4708025861 * LOG(kelvin / 100) - 161.1195681661;
        blue = kelvin <= 1900 ? 0 : 138.5177312231 * LOG(kelvin / 100 - 10) - 305.0447927307;
    } else {
        green = 288.1221695283 * (kelvin / 100 - 60) ** -0.0755148492;
        blue = 255;
    }
    const glow = MIN(1, MAX(0, heat)) ** 0.7;
    return [
        MIN(255, MAX(0, red * glow)),
        MIN(255, MAX(0, green * glow)),
        MIN(255, MAX(0, blue * glow)),
    ];
}

/**
 * A round, soft light: every pixel in the radius gets the colour with an alpha that falls
 * off from the centre, blended over what is already there. Over the transparent field that is
 * a glow; over a tile it is a highlight. This is what makes a light read as round instead of
 * as a stack of squares.
 * @param {Uint8Array} buf
 * @param {number} width
 * @param {number} height
 * @param {number} cx
 * @param {number} cy
 * @param {number} radius
 * @param {number[]} color
 * @param {number} strength
 * @param {number[]=} hole the opaque rect drawn right after it: its pixels are skipped
 */
function glow(buf, width, height, cx, cy, radius, color, strength, hole) {
    if (radius <= 0 || strength <= 0) {
        return;
    }
    const x0 = MAX(0, FLOOR(cx - radius));
    const y0 = MAX(0, FLOOR(cy - radius));
    const x1 = MIN(width, Math.ceil(cx + radius));
    const y1 = MIN(height, Math.ceil(cy + radius));
    const red = FLOOR(color[0] + 0.5);
    const green = FLOOR(color[1] + 0.5);
    const blue = FLOOR(color[2] + 0.5);
    if (red === 0 && green === 0 && blue === 0) {
        return;
    }
    // A halo is drawn just before its tile's socket, which is opaque, so the socket's hole is
    // skipped instead of shaded and then painted over. Specular glows pass no hole.
    const hx0 = hole === undefined ? 0 : MAX(x0, FLOOR(hole[0] + 0.5));
    const hx1 = hole === undefined ? 0 : MIN(x1, FLOOR(hole[2] + 0.5));
    const hy0 = hole === undefined ? 0 : MAX(y0, FLOOR(hole[1] + 0.5));
    const hy1 = hole === undefined ? 0 : MIN(y1, FLOOR(hole[3] + 0.5));
    for (let y = y0; y < y1; y++) {
        const dy = y + 0.5 - cy;
        if (y >= hy0 && y < hy1 && hx1 > hx0) {
            glowRow(buf, width, x0, hx0, y, dy, cx, radius, red, green, blue, strength);
            glowRow(buf, width, hx1, x1, y, dy, cx, radius, red, green, blue, strength);
        } else {
            glowRow(buf, width, x0, x1, y, dy, cx, radius, red, green, blue, strength);
        }
    }
}

/**
 * One row of a glow: the per-pixel falloff and blend. Split out so a row cut by the socket
 * hole still runs a single loop body.
 * @param {Uint8Array} buf
 * @param {number} width
 * @param {number} x0
 * @param {number} x1
 * @param {number} y
 * @param {number} dy
 * @param {number} cx
 * @param {number} radius
 * @param {number} red
 * @param {number} green
 * @param {number} blue
 * @param {number} strength
 */
function glowRow(buf, width, x0, x1, y, dy, cx, radius, red, green, blue, strength) {
    for (let x = x0; x < x1; x++) {
        const dx = x + 0.5 - cx;
        const distance = SQRT(dx * dx + dy * dy) / radius;
        if (distance < 1) {
            // Squared falloff: soft at the rim, dense in the middle.
            const edge = 1 - distance;
            const alpha = FLOOR(edge * edge * strength * 255);
            if (alpha > 0) {
                const at = (y * width + x) * 4;
                const sa = alpha / 255;
                const inv = 1 - sa;
                const dr = buf[at];
                const dg = buf[at + 1];
                const db = buf[at + 2];
                const da = buf[at + 3];
                buf[at] = red * sa + dr * inv;
                buf[at + 1] = green * sa + dg * inv;
                buf[at + 2] = blue * sa + db * inv;
                buf[at + 3] = MAX(da, alpha);
            }
        }
    }
}

/**
 * @param {number[]} color
 * @param {number} alpha
 * @returns {number} packed RGBA word
 */
function pixel(color, alpha) {
    return (FLOOR(color[0] + 0.5) & 255) + (FLOOR(color[1] + 0.5) & 255) * 256 + (FLOOR(color[2] + 0.5) & 255) * 65536 + alpha * 16777216;
}


/**
 * @param {number} width
 * @param {number} height
 * @param {(token: SemanticToken | HexColor) => string} resolve
 * @returns {Stage}
 */
let patternSeed = 0x9e3779b9;
/** Deterministic launch-time RNG for the cached shatter patterns. */
function patternRandom() {
    patternSeed ^= patternSeed << 13;
    patternSeed >>>= 0;
    patternSeed ^= patternSeed >>> 17;
    patternSeed ^= patternSeed << 5;
    patternSeed >>>= 0;
    return patternSeed / 4294967296;
}

/**
 * A tile's cached shatter pattern: a jittered 3x3 grid of quads, each with local vertices
 * (relative to the shard centroid), a bounding radius, a shade and a spin.
 * @param {number} size
 * @returns {{ cx: number, cy: number, local: Float64Array, radius: number, shade: number, spin: number }[]}
 */
function buildPattern(size) {
    const nx = SHARD_COLS + 1;
    const ny = SHARD_ROWS + 1;
    const gx = new Float64Array(nx * ny);
    const gy = new Float64Array(nx * ny);
    const jitter = size * 0.13;
    for (let row = 0; row < ny; row++) {
        for (let col = 0; col < nx; col++) {
            const edgeX = col === 0 || col === SHARD_COLS;
            const edgeY = row === 0 || row === SHARD_ROWS;
            gx[row * nx + col] = -size / 2 + (col / SHARD_COLS) * size + (edgeX ? 0 : (patternRandom() - 0.5) * 2 * jitter);
            gy[row * nx + col] = -size / 2 + (row / SHARD_ROWS) * size + (edgeY ? 0 : (patternRandom() - 0.5) * 2 * jitter);
        }
    }
    const out = [];
    for (let row = 0; row < SHARD_ROWS; row++) {
        for (let col = 0; col < SHARD_COLS; col++) {
            const a = row * nx + col;
            const b = a + 1;
            const c = a + nx + 1;
            const d = a + nx;
            const x0 = gx[a];
            const y0 = gy[a];
            const x1 = gx[b];
            const y1 = gy[b];
            const x2 = gx[c];
            const y2 = gy[c];
            const x3 = gx[d];
            const y3 = gy[d];
            const cx = (x0 + x1 + x2 + x3) / 4;
            const cy = (y0 + y1 + y2 + y3) / 4;
            const local = new Float64Array(8);
            local[0] = x0 - cx;
            local[1] = y0 - cy;
            local[2] = x1 - cx;
            local[3] = y1 - cy;
            local[4] = x2 - cx;
            local[5] = y2 - cy;
            local[6] = x3 - cx;
            local[7] = y3 - cy;
            let radius = 0;
            for (let i = 0; i < 4; i += 1) {
                const dx = local[i * 2];
                const dy = local[i * 2 + 1];
                const r = SQRT(dx * dx + dy * dy);
                if (r > radius) {
                    radius = r;
                }
            }
            out.push({
                cx,
                cy,
                local,
                radius: MAX(2, radius),
                shade: 0.62 + patternRandom() * 0.55,
                spin: (patternRandom() - 0.5) * 12,
            });
        }
    }
    return out;
}

/**
 * One convex quad, filled opaquely. Points are four x,y pairs, flat.
 * @param {Uint32Array} words
 * @param {number} width
 * @param {number} height
 * @param {Float64Array} points
 * @param {number} color packed RGBA
 */
function fillPoly(words, width, height, points, color) {
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < 4; i += 1) {
        const y = points[i * 2 + 1];
        if (y < minY) {
            minY = y;
        }
        if (y > maxY) {
            maxY = y;
        }
    }
    const y0 = MAX(0, FLOOR(minY));
    const y1 = MIN(height - 1, CEIL(maxY));
    for (let y = y0; y <= y1; y += 1) {
        let lo = Infinity;
        let hi = -Infinity;
        let hits = 0;
        for (let i = 0; i < 4; i += 1) {
            const j = i === 3 ? 0 : i + 1;
            const ax = points[i * 2];
            const ay = points[i * 2 + 1];
            const bx = points[j * 2];
            const by = points[j * 2 + 1];
            if ((ay <= y && by > y) || (by <= y && ay > y)) {
                const t = (y - ay) / (by - ay);
                const at = ax + t * (bx - ax);
                if (at < lo) {
                    lo = at;
                }
                if (at > hi) {
                    hi = at;
                }
                hits += 1;
            }
        }
        if (hits >= 2) {
            const from = MAX(0, FLOOR(lo));
            const to = MIN(width - 1, CEIL(hi));
            if (to >= from) {
                const at = y * width + from;
                words.fill(color, at, at + (to - from + 1));
            }
        }
    }
}

/**
 * One solid rectangle, clipped to the frame. Each row is a single `fill` of a 32-bit word: an
 * interpreter runs that several times faster than copying a cached row through `set`.
 * @param {Uint32Array} words the frame, four bytes at a time
 * @param {number} width
 * @param {number} height
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {number} word a packed RGBA word
 */
function rect(words, width, height, x, y, w, h, word) {
    const x0 = MAX(0, FLOOR(x + 0.5));
    const x1 = MIN(width, FLOOR(x + w + 0.5));
    const y0 = MAX(0, FLOOR(y + 0.5));
    const y1 = MIN(height, FLOOR(y + h + 0.5));
    const run = x1 - x0;
    if (run <= 0 || y1 <= y0) {
        return;
    }
    let from = y0 * width + x0;
    for (let py = y0; py < y1; py++) {
        words.fill(word, from, from + run);
        from += width;
    }
}
/**
 * @param {number} width
 * @param {number} height
 * @param {(token: SemanticToken | HexColor) => string} resolve
 */
function makeStage(width, height, resolve) {
    const frame = new Uint8Array(width * height * 4);
    const words = new Uint32Array(frame.buffer);
    let lightX = width / 2;
    let lightY = height * 0.2;
    let dirty = true;

    let lightSize = 0.45;
    let falloff = 0.5;
    let bevel = 0.5;

    const byWidth = FLOOR((width - GAP * (COLS - 1) - 32) / COLS);
    const byHeight = FLOOR((height - GAP * (ROWS - 1) - 24) / ROWS);
    const tile = MIN(byWidth, byHeight);
    const left = (width - (COLS * tile + (COLS - 1) * GAP)) / 2;
    const top = (height - (ROWS * tile + (ROWS - 1) * GAP)) / 2;
    const count = COLS * ROWS;

    // Cached at launch, one shatter pattern per tile.
    /** @type {ReturnType<typeof buildPattern>[]} */
    const patterns = [];
    for (let index = 0; index < count; index++) {
        patterns.push(buildPattern(tile));
    }
    const shattered = new Array(count).fill(false);
    /** @type {(number[] | null)[]} */
    const tileColor = new Array(count).fill(null);
    /** @type {{ x: number, y: number, homeX: number, homeY: number, fromX: number, fromY: number, fromAngle: number, vx: number, vy: number, angle: number, spin: number, r: number, local: Float64Array, color: number, rest: number, asleep: boolean }[]} */
    const shards = [];
    const drawQuad = new Float64Array(8);
    // Reset shards flies every bit home over a fixed time ramp.
    let reversing = false;
    let reverseT = 0;

    // Per-tile state: where it is, and how hot it is (0..1).
    /** @type {number[]} */
    const centreX = [];
    /** @type {number[]} */
    const centreY = [];
    /** @type {number[]} */
    const heat = [];
    for (let index = 0; index < count; index++) {
        const col = index % COLS;
        const row = FLOOR(index / COLS);
        centreX[index] = left + col * (tile + GAP) + tile / 2;
        centreY[index] = top + row * (tile + GAP) + tile / 2;
        heat[index] = 0;
    }
    // -1 rather than nil: an index no tile has.
    let hovered = -1;

    /**
     * @param {number} nx
     * @param {number} ny
     * @returns {number}
     */
    function tileAt(nx, ny) {
        const px = nx * width;
        const py = ny * height;
        for (let index = 0; index < count; index++) {
            const half = tile / 2;
            if (ABS(px - centreX[index]) <= half && ABS(py - centreY[index]) <= half) {
                return index;
            }
        }
        return -1;
    }

    /** @param {number} index @returns {boolean} */
    function shatter(index) {
        if (shattered[index]) {
            return false;
        }
        shattered[index] = true;
        const face = tileColor[index] || [140, 140, 140];
        for (const piece of patterns[index]) {
            const dx = piece.cx;
            const dy = piece.cy;
            const len = MAX(1, SQRT(dx * dx + dy * dy));
            const speed = SHARD_IMPULSE * (0.6 + patternRandom() * 0.8);
            shards.push({
                x: centreX[index] + dx,
                y: centreY[index] + dy,
                homeX: centreX[index] + dx,
                homeY: centreY[index] + dy,
                fromX: 0,
                fromY: 0,
                fromAngle: 0,
                vx: (dx / len) * speed + (patternRandom() - 0.5) * 40,
                vy: (dy / len) * speed - 80 - patternRandom() * 80,
                angle: 0,
                spin: piece.spin,
                r: piece.radius,
                local: piece.local,
                color: pixel(shade(face, piece.shade), 255),
                rest: 0,
                asleep: false,
            });
        }
        dirty = true;
        return true;
    }

    /** Starts the reverse time ramp; the tiles reappear when every bit is home. */
    /** @returns {boolean} */
    function resetShatter() {
        if (reversing) {
            return false;
        }
        let any = false;
        for (let index = 0; index < count; index++) {
            if (shattered[index]) {
                any = true;
            }
        }
        if (!any) {
            return false;
        }
        for (const s of shards) {
            s.fromX = s.x;
            s.fromY = s.y;
            s.fromAngle = s.angle;
            s.vx = 0;
            s.vy = 0;
            s.spin = 0;
            s.rest = 0;
            s.asleep = false;
        }
        reversing = true;
        reverseT = 0;
        dirty = true;
        return true;
    }

    return {
        /** @param {number} size @param {number} drop @param {number} depth */
        configure(size, drop, depth) {
            lightSize = MIN(1, MAX(0, size));
            falloff = MIN(1, MAX(0, drop));
            bevel = MIN(1, MAX(0, depth));
            dirty = true;
        },

        resetShatter,

        /** @param {number} dt @returns {boolean} */
        step(dt) {
            let stepped = false;
            for (let index = 0; index < count; index++) {
                const target = index === hovered ? 1 : 0;
                if (heat[index] !== target) {
                    const rate = target > heat[index] ? HEAT_UP : HEAT_DOWN;
                    let next = heat[index] + (target > heat[index] ? rate * dt : -rate * dt);
                    if ((target > heat[index] && next >= target) || (target < heat[index] && next <= target)) {
                        next = target;
                    }
                    heat[index] = MIN(1, MAX(0, next));
                    stepped = true;
                }
                // A warm tile shakes, so the frame has to keep coming even once the ramp settles.
                if (heat[index] > 0.01) {
                    stepped = true;
                }
            }
            if (reversing) {
                reverseT = MIN(1, reverseT + dt / SHARD_RETURN_SECONDS);
                const t = reverseT * reverseT * (3 - 2 * reverseT);
                for (const s of shards) {
                    s.x = s.fromX + (s.homeX - s.fromX) * t;
                    s.y = s.fromY + (s.homeY - s.fromY) * t;
                    s.angle = s.fromAngle * (1 - t);
                }
                stepped = true;
                if (reverseT >= 1) {
                    reversing = false;
                    shards.length = 0;
                    for (let index = 0; index < count; index++) {
                        shattered[index] = false;
                    }
                    dirty = true;
                }
            } else {
            const clamped = MIN(dt, 1 / 20);
            let moving = 0;
            for (const s of shards) {
                if (!s.asleep) {
                    moving += 1;
                }
            }
            if (moving > 0) {
                for (const s of shards) {
                    if (s.asleep) {
                        continue;
                    }
                    s.vy += SHARD_GRAVITY * clamped;
                    s.vx *= SHARD_DAMPING;
                    s.x += s.vx * clamped;
                    s.y += s.vy * clamped;
                    s.angle += s.spin * clamped;
                    if (s.x < s.r) {
                        s.x = s.r;
                        s.vx = ABS(s.vx) * SHARD_RESTITUTION;
                    } else if (s.x > width - s.r) {
                        s.x = width - s.r;
                        s.vx = -ABS(s.vx) * SHARD_RESTITUTION;
                    }
                    if (s.y < s.r) {
                        s.y = s.r;
                        s.vy = ABS(s.vy) * SHARD_RESTITUTION;
                    } else if (s.y > height - s.r) {
                        s.y = height - s.r;
                        s.vy = -ABS(s.vy) * SHARD_RESTITUTION;
                        s.vx *= 0.9;
                        s.spin *= 0.9;
                    }
                    if (ABS(s.vx) < SHARD_SLEEP_SPEED && ABS(s.vy) < SHARD_SLEEP_SPEED) {
                        s.rest += clamped;
                        if (s.rest > SHARD_SLEEP_AFTER) {
                            s.asleep = true;
                            s.vx = 0;
                            s.vy = 0;
                            s.spin = 0;
                        }
                    } else {
                        s.rest = 0;
                    }
                    stepped = true;
                }
                // Two passes of circle separation is enough for these little bits.
                for (let pass = 0; pass < 2; pass += 1) {
                    for (let i = 0; i < shards.length; i += 1) {
                        const a = shards[i];
                        if (a.asleep) {
                            continue;
                        }
                        for (let j = 0; j < shards.length; j += 1) {
                            if (i === j) {
                                continue;
                            }
                            const b = shards[j];
                            const dx = b.x - a.x;
                            const dy = b.y - a.y;
                            const min = a.r + b.r;
                            const d2 = dx * dx + dy * dy;
                            if (d2 >= min * min || d2 < 0.0001) {
                                continue;
                            }
                            const d = SQRT(d2);
                            const nx = dx / d;
                            const ny = dy / d;
                            const pen = (min - d) * 0.5;
                            a.x -= nx * pen;
                            a.y -= ny * pen;
                            if (!b.asleep) {
                                b.x += nx * pen;
                                b.y += ny * pen;
                            }
                            const rvx = b.vx - a.vx;
                            const rvy = b.vy - a.vy;
                            const vn = rvx * nx + rvy * ny;
                            if (vn < 0) {
                                const impulse = -(1 + SHARD_RESTITUTION) * vn * 0.5;
                                a.vx -= nx * impulse;
                                a.vy -= ny * impulse;
                                if (!b.asleep) {
                                    b.vx += nx * impulse;
                                    b.vy += ny * impulse;
                                }
                            }
                            a.asleep = false;
                            a.rest = 0;
                        }
                    }
                }
            }
            }
            if (dirty) {
                dirty = false;
                return true;
            }
            return stepped;
        },

        /** @param {number} nx @param {number} ny */
        pointerDown(nx, ny) {
            lightX = nx * width;
            lightY = ny * height;
            if (!reversing) {
                const index = tileAt(nx, ny);
                if (index >= 0) {
                    shatter(index);
                }
            }
            dirty = true;
        },

        /** @param {number} nx @param {number} ny */
        pointerMove(nx, ny) {
            lightX = nx * width;
            lightY = ny * height;
            hovered = tileAt(nx, ny);
            dirty = true;
        },

        pointerUp() {},

        paint() {
            words.fill(0);

            const base = parse(resolve("surface-2"));
            const lift = parse(resolve("text-weaker"));
            const socket = pixel(shade(base, 0.16), 255);

            const dirWeight = 1 - lightSize * 0.62;
            const power = 0.7 + falloff * 2.6;
            const rimWidth = FLOOR(1 + bevel * 5);
            const socketPad = FLOOR(bevel * 4);
            const facePad = socketPad + 2;
            const specRadius = 3 + lightSize * 11;

            // Who each hot tile warms: a soft inverse-square in tile space.
            /** @type {number[]} */
            const warm = [];
            for (let index = 0; index < count; index++) {
                warm[index] = 0;
            }
            for (let source = 0; source < count; source++) {
                const h = heat[source];
                if (h > 0.01) {
                    for (let target = 0; target < count; target++) {
                        if (target !== source) {
                            const dx = centreX[source] - centreX[target];
                            const dy = centreY[source] - centreY[target];
                            warm[target] += (h * 0.9) / (1 + (SQRT(dx * dx + dy * dy) / 78) ** 2);
                        }
                    }
                }
            }

            for (let index = 0; index < count; index++) {
                const col = index % COLS;
                const row = FLOOR(index / COLS);
                let x = left + col * (tile + GAP);
                let y = top + row * (tile + GAP);
                let cx = centreX[index];
                let cy = centreY[index];

                const dx = lightX - cx;
                const dy = lightY - cy;
                const flat = SQRT(dx * dx + dy * dy);
                const len = MAX(1, SQRT(flat * flat + LIGHT_Z * LIGHT_Z));
                const hx = dx / len;
                const hy = dy / len;
                const hz = LIGHT_Z / len;

                const atten = MIN(1, MAX(0.04, 1 / (1 + (flat / REACH) ** power)));

                // Its own heat, plus what its neighbours are throwing at it.
                const own = heat[index];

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
                const cast = MIN(1, MAX(0, warm[index]));
                const ember = blackbody(own);
                const neighbour = blackbody(MIN(1, MAX(0.25, cast)));

                let face = shade(base, 0.34 + (0.72 * hz + 0.2) * atten);
                face = mix(face, neighbour, cast * 0.5);
                face = mix(face, ember, own * 0.92);
                tileColor[index] = face;
                if (shattered[index]) {
                    continue;
                }

                // The halo: a wide, soft radial glow under the tile, then a tighter warm core, so
                // an ember bleeds into the field around it instead of sitting in a square.
                if (own > 0.03) {
                    const spread = tile * 0.55 + 34 * own;
                    const hole = [x, y, x + tile, y + tile];
                    glow(frame, width, height, cx, cy, spread, ember, 0.14 + 0.4 * own, hole);
                    glow(frame, width, height, cx, cy, tile * 0.4 + 8 * own, ember, 0.2 + 0.5 * own, hole);
                }

                rect(words, width, height, x, y, tile, tile, socket);

                const faceFill = pixel(face, 255);
                rect(words, width, height, x + facePad, y + facePad, tile - 2 * facePad, tile - 2 * facePad, faceFill);

                const topK = 1 + (MAX(0, -hy) * 1.5 - MAX(0, hy) * 0.55) * dirWeight * atten;
                const bottomK = 1 + (MAX(0, hy) * 1.5 - MAX(0, -hy) * 0.55) * dirWeight * atten;
                const leftK = 1 + (MAX(0, -hx) * 1.5 - MAX(0, hx) * 0.55) * dirWeight * atten;
                const rightK = 1 + (MAX(0, hx) * 1.5 - MAX(0, -hx) * 0.55) * dirWeight * atten;

                const span = tile - 2 * facePad;
                const rimTop = mix(shade(face, topK), ember, own * 0.7);
                const rimBottom = mix(shade(face, bottomK), ember, own * 0.7);
                const rimLeft = mix(shade(face, leftK), ember, own * 0.7);
                const rimRight = mix(shade(face, rightK), ember, own * 0.7);
                rect(words, width, height, x + facePad, y + facePad, span, rimWidth, pixel(rimTop, 255));
                rect(words, width, height, x + facePad, y + tile - facePad - rimWidth, span, rimWidth, pixel(rimBottom, 255));
                rect(words, width, height, x + facePad, y + facePad, rimWidth, span, pixel(rimLeft, 255));
                rect(words, width, height, x + tile - facePad - rimWidth, y + facePad, rimWidth, span, pixel(rimRight, 255));

                // Specular from the pointer, dimmer while the tile glows: it is lit from within.
                const sx = cx + hx * tile * 0.24;
                const sy = cy + hy * tile * 0.24;
                glow(frame, width, height, sx, sy, specRadius * 2.3, lift, 0.16 + 0.26 * atten);
                glow(frame, width, height, sx, sy, specRadius, mix([255, 255, 255], ember, own * 0.8), 0.22 + 0.55 * atten);
            }
            for (const s of shards) {
                const cos = Math.cos(s.angle);
                const sin = Math.sin(s.angle);
                const local = s.local;
                for (let i = 0; i < 4; i += 1) {
                    const lx = local[i * 2];
                    const ly = local[i * 2 + 1];
                    drawQuad[i * 2] = s.x + lx * cos - ly * sin;
                    drawQuad[i * 2 + 1] = s.y + lx * sin + ly * cos;
                }
                fillPoly(words, width, height, drawQuad, s.color);
            }
            return frame;
        },
    };
}

module.exports = { new: makeStage };