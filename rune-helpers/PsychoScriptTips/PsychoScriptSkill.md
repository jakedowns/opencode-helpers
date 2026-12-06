---
name: psychoscript-performance
description: Write fast Rune PsychoScript plugins — budget frames in retired instructions, hoist Math.* and closure reads out of hot loops, rasterise through packed 32-bit word views, cull per-pixel work to bounding boxes, avoid allocation in step/paint, and profile with psychoscript-bench. Use when a Rune plugin feels slow, when writing a per-pixel renderer, solver or animation, or when reviewing a plugin's frame cost.
---

# Writing performant PsychoScript

PsychoScript is Rune's JavaScript-ish plugin language. It is **interpreted** by a
bytecode VM, not JIT-compiled like V8. That changes what "fast" means: a single
operation is cheap, but there are a lot of them, and the expensive things are
*property lookups*, *calls*, *branches*, *allocation*, and *closure reads* — not
floating-point arithmetic.

The practical consequence: **delete work before you tune work.** A 20% opcode
saving is nice; skipping 95% of the pixels because they are outside a bounding
box is better.

This skill is distilled from the Rune test bench
(`packages/rune-test`), whose four stages — Blocks, Bevel, Cube, Displacement —
are working examples of every rule below.

---

## 1. The cost model

| Thing | Cost |
|---|---|
| Arithmetic (`+`, `*`, `<`) | cheap; optimise counts, not kinds |
| Local variable read/write | cheap opcode |
| **Closure/upvalue read** | an indirection every time |
| **`obj.field`** | a lookup on every access |
| **Function call** | frame setup; fine once, bad per pixel |
| **`Math.*`** | global property lookup **plus** a call |
| Untyped `Array` element access | boxed, slower than a typed array |
| Typed-array element access | fast, but bounds-checked |
| Allocation (`{}`, `[]`, closure) | GC pressure; never in a frame loop |

Two rules follow directly:

1. **Hoist anything loop-invariant** — including `Math.*` functions, closure
   variables, object fields, and derived constants.
2. **Prefer fewer, wider operations** — one 32-bit word write beats four byte
   writes; one `fill` over a `Uint32Array` beats four over a `Uint8Array`.

### The budget

Measured on the current bench (PS 0.2.1, dev-541): roughly **15–17 million
retired instructions per millisecond**. So:

| Target | Instruction budget per frame |
|---|---:|
| 60 fps | ~270 M |
| 30 fps | ~530 M |
| 120 fps | ~135 M |

Retired **instructions** are the stable metric. Wall time swings with host load
(the bench has seen the same stage take 3× longer on a loaded machine), so compare
instruction counts, not milliseconds, when judging a change.

---

## 2. Measure before and after

- Use `psychoscript-bench` (the real VM), not Node and not V8, for cost.
- Use plain Node for **correctness**: stage modules are dependency-free, so
  `require('./stage').new(w, h)`, then `step()`/`paint()` in a loop and write a
  PPM/PNG to eyeball the result.
- Fix the seed, run 400 frames after prep, take the median of 3 runs.
- Only trust a delta that is larger than run-to-run variance (~1%).
- Profile the **frame**, not startup. A 5 ms one-time base64 decode is invisible
  at 60 Hz; a 5 ms per-frame decode is fatal.

---

## 3. The rules

### Rule 1 — Cull: never touch a pixel you do not change

The single biggest win in every stage. Compute a bounding box first, then loop
only inside it.

```js
// Charge ring: a ~10 px band, but the old code paid a sqrt on every pixel.
const ring = 4 + hold * 7;
const pad = ring + 2;
if (holding && x >= cx - pad && x <= cx + pad && y >= cy - pad && y <= cy + pad) {
    const dx = x - cx;
    const dy = y - cy;
    const d = SQRT(dx * dx + dy * dy); // ~150-1,700 pixels, not 256,000
    ...
}
```

Culling applies to whole passes too:

- a glow disc only iterates its radius;
- a dirty rect only repaints what moved;
- a solver at rest returns early (`if (peak < EPS) { active = false; return false; }`);
- a static panel does not rebuild its UI tree every frame.

**Scale is a culling knob.** A 320×200 software shader is 64,000 pixels; at
96×60 it is 5,760 — an 11× reduction. Expose render scale (0.25×/0.5×/1×/2×)
instead of forcing full resolution, and keep the simulation grid independent of
the output size.

