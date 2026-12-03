"use strict";
// Hoisted once: under an interpreter a Math.* call is a property lookup on a global object plus
// a call, and in a per-pixel loop that is a large share of the cost.
const FLOOR = Math.floor;
const SQRT = Math.sqrt;
const MAX = Math.max;
const MIN = Math.min;
const ABS = Math.abs;
const LOG = Math.log;
// Blocks that fall: a tiny axis-aligned simulation with impulses, walls, a floor and
// sleeping bodies. It knows nothing about Rune — it works in pixels, and `paint` writes a
// straight-alpha RGBA frame the panel hands to `Images.UpdateRgba`.

/** @typedef {"logo" | "guy"} Kind */

/**
 * @typedef {Object} Block
 * @property {number} x
 * @property {number} y
 * @property {number} w
 * @property {number} h
 * @property {number} vx
 * @property {number} vy
 * @property {boolean} loose
 * @property {boolean} asleep
 * @property {number} rest
 * @property {Kind} kind
 */

/**
 * @typedef {Object} World
 * @property {number} width
 * @property {number} height
 * @property {number} cell
 * @property {(dt: number) => boolean} step
 * @property {() => Uint8Array} paint
 * @property {(nx: number, ny: number) => void} pointerDown
 * @property {(nx: number, ny: number) => void} pointerMove
 * @property {() => void} pointerUp
 * @property {() => void} reset
 * @property {() => boolean} popGuy
 * @property {() => void} knockAll
 * @property {() => boolean} guyOut
 * @property {() => number} looseCount
 */

// The OpenCode E, five wide and seven tall. 1 draws a block.
const E = [
    [1, 1, 1, 1, 1],
    [1, 0, 0, 0, 0],
    [1, 0, 0, 0, 0],
    [1, 1, 1, 1, 0],
    [1, 0, 0, 0, 0],
    [1, 0, 0, 0, 0],
    [1, 1, 1, 1, 1],
];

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
const GRAVITY = 1400;
const RESTITUTION = 0.34;
const DAMPING = 0.998;
const SLEEP_SPEED = 10;
const SLEEP_AFTER = 0.35;
// A contact slower than this is inelastic: the bodies are still pushed apart, but nothing is
// bounced off them. Without it gravity's 23 px/s per frame was reflected straight back out of
// every wall and every stacked contact, so a "resting" pile kept 10 bodies awake at 0.5 px a
// frame for as long as it was left running and never slept.
const CONTACT_SPEED = 60;

/**
 * "#RRGGBB" or "#RRGGBBAA" as the four bytes a pixel takes.
 * @param {string} hex
 * @returns {number}
 */
function rgba(hex) {
    const r = parseInt(hex.slice(1, 3), 16) || 0;
    const g = parseInt(hex.slice(3, 5), 16) || 0;
    const b = parseInt(hex.slice(5, 7), 16) || 0;
    const a = hex.length >= 9 ? parseInt(hex.slice(7, 9), 16) || 255 : 255;
    return r + g * 256 + b * 65536 + a * 16777216;
}


/**
 * @param {Block} a
 * @param {Block} b
 * @returns {boolean}
 */
