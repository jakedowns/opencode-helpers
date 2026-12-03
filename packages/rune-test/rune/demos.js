"use strict";
// Seven short programmes that each show something the host's JavaScript adds. They run in the
// plugin's own VM: the panel calls one, gets its text back, and prints it. That round trip
// is the test — if a demo runs, the whole host pipeline (JS -> host -> render) works.

/**
 * @typedef {Object} Demo
 * @property {string} id
 * @property {string} title
 * @property {string} note
 * @property {() => string} run
 */

/** @type {Demo[]} */
const DEMOS = [];

/**
 * @param {string} id
 * @param {string} title
 * @param {string} note
 * @param {() => string} run
 */
function add(id, title, note, run) {
    DEMOS.push({ id, title, note, run });
}

add("version", "The VM", "which JavaScript this plugin is running on", function () {
    return `engine = PsychoScript (CommonJS)\nMath.PI = ${Math.PI}\ntask.wait returns seconds; this panel is on the host's frame clock`;
});

add("strings", "Strings", "interpolation, split and length", function () {
    const who = "rune";
    const parts = "blocks-fall-and-pile-up".split("-");
    return `interpolation: hello, ${who} (${1 + 1}) + ${2 * 3}\nsplit: ${parts.length} parts, first = ${parts[0]}\nlength: ${"luau".length} characters`;
});

add("types", "Types", "JSDoc types, checked then erased", function () {
    /**
     * @param {{ x: number, y: number }} p
     * @returns {number}
     */
    function length(p) {
        return Math.sqrt(p.x * p.x + p.y * p.y);
    }
    /**
     * @template T
     * @param {T[]} items
     * @returns {T | undefined}
     */
    function first(items) {
        return items[0];
    }
    const here = { x: 3, y: 4 };
    const words = first(["a", "b"]);
    const numbers = first([10, 20]);
    const empty = first([]);
    return `3-4-5 = ${length(here)}\ntypeof(here) = ${typeof here}\nfirst(words) = ${String(words)}\nfirst(numbers) = ${String(numbers)}\nfirst(empty) = ${String(empty)}`;
});

add("tables", "Objects", "Object.freeze, keys and iteration", function () {
    const ids = new Array(3).fill(0);
    for (let i = 0; i < ids.length; i++) {
        ids[i] = (i + 1) * 10;
    }
    const frozen = Object.freeze({ a: 1, b: 2 });
    // The cast stands in for Luau's `frozen :: any`: the write must still fail at runtime.
    const loose = /** @type {{ a: number }} */ (frozen);
    let raised = false;
    try {
        // "use strict" makes the write to a frozen object throw instead of failing quietly.
        loose.a = 99;
    } catch (err) {
        raised = true;
    }
    const keys = Object.keys(frozen);
    return `fill: ${ids.join(", ")}\nwriting a frozen object raised: ${raised}\niterated: ${keys.join(", ")}`;
});

add("coroutines", "Generators", "yield and resume, the primitive under task.wait", function () {
    function* counter() {
        for (let i = 1; i <= 3; i++) {
            yield i;
        }
        return "done";
    }
    const co = counter();
    const seen = [];
    let step = co.next();
    while (!step.done) {
        seen.push(String(step.value));
        step = co.next();
    }
    return `yielded: ${seen.join(", ")}\nfinished: ${String(step.value)}`;
});

add("errors", "Errors", "try/catch keeps a failure as a value", function () {
    let ok = true;
    let message = "";
    try {
        const nothing = /** @type {any} */ (null);
        void nothing.missing;
    } catch (err) {
        ok = false;
        message = String(err);
    }
    return `try -> ${ok}, ${message}`;
});

add("buffer", "Buffers", "raw bytes, the same path the blocks are drawn through", function () {
    const buf = new Uint8Array(8);
    buf[0] = 255;
    buf[1] = 128;
    buf.set([108, 117, 97, 117], 2);
    const text = String.fromCharCode(buf[2], buf[3], buf[4], buf[5]);
    return `readu8: ${buf[0]}, ${buf[1]}\nreadstring: ${text}\nsize: ${buf.length} bytes`;
});

module.exports = DEMOS;