### Rule 2 — Hoist `Math.*` to module constants

```js
const FLOOR = Math.floor;
const CEIL = Math.ceil;
const SQRT = Math.sqrt;
const MIN = Math.min;
const MAX = Math.max;
const ABS = Math.abs;
```

Then **inline the call** in the hottest loops. For non-negative values:

```js
// before: global property lookup + call, per pixel
let ix = MAX(0, FLOOR(su * maxX));

// after: one truncation and one compare
let ix = (su * maxX) | 0;
if (ix < 0) ix = 0;
```

`|0` is a truncation, so it is only a drop-in for `floor` on values you already
know are non-negative — or where you clamp to 0 afterwards, which is the common
case. Replace `ABS(x)` with `x < 0 ? -x : x` and two-argument `MIN/MAX` with a
ternary.

Do **not** hoist a `Math.*` call that already runs once per frame; that is noise.
The rule is about per-pixel and per-cell loops.

### Rule 3 — Alias closure variables inside hot functions

Every `read`, `words`, `source32`, `width` inside a paint loop is a closure
lookup. Copy them to `const` locals at the top of the function so the VM can use
local opcodes:

```js
paint() {
    const out = words;      // packed frame
    const cur = read;       // height field (swapped by the solver)
    const src = packed;     // Uint32 view of the texture
    const simW = SIM_W;
    const simH = SIM_H;
    const texW = TEX_W;
    const texH = TEX_H;
    // ...
}
```

Same for objects: if a loop reads `flake.x` four times, pull the object and its
fields into locals once (`const f = flakes[i]; const fx = f.x;`). Property access
is a lookup, not a register read.

Also hoist **derived constants**: `SIM_W * 2`, `sy0 * SIM_W`, `4 + hold * 7`,
`TEX_W - 1`. Compute them once per row or per frame, not per pixel.

### Rule 4 — Cut redundant clamps and branches

Optimised image code accumulates dead guards. Audit for:

- **Double clamps.** `su`/`sv` clamped to `[0,1]`, then the derived index
  clamped again — the second clamp can never fire.
- **Impossible lower bounds.** `r = red + specular` is never negative, so only
  `if (r > 255)` is needed; `r < 0` is dead.
- **Bounds already guaranteed by the loop.** If `x` runs `0..width-1`, do not
  re-check `x < width` inside.
- **Recomputed state.** Hoist `ring`, `rowBase`, `lightX/lightY`.

Four branches per cell across a 5,760-cell solver is 23k instructions a tick —
real, and free to remove.

### Rule 5 — Split interior and border loops

A stencil solver tests boundaries on every cell, but only the border needs it.
Do a clean interior pass, then a small border pass:

```js
// Interior: every neighbour exists.
for (let y = 1; y < H - 1; y += 1) {
    const row = y * W;
    for (let x = 1; x < W - 1; x += 1) {
        const at = (row + x) * 2;
        const avg = (cur[at - 2] + cur[at + 2] + cur[at - step2] + cur[at + step2]) * 0.25;
        ...
    }
}

// Border: 2 * (W + H) - 4 cells, handled by one clamped helper.
for (let x = 0; x < W; x += 1) {
    peak = edge(cur, next, x, 0, wave, damping, peak);
    peak = edge(cur, next, x, H - 1, wave, damping, peak);
}
for (let y = 1; y < H - 1; y += 1) {
    peak = edge(cur, next, 0, y, wave, damping, peak);
    peak = edge(cur, next, W - 1, y, wave, damping, peak);
}
```

At 96×60 that moves 5,760 cells to a branchless inner loop and leaves 308 cells
on the slow path.

### Rule 6 — Pack pixels into 32-bit words

A frame is `Uint8Array(w * h * 4)` for the host, plus a `Uint32Array` **view over
the same buffer** for your code. One word write per pixel:

```js
const frame = new Uint8Array(w * h * 4);
const words = new Uint32Array(frame.buffer);

words[i] = (r | (g << 8) | (b << 16) | 0xff000000) >>> 0;

const t = words[i];
const red = t & 255;
const green = (t >>> 8) & 255;
const blue = (t >>> 16) & 255;
```

Why it matters:

