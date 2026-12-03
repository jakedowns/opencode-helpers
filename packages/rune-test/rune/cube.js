"use strict";
// A rotating cube with six coloured faces at half alpha. Each face is a quad projected with
// a perspective divide, sorted back to front, and scanline-filled with alpha blending over
// whatever is already in the buffer — so you see the far faces through the near ones.
//
// Two things here are about the interpreter the plugin runs under rather than the maths: the
// blend is written out in the pixel loop instead of calling a helper (a call costs about as much
// as the blend), and the frame is cleared through a 32-bit word view, because `fill` on 64,000
// words is a quarter of the work of `fill` on 256,000 bytes and `Uint8Array.set` per row is the
// slowest of the three.

/**
 * @typedef {Object} Stage
 * @property {(dt: number) => boolean} step
 * @property {() => Uint8Array} paint A frame of `width * height * 4` RGBA bytes.
 * @property {(nx: number, ny: number) => void} pointerDown
 * @property {(nx: number, ny: number) => void} pointerMove
 * @property {() => void} pointerUp
 */

/** @typedef {number[]} Vec3 */
/** @typedef {{ corners: number[], color: Vec3 }} FaceDef */

// Hoisted once: `Math.floor(x)` is a property lookup on a global object plus a call, and in a
// per-pixel loop that is a large share of the cost.
const FLOOR = Math.floor;
const MIN = Math.min;
const MAX = Math.max;
const CEIL = Math.ceil;

const ALPHA = 128;
const FOCAL = 420;
const CAMERA = 5;

/** @type {Vec3[]} */
const CORNERS = [
    [-1, -1, -1],
    [1, -1, -1],
    [1, 1, -1],
    [-1, 1, -1],
    [-1, -1, 1],
    [1, -1, 1],
    [1, 1, 1],
    [-1, 1, 1],
];

// Luau's corner lists count from 1; these are the same corners counted from 0.
/** @type {FaceDef[]} */
const FACES = [
    { corners: [0, 1, 2, 3], color: [92, 156, 240] },
    { corners: [4, 5, 6, 7], color: [240, 120, 92] },
    { corners: [0, 1, 5, 4], color: [120, 220, 150] },
    { corners: [3, 2, 6, 7], color: [232, 194, 96] },
    { corners: [1, 2, 6, 5], color: [170, 130, 240] },
    { corners: [0, 3, 7, 4], color: [92, 210, 220] },
];

/** The same six faces' corner indices, which the per-frame loop reads. */
const FACE_CORNERS = FACES.map((face) => face.corners);
const FACE_COUNT = FACES.length;

/**
 * One convex quad, filled by scanline with alpha blending. Points are four x,y pairs, flat.
 * Only the row's leftmost and rightmost crossing are ever used, so they come from a min and a
 * max rather than from sorting a fresh array on every scanline.
 * @param {Uint8Array} buf
 * @param {number} width
 * @param {number} height
 * @param {Float64Array} quad flat x,y pairs: four corners
 * @param {Vec3} color
 * @param {number} alpha
 */
function fillQuad(buf, width, height, quad, color, alpha) {
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < 4; i++) {
        const y = quad[i * 2 + 1];
        if (y < minY) {
            minY = y;
        }
        if (y > maxY) {
            maxY = y;
        }
    }
    const y0 = MAX(0, FLOOR(minY));
    const y1 = MIN(height - 1, CEIL(maxY));

    // Constant for the whole face, so the pixel loop only multiplies.
    const inverse = 255 - alpha;
    const ra = color[0] * alpha;
    const ga = color[1] * alpha;
    const ba = color[2] * alpha;

    for (let y = y0; y <= y1; y++) {
        let lo = Infinity;
        let hi = -Infinity;
        let hits = 0;
        for (let i = 0; i < 4; i++) {
            const j = i === 3 ? 0 : i + 1;
            const ax = quad[i * 2];
            const ay = quad[i * 2 + 1];
            const bx = quad[j * 2];
            const by = quad[j * 2 + 1];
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
            let at = (y * width + from) * 4;
            for (let x = from; x <= to; x++) {
                const dr = buf[at];
                const dg = buf[at + 1];
                const db = buf[at + 2];
                const da = buf[at + 3];
                // Storing into a Uint8Array truncates toward zero, so a channel in 0..255 keeps
                // its floor for free; only the alpha, which is read back as a number, needs one.
                buf[at] = (ra + dr * inverse) / 255;
                buf[at + 1] = (ga + dg * inverse) / 255;
                buf[at + 2] = (ba + db * inverse) / 255;
                buf[at + 3] = MIN(255, FLOOR(alpha + (da * inverse) / 255));
                at += 4;
            }
        }
    }
}

