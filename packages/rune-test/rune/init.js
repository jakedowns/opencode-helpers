"use strict";
// Rune test bench: a side panel that puts JavaScript where you can see it.
//
//   Four stages, one surface:
//     Blocks        the OpenCode E as simulated blocks; press, shove, pop the guy out of it
//     Bevel         tiles lit from the pointer, with sliders for the light and the bevel depth;
//                   hover a tile and it heats up along a blackbody ramp and lights its neighbours
//     Cube          six coloured faces at half alpha, rotating in perspective
//     Displacement  an image texture over a wave field; click to drop a stone
//   Each frame is rasterised in JavaScript into an RGBA buffer and uploaded with
//   Images.UpdateRgba, so the whole thing is one code path: buffers in, pixels out.
//
//   A meter under the field reports the loop's frame rate and how long the last paint took.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const physics = require("./physics");
const lighting = require("./lighting");
const cube = require("./cube");
const displacement = require("./displacement");
const sliders = require("./slider");
const demos = require("./demos");

const SURFACE_W = 320;
const SURFACE_H = 200;
const DISPLACEMENT_SCALES = [0.25, 0.5, 1, 2];
const DISPLACEMENT_W = 80;
const DISPLACEMENT_H = 50;
const SLIDER_W = 240;
const SLIDER_H = 16;

/** @type {UiTextProps} */
const WEAK = Object.freeze({ size: 11, color: "text-weak" });
/** @type {UiTextProps} */
const BODY = Object.freeze({ size: 11.5, color: "text-weak" });

/** @typedef {"blocks" | "bevel" | "cube" | "displacement"} Mode */

/**
 * @typedef {Object} Stage
 * @property {(dt: number) => boolean} step
 * @property {() => Uint8Array} paint
 * @property {(nx: number, ny: number) => void} pointerDown
 * @property {(nx: number, ny: number) => void} pointerMove
 * @property {() => void} pointerUp
 */

/**
 * @typedef {Object} Blocks
 * @property {(dt: number) => boolean} step
 * @property {() => Uint8Array} paint
 * @property {(nx: number, ny: number) => void} pointerDown
 * @property {(nx: number, ny: number) => void} pointerMove
 * @property {() => void} pointerUp
 * @property {() => void} reset
 * @property {() => boolean} popGuy
 * @property {() => void} knockAll
 * @property {() => number} looseCount
 */

/**
 * @typedef {Object} Bevel
 * @property {(dt: number) => boolean} step
 * @property {() => Uint8Array} paint
 * @property {(nx: number, ny: number) => void} pointerDown
 * @property {(nx: number, ny: number) => void} pointerMove
 * @property {() => void} pointerUp
 * @property {(lightSize: number, falloff: number, bevel: number) => void} configure
 * @property {() => boolean} resetShatter
 */

/**
 * @typedef {Object} Slider
 * @property {() => Uint8Array} paint
 * @property {(nx: number) => void} drag
 * @property {() => number} value
 * @property {() => number} version
 * @property {() => ImageId | null} surface
 */

const VERSION = "1.0.0";
// Bumped on every plugin edit: the panel's top line shows what actually loaded.
const BUILD = "2026-12-05.23";

/** @type {{ id: Mode, label: string, hint: string }[]} */
const MODES = [
    { id: "blocks", label: "Blocks", hint: "Move the pointer to shove the loose blocks — no click needed; press one to knock it out of the E. Red while a block is simulated, blue once it sleeps. Pure JavaScript: gravity, walls, restitution and pairwise collisions, rasterised into a buffer." },
    { id: "bevel", label: "Bevel", hint: "Move the pointer: every tile's shading, rims and specular follow it. Hover a tile to heat it up — it ramps through a blackbody curve and lights the tiles around it." },
    { id: "cube", label: "Cube", hint: "Six coloured faces at 0.5 alpha, projected and sorted back to front, so the far side shows through the near one." },
    { id: "displacement", label: "Displacement", hint: "Click and hold the texture: the stone charges while you hold and drops on release into a 96x60-pixel wave field scaled to the panel. Ripples refract the image, superpose, damp like jquery.ripples and reflect at the edges. A top-down koi swims over the texture, its segmented body and tail swinging as it turns. Switch Drops to flakes to scatter food; the koi seeks and eats it. Render at .25x, .5x, 1x or 2x. Reset sim clears the field and the koi if it goes haywire. The Koi top speed slider sets its chase speed. Drag while holding for a trail of smaller impulses. The FPS button (host / 60 / display) sets the panel's rate, and the water solver follows it, with no fixed cap of its own." },
];