function overlaps(a, b) {
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/**
 * @param {number} width
 * @param {number} height
 * @param {number} cell
 * @param {(token: SemanticToken | HexColor) => string} resolve
 * @returns {World}
 */
function makeWorld(width, height, cell, resolve) {
    const bufferSize = width * height * 4;
    const frame = new Uint8Array(bufferSize);
    const words = new Uint32Array(frame.buffer);
    /** @type {Block[]} */
    const blocks = [];
    /** @type {Block | null} */
    let guy = null;
    let pressing = false;

    /**
     * @param {number} x
     * @param {number} y
     * @returns {Block | null}
     */
    function blockAt(x, y) {
        for (const b of blocks) {
            if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
                return b;
            }
        }
        return null;
    }

    function rebuild() {
        blocks.length = 0;
        guy = null;
        const gap = 2;
        const side = cell - gap;
        const gridW = 5 * cell;
        const gridH = 7 * cell;
        const left = (width - gridW) / 2;
        const top = (height - gridH) / 2;
        for (let row = 0; row < E.length; row++) {
            for (let col = 0; col < E[row].length; col++) {
                if (E[row][col] === 1) {
                    blocks.push({
                        x: left + col * cell + gap / 2,
                        y: top + row * cell + gap / 2,
                        w: side,
                        h: side,
                        vx: 0,
                        vy: 0,
                        loose: false,
                        asleep: true,
                        rest: 0,
                        kind: "logo",
                    });
                }
            }
        }
        // The little guy waits inside the E's middle bar, out of sight and out of the way.
        guy = {
            x: left + 2 * cell + gap / 2,
            y: top + 3 * cell + gap / 2,
            w: side,
            h: side,
            vx: 0,
            vy: 0,
            loose: false,
            asleep: true,
            rest: 0,
            kind: "guy",
        };
    }

    rebuild();

    function reset() {
        rebuild();
    }

    /** @returns {boolean} */
    function guyOut() {
        return guy !== null && guy.loose;
    }

    /** @returns {number} */
    function looseCount() {
        let n = 0;
        for (const b of blocks) {
            if (b.loose) {
                n += 1;
            }
        }
        if (guy !== null && guy.loose) {
            n += 1;
        }
        return n;
    }

    /** @returns {boolean} */
    function popGuy() {
        const g = guy;
        if (g === null) {
            return false;
        }
        if (g.loose) {
            return false;
        }
        g.loose = true;
        g.asleep = false;
        g.vy = -620;
        g.vx = 220;
        blocks.push(g);
        guy = null;
        return true;
    }

    /**
     * @param {number} nx
     * @param {number} ny
     */
    function pointerDown(nx, ny) {
        pressing = true;
        const px = nx * width;
        const py = ny * height;
        const hit = blockAt(px, py);
        if (hit !== null) {
            hit.loose = true;
            hit.asleep = false;
            const dx = hit.x + hit.w / 2 - px;
            const dy = hit.y + hit.h / 2 - py;
            const len = MAX(1, SQRT(dx * dx + dy * dy));
            hit.vx = (dx / len) * 260 + (px - width / 2) * 2.2;
            hit.vy = (dy / len) * 160 - 260;
            return;
        }
        // Nothing under the pointer: a shove for whatever is already loose.
        for (const b of blocks) {
            if (b.loose) {
                const bx = b.x + b.w / 2 - px;
                const by = b.y + b.h / 2 - py;
                const d2 = bx * bx + by * by;
                if (d2 < 90 * 90) {
                    const d = MAX(1, SQRT(d2));
                    b.asleep = false;
                    b.vx = (bx / d) * 420;
                    b.vy = (by / d) * 320 - 160;
                }
            }
        }
    }

    /**
     * @param {number} nx
     * @param {number} ny
     */
    function pointerMove(nx, ny) {
        if (!pressing) {
            return;
        }
        const px = nx * width;
        const py = ny * height;
        for (const b of blocks) {
            if (b.loose) {
                const bx = b.x + b.w / 2 - px;
                const by = b.y + b.h / 2 - py;
                const d2 = bx * bx + by * by;
                if (d2 < 34 * 34 && d2 > 1) {
                    const d = SQRT(d2);
                    b.asleep = false;
                    b.vx += (bx / d) * 900 * 0.016;
                    b.vy += (by / d) * 900 * 0.016;
                }
            }
        }
    }

    function pointerUp() {
        pressing = false;
    }

    function knockAll() {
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
        if (guy !== null) {
            popGuy();
            knockAll();
        }
    }

    /**
     * @param {Block} a
     * @param {Block} b
     */
    function resolvePair(a, b) {
        if (!overlaps(a, b)) {
            return;
        }
        const penX = MIN(a.x + a.w - b.x, b.x + b.w - a.x);
        const penY = MIN(a.y + a.h - b.y, b.y + b.h - a.y);
        if (penX <= 0 || penY <= 0) {
            return;
        }
        const bounce = ABS(a.vx) > CONTACT_SPEED || ABS(a.vy) > CONTACT_SPEED;
        if (penX < penY) {
            const dir = a.x + a.w / 2 < b.x + b.w / 2 ? -1 : 1;
            a.x += dir * penX;
            if (b.loose && !b.asleep) {
                b.x -= dir * penX * 0.5;
            }
            a.vx = a.vx * 0.6 + (bounce ? dir * 90 : 0);
        } else {
            const dir = a.y + a.h / 2 < b.y + b.h / 2 ? -1 : 1;
            a.y += dir * penY;
            if (b.loose && !b.asleep) {
                b.y -= dir * penY * 0.5;
            }
            // Inelastic: absorb the closing speed instead of bouncing. Gravity adds 23 px/s a
            // frame to everything, so a stacked body kept a permanent vy of 10-30 and the sleep
            // test (|vy| < SLEEP_SPEED) was never true, even once it had stopped moving.
            a.vy = bounce ? a.vy * 0.55 + dir * 40 : 0;
            a.vx *= 0.96;
        }
    }

    /**
     * Keeps one awake body inside the field, reflecting it off the wall it met.
     *
     * This has to run after the pair passes as well as before them: `resolvePair` pushes a body
     * out by the whole overlap, so a body squeezed against a wall was shoved back out on every
     * frame and could end a step (or fall asleep) several tens of pixels outside the field,
     * where `paint` clips it and nothing ever brings it back.
     * @param {Block} b
     */
    function contain(b) {
        if (b.x < 0) {
            b.x = 0;
            b.vx = ABS(b.vx) > CONTACT_SPEED ? ABS(b.vx) * RESTITUTION : 0;
        } else if (b.x + b.w > width) {
            b.x = width - b.w;
            b.vx = ABS(b.vx) > CONTACT_SPEED ? -ABS(b.vx) * RESTITUTION : 0;
        }
        if (b.y < 0) {
            b.y = 0;
            b.vy = ABS(b.vy) > CONTACT_SPEED ? ABS(b.vy) * RESTITUTION : 0;
        } else if (b.y + b.h > height) {
            b.y = height - b.h;
            b.vy = ABS(b.vy) > CONTACT_SPEED ? -ABS(b.vy) * RESTITUTION : 0;
            b.vx *= 0.9;
        }
    }

    /**
     * @param {number} dt
     * @returns {boolean}
     */
    function step(dt) {
        const clamped = MIN(dt, 1 / 20);
        let awake = 0;
        for (const b of blocks) {
            if (b.loose && !b.asleep) {
                awake += 1;
            }
        }
        if (awake === 0) {
            return false;
        }

        for (const b of blocks) {
            if (b.loose && !b.asleep) {
                b.vy += GRAVITY * clamped;
                b.vx *= DAMPING;
                b.x += b.vx * clamped;
                b.y += b.vy * clamped;
            }
        }

        for (const b of blocks) {
            if (b.loose && !b.asleep) {
                contain(b);
            }
        }

        for (let pass = 0; pass < 2; pass++) {
            for (let i = 0; i < blocks.length; i++) {
                const a = blocks[i];
                if (a.loose && !a.asleep) {
                    for (let j = 0; j < blocks.length; j++) {
                        if (i !== j) {
                            resolvePair(a, blocks[j]);
                        }
                    }
                }
            }
        }

        // The pair passes can shove a body through a wall; no frame may end outside the field.
        for (const b of blocks) {
            if (b.loose && !b.asleep) {
                contain(b);
            }
        }

        for (const b of blocks) {
            if (b.loose && !b.asleep) {
                if (ABS(b.vx) < SLEEP_SPEED && ABS(b.vy) < SLEEP_SPEED) {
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
        }
        return true;
    }

    /** @returns {Uint8Array} */
    function paint() {
        words.fill(0);
        const ink = rgba(resolve("text-strong"));
        const accent = rgba(resolve("accent"));
        const hollow = rgba(resolve("bg-base"));
        for (const b of blocks) {
            const pixel = b.kind === "guy" ? ink : b.loose ? accent : ink;
            rect(words, width, height, b.x, b.y, b.w, b.h, pixel);
            if (b.kind === "guy" && b.w >= 12) {
                const eye = MAX(2, FLOOR(b.w / 5));
                const eyeY = b.y + FLOOR(b.h * 0.3);
                rect(words, width, height, b.x + FLOOR(b.w * 0.22), eyeY, eye, eye, hollow);
                rect(words, width, height, b.x + FLOOR(b.w * 0.62), eyeY, eye, eye, hollow);
            }
        }
        return frame;
    }

    return {
        width,
        height,
        cell,
        step,
        paint,
        pointerDown,
        pointerMove,
        pointerUp,
        reset,
        popGuy,
        knockAll,
        guyOut,
        looseCount,
    };
}

module.exports = { new: makeWorld };