/**
 * @param {number} width
 * @param {number} height
 * @returns {Stage}
 */
function makeStage(width, height) {
    const frame = new Uint8Array(width * height * 4);
    const words = new Uint32Array(frame.buffer);
    let rx = 0.42;
    let ry = 0.0;

    // Scratch, allocated once and reused: eight projected corners and their depths, the six
    // face depths in draw order, and one flat quad. Nothing here is allocated per frame.
    const px = new Float64Array(CORNERS.length);
    const py = new Float64Array(CORNERS.length);
    const depths = new Float64Array(CORNERS.length);
    const orderDepth = new Float64Array(FACE_COUNT);
    const orderFace = new Int32Array(FACE_COUNT);
    const quad = new Float64Array(8);

    return {
        step(dt) {
            rx += 0.45 * dt;
            ry += 0.78 * dt;
            return true;
        },

        pointerDown() {},
        pointerMove() {},
        pointerUp() {},

        paint() {
            words.fill(0);

            const cosX = Math.cos(rx);
            const sinX = Math.sin(rx);
            const cosY = Math.cos(ry);
            const sinY = Math.sin(ry);

            for (let i = 0; i < CORNERS.length; i++) {
                const v = CORNERS[i];
                // Rotate around Y, then X.
                const x1 = v[0] * cosY + v[2] * sinY;
                const z1 = -v[0] * sinY + v[2] * cosY;
                const y1 = v[1] * cosX - z1 * sinX;
                const z2 = v[1] * sinX + z1 * cosX;
                const depth = z2 + CAMERA;
                const scale = FOCAL / depth;
                px[i] = width / 2 + x1 * scale;
                py[i] = height / 2 + y1 * scale;
                depths[i] = depth;
            }

            // Painter's order: farthest first, so the 0.5 faces layer correctly. An insertion
            // sort over six keys keeps ties in face order, as the array sort did.
            for (let f = 0; f < FACE_COUNT; f++) {
                const c = FACE_CORNERS[f];
                orderDepth[f] = (depths[c[0]] + depths[c[1]] + depths[c[2]] + depths[c[3]]) / 4;
                orderFace[f] = f;
            }
            for (let i = 1; i < FACE_COUNT; i++) {
                const depth = orderDepth[i];
                const face = orderFace[i];
                let j = i - 1;
                while (j >= 0 && orderDepth[j] < depth) {
                    orderDepth[j + 1] = orderDepth[j];
                    orderFace[j + 1] = orderFace[j];
                    j -= 1;
                }
                orderDepth[j + 1] = depth;
                orderFace[j + 1] = face;
            }

            for (let o = 0; o < FACE_COUNT; o++) {
                const f = orderFace[o];
                const c = FACE_CORNERS[f];
                quad[0] = px[c[0]];
                quad[1] = py[c[0]];
                quad[2] = px[c[1]];
                quad[3] = py[c[1]];
                quad[4] = px[c[2]];
                quad[5] = py[c[2]];
                quad[6] = px[c[3]];
                quad[7] = py[c[3]];
                fillQuad(frame, width, height, quad, FACES[f].color, ALPHA);
            }

            return frame;
        },
    };
}

module.exports = { new: makeStage };
