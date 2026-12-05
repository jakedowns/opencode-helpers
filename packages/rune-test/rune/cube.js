"use strict";
// A rotating cube with six coloured faces at half alpha. Each face is a quad projected with
// a perspective divide, sorted back to front, and scanline-filled with alpha blending over
// whatever is already in the buffer — so you see the far faces through the near ones.
//
// Three things here are about the interpreter the plugin runs under rather than the maths: the
// blend reads and writes whole 32-bit words through two 65,536-entry lookup tables (a face's
// source colour is constant, so its half of every blended pixel depends only on the destination
// pair of bytes), the frame is cleared through a 32-bit word view, because `fill` on 64,000
// words is a quarter of the work of `fill` on 256,000 bytes, and `Uint8Array.set` per row is
// the slowest of the three.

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
 * Per face colour: two 16-bit tables. The low one maps a destination `r,g` pair to the blended
 * pair, the high one maps `b,a`. The arithmetic is exactly the byte loop's
 * `floor((colour*128 + dst*127) / 255)`, so the pixels are unchanged.
 * @type {Record<string, Uint16Array[]>}
 */
const PAIR_LUTS = Object.create(null);

/**
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @param {number} alpha
 * @returns {Uint16Array[]}
 */
function buildPair(r, g, b, alpha) {
    const inverse = 255 - alpha;
    // One 256-entry divide per channel, then the 64k pair table is just packing: a divide is
    // far dearer than the mask and shift, and there are 256 times fewer of them this way.
    const chR = new Uint32Array(256);
    const chG = new Uint32Array(256);
    const chB = new Uint32Array(256);
    const chA = new Uint32Array(256);
    const ra = (r & 255) * alpha;
    const ga = (g & 255) * alpha;
    const ba = (b & 255) * alpha;
    for (let k = 0; k < 256; k++) {
        chR[k] = (ra + k * inverse) / 255;
        chG[k] = (ga + k * inverse) / 255;
        chB[k] = (ba + k * inverse) / 255;
        chA[k] = MIN(255, FLOOR(alpha + (k * inverse) / 255));
    }
    const lo = new Uint16Array(65536);
    const hi = new Uint16Array(65536);
    for (let k = 0; k < 65536; k++) {
        lo[k] = chR[k & 255] | (chG[k >>> 8] << 8);
        hi[k] = chB[k & 255] | (chA[k >>> 8] << 8);
    }
    return [lo, hi];
}

/**
 * One convex quad, filled by scanline with alpha blending. Points are four x,y pairs, flat.
 * Only the row's leftmost and rightmost crossing are ever used, so they come from a min and a
 * max rather than from sorting a fresh array on every scanline.
 * @param {number} width
 * @param {number} height
 * @param {Float64Array} quad flat x,y pairs: four corners
 * @param {Vec3} color
 * @param {number} alpha
 * @param {Uint32Array} words the frame, four bytes at a time
 */
function fillQuad(width, height, quad, color, alpha, words) {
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

    // The blend is per channel: out = floor((colour*alpha + dst*(255-alpha)) / 255). The source
    // is constant for a face, so the whole mapping from a destination pair of bytes to an output
    // pair is a table; it is built on the face's first frame and reused after that.
    const key = (color[0] & 255) + "," + (color[1] & 255) + "," + (color[2] & 255);
    let pair = PAIR_LUTS[key];
    if (pair === undefined) {
        pair = buildPair(color[0], color[1], color[2], alpha);
        PAIR_LUTS[key] = pair;
    }
    const lutLo = pair[0];
    const lutHi = pair[1];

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
            let wi = y * width + from;
            for (let x = from; x <= to; x++) {
                const dst = words[wi];
                words[wi] = lutLo[dst & 65535] | (lutHi[dst >>> 16] << 16);
                wi += 1;
            }
        }
    }
}

/**
 * @param {number} width
 * @param {number} height
 * @returns {Stage}
 */
function makeStage(width, height, cameraScale = 1) {
    // Keep the cube's screen-relative size at every render resolution: the focal length
    // scales with the buffer, so the camera zooms out exactly as the buffer shrinks.
    const focal = FOCAL * cameraScale;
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
                const scale = focal / depth;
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
                fillQuad(width, height, quad, FACES[f].color, ALPHA, words);
            }

            return frame;
        },
    };
}

module.exports = { new: makeStage };