- four byte stores + two multiplies become one store and shifts;
- reading a constant-colour texture is one word, not four bytes;
- alpha blending can be two 65,536-entry lookup tables indexed by the source
  byte and the destination byte pair (see `cube.js`), instead of per-channel
  arithmetic.

Use **word fills** for solid spans: `words.fill(color, at, at + run)` touches
`run` elements instead of `run * 4`, and in the interpreter `fill` is
"several times faster" than copying a cached row through `set`.

### Rule 7 — Do not allocate in `step`/`paint`

No `{}`, `[]`, closures, string building, or `new Uint8Array` per frame.

- Allocate buffers once; for double-buffered state **swap references**
  (`[read, write] = [write, read]`) instead of allocating or copying.
- Pool transient objects (flakes, shards, particles); mutate and reuse.
- Avoid `Array.prototype.shift`/`splice` on long lists in the hot path — they
  move every following element. A fixed-size ring buffer or swap-with-last is
  O(1). (Fine for a 14-item flake list; not fine for thousands.)
- Rebuild strings only when their value changes; otherwise the UI memo is
  already doing that work for you.

### Rule 8 — Cache object fields and arrays

```js
// before: 3 property lookups per read
const dx = flakes[i].x - fishX;

// after
const f = flakes[i];
const dx = f.x - fishX;
const dy = f.y - fishY;
```

For numeric data in tight loops prefer typed arrays over plain arrays, and
**structure-of-arrays** when one pass walks one field across many entities:
parallel `Float32Array`s avoid per-element object dereferences. Interleaved pairs
(`[height, velocity]`) are good when a pass reads and writes both together —
benchmark the two layouts, because the right answer depends on the access pattern.

### Rule 9 — Keep the host boundary rare

The plugin/host boundary is not free, and the UI tree is not a render loop.

- **Paint from the task loop, not from render.** Rune's render should only build
  the tree; upload the surface when the stage actually moved. Fire the change
  signal on interaction and about once a second for the FPS label — not 60×/s.
- **Upload only when painted.** Do not re-upload an unchanged surface; recent
  renderer builds copy only changed sub-rectangles, so a stale upload is pure
  overhead.
- **Coalesce pointer events.** Keep the latest position and apply it once per
  frame; a fast drag can deliver many moves per frame.
- **Create surfaces once.** One per render scale, not one per frame.
- **Cap the frame rate** when the demo does not need the display's rate, and
  derive the solver from it (`STEP = 1/rate`, damping `= 0.995 ** (60/rate)`,
  wave speed scaled by `(reference/rate)^2`) so 30 Hz and 60 Hz look the same.

```js
task.spawn(async () => {
    while (running) {
        const started = System.Now();
        const dt = await task.wait();
        if (!paused) {
            if (stage.step(dt)) paintNow = true;
        }
        if (paintNow) {
            paintNow = false;
            Images.UpdateRgba(target, stage.paint(), w, h);
        }
        // cap, sleep the remainder, keep the loop off the UI tree
    }
});
```

### Rule 10 — Choose the algorithm, then the micro-opt

Micro-optimising the wrong complexity loses. Examples from the bench:

- **Bilinear height gradient** instead of one-cell finite differences. The
  five-point stencil propagates faster on the grid axes than on diagonals, so a
  circular drop becomes a diamond at high zoom. Four corner heights and the
  exact gradient of the bilinear patch is *cheaper than a second sample* and
  removes the lattice look.
- **Interior/border split** (Rule 5) removes four branches per cell for free.
- **Bounding boxes** turn O(frame) into O(affected area).
- **Render scale** beats shader tuning when you are pixel-bound.
- **Decode once, with a 128-entry table + four characters per iteration**, rather
  than a branch chain per character. Four times fewer loop steps; only worth it
  if the decode is on a startup path you care about.

---

## 4. Audit checklist

Grep the hot files for these; each one is a likely 2–10× cost multiplier:

```text
Math.            inside a for loop              -> hoist / inline
MIN( MAX( FLOOR( ABS(   in a per-pixel loop     -> ternary / |0
SQRT(            not guarded by a bbox          -> compute distance² first
new / [] / {}    inside step() or paint()       -> allocate once / pool
.set(            copying bytes row by row       -> fill a Uint32Array view
read / words / width   used directly in a loop  -> const local alias
x < 0 / x > max  after math that cannot violate -> delete the branch
flakes.shift()   on a long list                 -> ring buffer
Math.random()    per frame per entity           -> seeded only where needed
```

