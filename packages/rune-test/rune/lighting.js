"use strict";
// Hoisted once: under an interpreter a Math.* call is a property lookup on a global object plus
// a call, and in a per-pixel loop that is a large share of the cost.
const FLOOR = Math.floor;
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
 */

const COLS = 4;
const ROWS = 3;
const GAP = 12;
const LIGHT_Z = 130;
const REACH = 150;
const HEAT_UP = 1.1; // per second: about 0.91 s from cold to full
const HEAT_DOWN = 0.45; // per second: about 2.22 s from full to cold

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

    return {
        /** @param {number} size @param {number} drop @param {number} depth */
        configure(size, drop, depth) {
            lightSize = MIN(1, MAX(0, size));
            falloff = MIN(1, MAX(0, drop));
            bevel = MIN(1, MAX(0, depth));
            dirty = true;
        },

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

                // The halo: a wide, soft radial glow under the tile, then a tighter warm core, so
                // an ember bleeds into the field around it instead of sitting in a square.
                if (own > 0.03) {
                    const spread = tile * 0.55 + 34 * own;
                    const hole = [x, y, x + tile, y + tile];
                    glow(frame, width, height, cx, cy, spread, ember, 0.14 + 0.4 * own, hole);
                    glow(frame, width, height, cx, cy, tile * 0.4 + 8 * own, ember, 0.2 + 0.5 * own, hole);
                }

                rect(words, width, height, x, y, tile, tile, socket);

                let face = shade(base, 0.34 + (0.72 * hz + 0.2) * atten);
                face = mix(face, neighbour, cast * 0.5);
                face = mix(face, ember, own * 0.92);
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
            return frame;
        },
    };
}

module.exports = { new: makeStage };