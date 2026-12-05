# Rune test bench — benchmark report

Updated 2026-12-05.

| Side | Build |
| --- | --- |
| Electron | OpenCode **2.4.4** · Electron **44.9.1** · Chromium **156.0.0.0** |
| Rune (latest) | OpenCode (Rune) **0.0.0-dev-541** · CLI **0.0.0-dev-1403** |
| Rune engine (latest) | PsychoScript **0.2.1** at **cd8bc92** |
| Rune UI renderer (latest) | **29ae84f4** (anomalyco/rune) |
| Rune (last reviewed) | **0.0.0-dev-535** · CLI **0.0.0-dev-1395** |
| Rune engine (last reviewed) | PsychoScript at **2324f6c** (#226) |
| Rune UI renderer (last reviewed) | **96cdb8d0** |
| Bench host | Electron 2.4.4 renderer (Chromium 156); the cross-check used Chrome 158 |

## Method

- 320x200, 400 frames after each stage's prep, 3 repetitions, median ms/frame.
- **Electron**: shipping `src/field-sim/*.ts` modules in the Electron 2.4.4 renderer's real Canvas 2D. The number is JS plus Canvas **command submission**; Skia rasterises outside it.
- **Rune**: shipping `rune/*.js` modules, measured on the same Chromium (V8 control) and on the real PsychoScript engine via `psychoscript-bench` (median retired instructions/frame is the primary metric).
- Prep: Blocks `knockAll()` then 400 frames; Bevel pointer at (0.5, 0.35) with 200 heat-ramp steps; Cube none. `Math.random` seeded.

## Results — ms/frame and average FPS

Average FPS is the mean of each run's `1000 / ms_per_frame`, not `1000 / median`.

| Stage | Electron 2.4.4 | Rune JS, same Chromium | Rune dev-541 (PS 0.2.1 cd8bc92) | Rune dev-535 (PS 2324f6c) |
| --- | ---: | ---: | ---: | ---: |
| Blocks | **0.0120 ms** · 86,965 fps | 0.0160 ms · 60,007 fps | 0.0836 ms · 11,739 fps | 0.0797 ms · 12,620 fps |
| Bevel | **0.0708 ms** · 14,135 fps | 0.1765 ms · 5,650 fps | 3.842 ms · 252 fps | 3.789 ms · 266 fps |
| Cube | **0.0040 ms** · 230,159 fps | 0.1283 ms · 7,792 fps | 8.142 ms · 122 fps | 7.467 ms · 133 fps |

## PsychoScript instructions/frame

| Stage | dev-541 · 0.2.1 cd8bc92 | dev-535 · 2324f6c | delta |
| --- | ---: | ---: | ---: |
| Blocks | 1.326 M | 1.326 M | flat |
| Bevel | 65.36 M | 65.35 M | flat |
| Cube | 125.34 M | 125.26 M | flat |

The 2026-12-05 re-run on dev-541 measured **1.338 M / 65.80 M / 125.85 M** instr/frame (+0.9% / +0.7% / +0.4%), within run variance. Its wall times were ~3x slower because the machine was under load (load average 15–29); instructions are the stable comparison.

## What changed since dev-535

**PsychoScript VM — 2324f6c → cd8bc92 (0.2.1).** The commits between the reviewed engine and the latest are #209, #210, #229, #232, #233, #234 and the 0.2.1 bump #235. None touches the typed-array, arithmetic, loop, or `Math.*` paths that the rasteriser uses: #209 skips cycle walks for contained objects, #210 avoids Map/Set write barriers and fast-paths push/literal fields, #229 adds binary compiled-module serialization (boot), and #232–#234 are alias, Buffer-cap and host-idempotency fixes. That is why the stage instruction counts are flat.

**Rune UI renderer — 96cdb8d0 → 29ae84f4 (184 commits).** Render-relevant changes:
- **#3688** `Pixels::update_rects`: partial sub-rectangle uploads instead of whole-surface copies.
- **#3867** cache frozen style templates for custom `HostNode`s (plugin render path).
- **#3854** scope hover, `PaintKeep` focus, cursor, commit and damage work — directly targets hover/interaction cost.
- **#3850** Metal: reap drawables before acquire, coalesce display ticks, trim static transactions.
- **#3866 / #3854** live perf monitor, host sub-spans and trace export.

**Plugin host — dev-535 → dev-541.** #2494 (resize/scroll/hover/1 Hz memo cache breakers), #2500 (host sub-spans + JSON trace export), #2501 (stream RGBA8 surfaces, LIVE redraws), #2503 (defer browser `Sessions.Changed`, unchanged signal allocations), #2504 (Tracked bumps), #2498 (active plugin-cache prune, drop materialized `Body.items`), #2497 (panel resize/time caches), #2472 (sRGB in `Theme.Resolve`), #2453 (precompiled `.psbc` for bundled plugins).

## Caveats

- The Electron column is command submission only; it is not a total frame budget.
- Wall times move with host load. The 2026-12-05 run was on a loaded machine; the ms values above are from the quiet run on the same engine.
- Rune dev-541 changed the app build and renderer, but the stage modules' VM costs are unchanged.