Also check:

- [ ] Every loop has an explicit bound; nothing walks the full frame "just in case".
- [ ] No typed-array write can be out of range (writes out of range are silent
      no-ops, so a layout bug shows up as a missing region, not a crash).
- [ ] Buffers are allocated at `setSize`/configure, not in `paint`.
- [ ] Surfaces are reused across frames.
- [ ] The solver stops when the field is at rest.
- [ ] The UI tree is memoised; `changed.Fire()` is interaction + ~1 Hz.
- [ ] Pointer input is coalesced to one application per frame.

---

## 5. Worked example: the displacement demo

The stage started as a 320×200 per-pixel shader: **~154 ms/frame** in
PsychoScript. The fixes, in the order they mattered:

| Change | Effect |
|---|---|
| Render at 96×60, display 320×200 | 11× fewer pixels |
| Packed `Uint32` frame + texture sampling | one word read/write per pixel |
| `SIM_W`/`SIM_H` constants, hoisted math | removed per-pixel multiplies |
| Cull edge reflections / clamp only when needed | removed branches |
| Dynamic `STEP`/`DAMPING`/`WAVE` from FPS mode | stable look at 22.5/30/60 Hz |
| Bilinear height gradient | round wavefronts at 1×/2× |

Result: **~4.9 ms/frame** at the fixed 22.5 Hz solve, **~8.4 ms/frame** at 60 Hz
with the koi and water, about **98.7 M instructions/frame**. The remaining frame
is the shader loop; the solver is a small fraction.

Lessons that generalise:

- The per-pixel loop is usually the budget. Make its inner body as close to
  "load four values, write one word" as possible.
- A solver that runs at a fixed rate should not run more often just because the
  display is faster — decouple simulation rate from paint rate.
- If the output looks blocky at high zoom, fix the **sampling**, not the
  resolution: bilinear interpolation of the scalar field is cheaper than a
  bigger grid.

---

## 6. Do / don't

| Do | Don't |
|---|---|
| Cull to a bounding box | Loop the frame "because it is simple" |
| Hoist `Math.*` and closure reads | Call `Math.floor` per pixel |
| Write one 32-bit word | Write four bytes and recompute offsets |
| Swap read/write buffers | Copy or allocate per frame |
| Split interior/border | Test bounds on every cell |
| Reuse surfaces and objects | Create per frame |
| Fire UI changes on interaction + ~1 Hz | Rebuild the tree at 60 Hz |
| Measure retired instructions | Trust wall-clock on a loaded machine |
| Delete dead clamps | "Optimise" a branch that never runs |
| Scale the render target | Shader-tune a 64k-pixel loop |

---

## 7. Where to look in this repo

- `packages/rune-test/rune/displacement.js` — packed frame + texture, bilinear
  field sampling, culled ring, FPS-derived solver, read/write swap, pool of flakes.
- `packages/rune-test/rune/cube.js` — 32-bit blend lookup tables, word `fill`,
  insertion sort over six faces.
- `packages/rune-test/rune/lighting.js` — hoisted `Math.*`, radius-bounded glow,
  span `fill`, cached heat/shards.
- `packages/rune-test/rune/physics.js` — hoisted math, word-rect fills, sleeping
  bodies (an early-out), seeded RNG.
- `packages/rune-test/BENCHMARK.md` — method, instruction counts, and the
  Electron-vs-Rune comparison.
- `docs/psychoscript/api.md` — `Images.CreateSurface`/`UpdateRgba`/`Release`,
  `task.spawn`/`task.wait`, `ui.surface`, and the rest of the host contract.

---

## 8. Install as a skill

This file is written in skill form. To make it load automatically in every
session, copy it to the skills directory:

```sh
mkdir -p ~/.config/opencode/skills/psychoscript-performance
cp rune-helpers/PsychoScriptTips/PsychoScriptSkill.md \
   ~/.config/opencode/skills/psychoscript-performance/SKILL.md
```

Rune plugins load from
`~/Library/Application Support/rune-opencode/plugins/<id>/`; the bench's install
script is `sh scripts/install-rune.sh rune-test`.