// Cube internal resolutions. All three stages step together, so switching keeps the angle.
const CUBE_SCALES = [1, 0.5, 0.25];

module.exports = plugin.defineWindow((ctx) => {
    const Layout = ctx.GetService("Layout");
    const Toast = ctx.GetService("Toast");
    const Terminal = ctx.GetService("Terminal");
    const Images = ctx.GetService("Images");
    const Theme = ctx.GetService("Theme");
    const System = ctx.GetService("System");
    const Diagnostics = ctx.GetService("Diagnostics");

    const changed = ctx.CreateSignal();

    /**
     * A semantic token as the "#RRGGBBAA" the buffers parse.
     * @param {Color} token
     * @returns {string}
     */
    function resolve(token) {
        return Theme.Resolve(token);
    }

    /** @type {Blocks} */
    const blocks = physics.new(SURFACE_W, SURFACE_H, 24, resolve);
    /** @type {Bevel} */
    const bevel = lighting.new(SURFACE_W, SURFACE_H, resolve);
    /** @type {Stage & { setRate: (hz: number) => void, setInteraction: (mode: "ripples" | "food") => void, setFishSpeed: (speed: number) => void, setSize: (w: number, h: number) => void, reset: () => void }} */
    const displacementStage = displacement.new(DISPLACEMENT_W, DISPLACEMENT_H);
    /** @type {Stage[]} */
    const cubeStages = CUBE_SCALES.map((scale) => cube.new(
        Math.round(SURFACE_W * scale),
        Math.round(SURFACE_H * scale),
        scale,
    ));
    /** @type {(ImageId | null)[]} */
    const cubeSurfaces = CUBE_SCALES.map((scale) => Images.CreateSurface(
        Math.round(SURFACE_W * scale),
        Math.round(SURFACE_H * scale),
    ));
    let cubeScaleIndex = 0;
    /** @type {"ripples" | "food"} */
    let displacementMode = "ripples";
    let displacementScaleIndex = 0;

    /**
     * @param {Mode} id
     * @returns {Stage}
     */
    function stageFor(id) {
        if (id === "bevel") {
            return bevel;
        }
        if (id === "cube") {
            return cubeStages[cubeScaleIndex];
        }
        if (id === "displacement") {
            return displacementStage;
        }
        return blocks;
    }

    /** @type {Slider} */
    const lightSizeSlider = sliders.new(Images, resolve, SLIDER_W, SLIDER_H, 0.45);
    /** @type {Slider} */
    const falloffSlider = sliders.new(Images, resolve, SLIDER_W, SLIDER_H, 0.5);
    /** @type {Slider} */
    const bevelSlider = sliders.new(Images, resolve, SLIDER_W, SLIDER_H, 0.5);
    /** @type {Slider} */
    const fishSpeedSlider = sliders.new(Images, resolve, SLIDER_W, SLIDER_H, 0.35);

    /** @type {Mode} */
    let mode = "blocks";
    const surface = Images.CreateSurface(SURFACE_W, SURFACE_H);
    const displacementSurfaces = DISPLACEMENT_SCALES.map((scale) => Images.CreateSurface(
        Math.round(SURFACE_W * scale),
        Math.round(SURFACE_H * scale),
    ));
    let paused = false;
    let running = true;
    /** @type {string[]} */
    const output = [];
    let fps = 0;
    let paintMs = 0;
    // The field is painted from the task loop, once per frame the stage actually moves. The
    // render only builds the tree (interaction state + a 1 Hz tick), so a moving stage no longer
    // rebuilds the panel's UI tree sixty times a second.
    let paintNow = true;
    // The latest pointer position, applied once per frame instead of once per event.
    /** @type {[number, number] | null} */
    let pendingMove = null;
    /** @type {"host" | "60" | "display"} */
    let fpsMode = "host";
    let displayHz = 0;

    /** The active cap in Hz, or 0 for the host's own rate. */
    function capHz() {
        if (fpsMode === "host") return 0;
        if (fpsMode === "60") return 60;
        return displayHz || 60;
    }

    function displacementRate() {
        if (fpsMode === "60") return 60;
        return displayHz || 60;
    }

    function applyDisplacementRate() {
        displacementStage.setRate(displacementRate());
    }

    function fpsLabel() {
        if (fpsMode === "host") return "FPS: uncapped";
        if (fpsMode === "60") return "FPS: 60";
        return `FPS: display ${displayHz || "?"}`;
    }

    function cycleFps() {
        fpsMode = fpsMode === "host" ? "60" : fpsMode === "60" ? "display" : "host";
        applyDisplacementRate();
        changed.Fire();
    }

    applyDisplacementRate();

    function applyBevel() {
        bevel.configure(lightSizeSlider.value(), falloffSlider.value(), bevelSlider.value());
        paintNow = true;
        changed.Fire();
    }
    applyBevel();

    function applyFishSpeed() {
        displacementStage.setFishSpeed(8 + fishSpeedSlider.value() * 52);
        paintNow = true;
        changed.Fire();
    }
    displacementStage.setFishSpeed(8 + fishSpeedSlider.value() * 52);

    /** @returns {string} */
    function hint() {
        for (const item of MODES) {
            if (item.id === mode) {
                return item.hint;
            }
        }
        return "";
    }

    /** @param {string} line */
    function note(line) {
        output.push(line);
        while (output.length > 8) {
            output.shift();
        }
    }

    /**
     * @param {number} value
     * @returns {string}
     */
    function percent(value) {
        return `${Math.floor(value * 100 + 0.5)}%`;
    }

    ctx.Disposing.Connect(() => {
        running = false;
    });

    // One step per frame on the host's clock. The loop also owns the paint, the upload and the
    // meter: a second's worth of frames gives the rate, and the paint's own clock gives its cost.
    // `changed` only fires on interaction and once a second, so the memoised render does not
    // rebuild the tree every frame — the uploaded surface is what changes.
    task.spawn(async () => {
        let frames = 0;
        let window = 0;
        let lastStart = 0;
        while (running) {
            const started = System.Now();
            const period = lastStart > 0 ? (started - lastStart) / 1000 : 0;
            lastStart = started;
            const hostDt = await task.wait();
            const dt = period > 0 ? period : hostDt;
            frames += 1;
            window += dt;
            if (window >= 1) {
                fps = frames / window;
                // The host rate, measured while uncapped, is the display refresh to offer.
                if (fpsMode === "host") {
                    displayHz = Math.round(fps);
                    applyDisplacementRate();
                }
                frames = 0;
                window = 0;
                changed.Fire();
            }
            const stage = stageFor(mode);
            if (pendingMove != null) {
                stage.pointerMove(pendingMove[0], pendingMove[1]);
                pendingMove = null;
                paintNow = true;
            }
            if (!paused) {
                if (mode === "cube") {
                    // Keep every resolution at the same angle.
                    for (const cubeStage of cubeStages) {
                        cubeStage.step(dt);
                    }
                    paintNow = true;
                } else if (stage.step(dt)) {
                    paintNow = true;
                }
            }
            const target = mode === "cube" ? cubeSurfaces[cubeScaleIndex] : mode === "displacement" ? displacementSurfaces[displacementScaleIndex] : surface;
            if (paintNow && target != null) {
                paintNow = false;
                const targetW = mode === "cube" ? Math.round(SURFACE_W * CUBE_SCALES[cubeScaleIndex]) : mode === "displacement" ? Math.round(SURFACE_W * DISPLACEMENT_SCALES[displacementScaleIndex]) : SURFACE_W;
                const targetH = mode === "cube" ? Math.round(SURFACE_H * CUBE_SCALES[cubeScaleIndex]) : mode === "displacement" ? Math.round(SURFACE_H * DISPLACEMENT_SCALES[displacementScaleIndex]) : SURFACE_H;
                const painted = System.Now();
                Images.UpdateRgba(target, stage.paint(), targetW, targetH);
                paintMs = System.Now() - painted;
            } else if (paintNow) {
                paintNow = false;
            }
            const cap = capHz();
            if (cap > 0) {
                const spent = (System.Now() - started) / 1000;
                const left = 1 / cap - spent;
                if (left > 0.001) await task.wait(left);
            }
        }
    });

    ctx.AddCommand({
        id: "open",
        title: "Rune test bench: toggle",
        description: "JavaScript live: blocks, bevel lighting, a half-alpha cube, and Rune's own surfaces",
        keywords: "javascript js rune test bench physics blocks lighting cube sandbox fps",
        section: "general",
        bind: "mod+shift+l",
        slash: { name: "bench" },
        run: () => {
            Layout.TogglePanel("main");
        },
    });

    ctx.AddPanel({
        id: "main",
        title: "Rune test bench",
        description: "JavaScript live: blocks, bevel lighting, a half-alpha cube",
        icon: "flask",
        order: 27,
        width: 380,
        render: (view, props) => {
            const version = `${changed.Version()}:${Theme.Current().id}:${props.sessionId}:${paused}:${mode}:${cubeScaleIndex}`;
            return view.Memo("panel", version, () => {
                /** @type {UiNode[]} */
                const children = [];

                children.push(ui.text(`rune-test ${VERSION} · build ${BUILD}`, WEAK));
                children.push(ui.text("Rune test bench", { size: 15, weight: "semibold" }));
                children.push(ui.text(`PsychoScript · ${ctx.id} · contract ${ctx.contract}`, WEAK));

                /** @type {UiNode[]} */
                const switcher = [];
                for (const item of MODES) {
                    switcher.push(
                        ui.button({
                            key: `mode-${item.id}`,
                            text: item.label,
                            size: "small",
                            variant: mode === item.id ? "primary" : "ghost",
                            onPress: view.Handler(() => {
                                mode = item.id;
                                paintNow = true;
                                changed.Fire();
                            }),
                        })
                    );
                }
                switcher.push(
                    ui.button({
                        key: "fps-cap",
                        text: fpsLabel(),
                        size: "small",
                        variant: "ghost",
                        onPress: view.Handler(() => cycleFps()),
                    })
                );
                children.push(ui.row({ gap: 6, wrap: true }, switcher));

                const fieldImage = mode === "cube" ? cubeSurfaces[cubeScaleIndex] : mode === "displacement" ? displacementSurfaces[displacementScaleIndex] : surface;
                if (fieldImage != null) {
                    children.push(
                        ui.surface({
                            key: "field",
                            image: fieldImage,
                            fit: "fill",
                            w: SURFACE_W,
                            h: SURFACE_H,
                            radius: 8,
                            placeholder: "bg-weak",
                            onPointerDown: view.Handler((event) => {
                                pendingMove = null;
                                stageFor(mode).pointerDown(event.nx ?? 0, event.ny ?? 0);
                                paintNow = true;
                                changed.Fire();
                            }),
                            onPointerMove: view.Handler((event) => {
                                pendingMove = [event.nx ?? 0, event.ny ?? 0];
                                paintNow = true;
                            }),
                            onPointerUp: view.Handler(() => {
                                pendingMove = null;
                                stageFor(mode).pointerUp();
                            }),
                        })
                    );
                    // Two lines: the hint wraps on its own, and the meter gets the next line
                    // instead of being squeezed off the end of the same row.
                    children.push(ui.text(hint(), BODY, { wrap: true }));
                    let meter = `${Math.round(fps)} fps · paint ${paintMs.toFixed(1)} ms`;
                    // Developer diagnostics are local/beta only; elsewhere this is null.
                    const metrics = Diagnostics.Metrics(ctx.id);
                    if (metrics != null) {
                        meter += ` · render ${(metrics.renderUs / 1000).toFixed(1)} ms · memo ${Math.round(metrics.memoHitRate * 100)}%`;
                    }
                    children.push(ui.text(meter, WEAK));
                } else {
                    children.push(
                        ui.text("Images.CreateSurface refused a live surface, so the field is off.", {
                            size: 11.5,
                            color: "status-danger",
                        })
                    );
                }

                /** @type {UiNode[]} */
                const controls = [];
                if (mode === "blocks") {
                    controls.push(
                        ui.button({
                            text: "Reset",
                            size: "small",
                            onPress: view.Handler(() => {
                                blocks.reset();
                                paintNow = true;
                                changed.Fire();
                            }),
                        })
                    );
                    controls.push(
                        ui.button({
                            text: "Pop the guy",
                            size: "small",
                            onPress: view.Handler(() => {
                                if (blocks.popGuy()) {
                                    paintNow = true;
                                    changed.Fire();
                                } else {
                                    Toast.Info("Rune test bench", "The guy is already out");
                                }
                            }),
                        })
                    );
                    controls.push(
                        ui.button({
                            text: "Knock all",
                            size: "small",
                            onPress: view.Handler(() => {
                                blocks.knockAll();
                                paintNow = true;
                                changed.Fire();
                            }),
                        })
                    );
                }
                if (mode === "bevel") {
                    controls.push(
                        ui.button({
                            text: "Reset shards",
                            size: "small",
                            onPress: view.Handler(() => {
                                if (bevel.resetShatter()) {
                                    paintNow = true;
                                    changed.Fire();
                                }
                            }),
                        })
                    );
                }
                if (mode === "displacement") {
                    for (let i = 0; i < DISPLACEMENT_SCALES.length; i += 1) {
                        const scale = DISPLACEMENT_SCALES[i];
                        controls.push(
                            ui.button({
                                key: `displacement-scale-${scale}`,
                                text: `${scale}x`,
                                size: "small",
                                variant: displacementScaleIndex === i ? "primary" : "ghost",
                                onPress: view.Handler(() => {
                                    displacementScaleIndex = i;
                                    displacementStage.setSize(
                                        Math.round(SURFACE_W * scale),
                                        Math.round(SURFACE_H * scale),
                                    );
                                    paintNow = true;
                                    changed.Fire();
                                }),
                            })
                        );
                    }
                    controls.push(
                        ui.button({
                            key: "displacement-drops",
                            text: displacementMode === "food" ? "Drops: flakes" : "Drops: ripples",
                            size: "small",
                            variant: displacementMode === "food" ? "primary" : "ghost",
                            onPress: view.Handler(() => {
                                displacementMode = displacementMode === "food" ? "ripples" : "food";
                                displacementStage.setInteraction(displacementMode);
                                changed.Fire();
                            }),
                        })
                    );
                    controls.push(
                        ui.button({
                            key: "displacement-reset",
                            text: "Reset sim",
                            size: "small",
                            onPress: view.Handler(() => {
                                displacementStage.reset();
                                paintNow = true;
                                changed.Fire();
                            }),
                        })
                    );
                }
                if (mode === "cube") {
                    for (let i = 0; i < CUBE_SCALES.length; i += 1) {
                        const scale = CUBE_SCALES[i];
                        controls.push(
                            ui.button({
                                key: `cube-scale-${scale}`,
                                text: `${scale}x`,
                                size: "small",
                                variant: cubeScaleIndex === i ? "primary" : "ghost",
                                onPress: view.Handler(() => {
                                    cubeScaleIndex = i;
                                    paintNow = true;
                                    changed.Fire();
                                }),
                            })
                        );
                    }
                }
                controls.push(
                    ui.button({
                        text: paused ? "Resume" : "Pause",
                        size: "small",
                        onPress: view.Handler(() => {
                            paused = !paused;
                            changed.Fire();
                        }),
                    })
                );
                children.push(ui.row({ gap: 6, wrap: true }, controls));

                if (mode === "blocks") {
                    children.push(ui.text(`${blocks.looseCount()} loose block(s)`, WEAK));
                } else if (mode === "bevel") {
                    /**
                     * @param {string} label
                     * @param {Slider} slider
                     */
                    function sliderRow(label, slider) {
                        const sliderSurface = slider.surface();
                        if (sliderSurface != null) {
                            Images.UpdateRgba(sliderSurface, slider.paint(), SLIDER_W, SLIDER_H);
                        }
                        children.push(
                            ui.row({ align: "center", gap: 8 }, [
                                ui.text(label, { size: 11, color: "text-weak" }),
                                ui.spacer({}),
                                ui.text(percent(slider.value()), WEAK),
                            ])
                        );
                        if (sliderSurface != null) {
                            children.push(
                                ui.surface({
                                    key: `slider-${label}`,
                                    image: sliderSurface,
                                    fit: "fill",
                                    w: SLIDER_W,
                                    h: SLIDER_H,
                                    radius: 4,
                                    placeholder: "bg-weak",
                                    onPointerDown: view.Handler((event) => {
                                        slider.drag(event.nx ?? 0);
                                        applyBevel();
                                    }),
                                    onPointerMove: view.Handler((event) => {
                                        if ((event.buttons ?? 0) > 0) {
                                            slider.drag(event.nx ?? 0);
                                            applyBevel();
                                        }
                                    }),
                                })
                            );
                        }
                    }
                    sliderRow("Light size", lightSizeSlider);
                    sliderRow("Falloff", falloffSlider);
                    sliderRow("Bevel depth", bevelSlider);
                } else if (mode === "displacement") {
                    const sliderSurface = fishSpeedSlider.surface();
                    if (sliderSurface != null) {
                        Images.UpdateRgba(sliderSurface, fishSpeedSlider.paint(), SLIDER_W, SLIDER_H);
                    }
                    const speed = 8 + fishSpeedSlider.value() * 52;
                    children.push(
                        ui.row({ align: "center", gap: 8 }, [
                            ui.text("Koi top speed", { size: 11, color: "text-weak" }),
                            ui.spacer({}),
                            ui.text(`${Math.round(speed)} px/s`, WEAK),
                        ])
                    );
                    if (sliderSurface != null) {
                        children.push(
                            ui.surface({
                                key: "fish-speed-slider",
                                image: sliderSurface,
                                fit: "fill",
                                w: SLIDER_W,
                                h: SLIDER_H,
                                radius: 4,
                                placeholder: "bg-weak",
                                onPointerDown: view.Handler((event) => {
                                    fishSpeedSlider.drag(event.nx ?? 0);
                                    applyFishSpeed();
                                }),
                                onPointerMove: view.Handler((event) => {
                                    if ((event.buttons ?? 0) > 0) {
                                        fishSpeedSlider.drag(event.nx ?? 0);
                                        applyFishSpeed();
                                    }
                                }),
                            })
                        );
                    }
                }

                children.push(ui.divider({ my: 4 }));
                children.push(ui.text("JavaScript demos", { size: 12, weight: "semibold" }));
                for (const demo of demos) {
                    children.push(
                        ui.row({ gap: 8, align: "center" }, [
                            ui.button({
                                text: demo.title,
                                size: "small",
                                onPress: view.Handler(() => {
                                    let ok = true;
                                    let result;
                                    try {
                                        result = demo.run();
                                    } catch (err) {
                                        ok = false;
                                        result = err;
                                    }
                                    note(`> ${demo.title}: ${ok ? "ok" : "failed"}`);
                                    note(String(result));
                                    changed.Fire();
                                }),
                            }),
                            ui.text(demo.note, WEAK),
                        ])
                    );
                }

                if (output.length === 0) {
                    children.push(ui.text("Run a demo: its output lands here.", BODY));
                } else {
                    for (const line of output) {
                        children.push(ui.text(line, { size: 11, color: "text-weak", selectable: true }));
                    }
                }

                children.push(ui.divider({ my: 4 }));
                children.push(ui.text("Rune surfaces", { size: 12, weight: "semibold" }));
                children.push(
                    ui.row({ gap: 6, wrap: true }, [
                        ui.button({
                            text: "Toast",
                            size: "small",
                            onPress: view.Handler(() => {
                                Toast.Success("Rune test bench", `${Math.round(fps)} fps, ${mode} is drawing at ${SURFACE_W}x${SURFACE_H}`);
                            }),
                        }),
                        ui.button({
                            text: "Terminal",
                            size: "small",
                            onPress: view.Handler(() => {
                                Terminal.Toggle();
                            }),
                        }),
                        ui.button({
                            text: "Settings",
                            size: "small",
                            onPress: view.Handler(() => {
                                Layout.OpenSettings();
                            }),
                        }),
                        ui.button({
                            text: "Close panel",
                            size: "small",
                            onPress: view.Handler(() => {
                                Layout.ClosePanel("main");
                            }),
                        }),
                    ])
                );

                return ui.col(
                    {
                        w: "full",
                        h: "full",
                        gap: 8,
                        pad: 10,
                        scrollY: true,
                        fill: "bg-base",
                    },
                    children
                );
            });
        },
    });
});