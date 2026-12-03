"use strict";
// Hoisted once: under an interpreter a Math.* call is a property lookup on a global object plus
// a call, and in a per-pixel loop that is a large share of the cost.
const FLOOR = Math.floor;
const SQRT = Math.sqrt;
const MAX = Math.max;
const MIN = Math.min;
const ABS = Math.abs;
const LOG = Math.log;
// A slider, because the contract has none: a tiny Images surface drawn like the field (a track,
// a filled portion and a knob) whose pointer-drag sets a 0..1 value. The panel stacks three of
// them under the Bevel stage and hands the values to it.

/**
 * @typedef {Object} Slider
 * @property {() => Uint8Array} paint A frame of `width * height * 4` RGBA bytes.
 * @property {(nx: number) => void} drag Sets the value from a normalized pointer x.
 * @property {() => number} value The current 0..1 value.
 * @property {() => number} version Bumps on every value change.
 * @property {() => ImageId | null} surface The live surface, when the host allocated one.
 */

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
 * One opaque pixel as the four RGBA bytes a row repeats.
 * @param {number[]} color
 * @param {number} alpha
 * @returns {number} packed RGBA word
 */
function pixel(color, alpha) {
    return (FLOOR(color[0] + 0.5) & 255) + (FLOOR(color[1] + 0.5) & 255) * 256 + (FLOOR(color[2] + 0.5) & 255) * 65536 + alpha * 16777216;
}


/**
 * @param {ImagesService} images
 * @param {(token: SemanticToken | HexColor) => string} resolve
 * @param {number} width
 * @param {number} height
 * @param {number} initial
 * @returns {Slider}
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
 * @param {any} images
 * @param {(token: SemanticToken | HexColor) => string} resolve
 * @param {number} width
 * @param {number} height
 * @param {number} initial
 */
function make(images, resolve, width, height, initial) {
    const frame = new Uint8Array(width * height * 4);
    const words = new Uint32Array(frame.buffer);
    let value = MIN(1, MAX(0, initial));
    let version = 0;
    const surface = images.CreateSurface(width, height);

    return {
        surface() {
            return surface;
        },

        value() {
            return value;
        },

        version() {
            return version;
        },

        /** @param {number} nx */
        drag(nx) {
            const next = MIN(1, MAX(0, nx));
            if (next !== value) {
                value = next;
                version += 1;
            }
        },

        paint() {
            words.fill(0);
            const track = parse(resolve("surface-3"));
            const filled = parse(resolve("accent"));
            const knob = parse(resolve("text-strong"));
            const mid = (height - 4) / 2;

            rect(words, width, height, 0, mid, width, 4, pixel(track, 255));
            rect(words, width, height, 0, mid, width * value, 4, pixel(filled, 255));

            const knobW = 10;
            const x = value * (width - knobW);
            rect(words, width, height, x, 0, knobW, height, pixel(knob, 255));
            // A hollow centre, so the knob reads as a handle rather than a block.
            const dot = parse(resolve("bg-base"));
            rect(words, width, height, x + 3, height / 2 - 2, 4, 4, pixel(dot, 255));
            return frame;
        },
    };
}

module.exports = { new: make };