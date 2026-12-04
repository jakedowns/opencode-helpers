"use strict";
// Rune test bench: a side panel that puts JavaScript where you can see it.
//
//   Three stages, one surface:
//     Blocks  the OpenCode E as simulated blocks; press, shove, pop the guy out of it
//     Bevel   tiles lit from the pointer, with sliders for the light and the bevel depth;
//             hover a tile and it heats up along a blackbody ramp and lights its neighbours
//     Cube    six coloured faces at half alpha, rotating in perspective
//   Each frame is rasterised in JavaScript into an RGBA buffer and uploaded with
//   Images.UpdateRgba, so the whole thing is one code path: buffers in, pixels out.
//
//   A meter under the field reports the loop's frame rate and how long the last paint took.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const physics = require("./physics");
const lighting = require("./lighting");
const cube = require("./cube");
const sliders = require("./slider");
const demos = require("./demos");

const SURFACE_W = 320;
const SURFACE_H = 200;
const SLIDER_W = 240;
const SLIDER_H = 16;

/** @type {UiTextProps} */
const WEAK = Object.freeze({ size: 11, color: "text-weak" });
/** @type {UiTextProps} */
const BODY = Object.freeze({ size: 11.5, color: "text-weak" });

/** @typedef {"blocks" | "bevel" | "cube"} Mode */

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
 */

/**
 * @typedef {Object} Slider
 * @property {() => Uint8Array} paint
 * @property {(nx: number) => void} drag
 * @property {() => number} value
 * @property {() => number} version
 * @property {() => ImageId | null} surface
 */

/** @type {{ id: Mode, label: string, hint: string }[]} */
const MODES = [
    { id: "blocks", label: "Blocks", hint: "Press a block to knock it out of the E; drag to shove the loose ones. Pure JavaScript: gravity, walls, restitution and pairwise collisions, rasterised into a buffer." },
    { id: "bevel", label: "Bevel", hint: "Move the pointer: every tile's shading, rims and specular follow it. Hover a tile to heat it up — it ramps through a blackbody curve and lights the tiles around it." },
    { id: "cube", label: "Cube", hint: "Six coloured faces at 0.5 alpha, projected and sorted back to front, so the far side shows through the near one." },
];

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
    /** @type {Stage} */
    const cubeStage = cube.new(SURFACE_W, SURFACE_H);

    /**
     * @param {Mode} id
     * @returns {Stage}
     */
    function stageFor(id) {
        if (id === "bevel") {
            return bevel;
        }
        if (id === "cube") {
            return cubeStage;
        }
        return blocks;
    }

    /** @type {Slider} */
    const lightSizeSlider = sliders.new(Images, resolve, SLIDER_W, SLIDER_H, 0.45);
    /** @type {Slider} */
    const falloffSlider = sliders.new(Images, resolve, SLIDER_W, SLIDER_H, 0.5);
    /** @type {Slider} */
    const bevelSlider = sliders.new(Images, resolve, SLIDER_W, SLIDER_H, 0.5);

    /** @type {Mode} */
    let mode = "blocks";
    const surface = Images.CreateSurface(SURFACE_W, SURFACE_H);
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

    function applyBevel() {
        bevel.configure(lightSizeSlider.value(), falloffSlider.value(), bevelSlider.value());
        paintNow = true;
        changed.Fire();
    }
    applyBevel();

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
        while (running) {
            const dt = await task.wait();
            frames += 1;
            window += dt;
            if (window >= 1) {
                fps = frames / window;
                frames = 0;
                window = 0;
                changed.Fire();
            }
            const stage = stageFor(mode);
            if (!paused && stage.step(dt)) {
                paintNow = true;
            }
            if (paintNow && surface != null) {
                paintNow = false;
                const started = System.Now();
                Images.UpdateRgba(surface, stage.paint(), SURFACE_W, SURFACE_H);
                paintMs = System.Now() - started;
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
            const version = `${changed.Version()}:${Theme.Current().id}:${props.sessionId}:${paused}:${mode}`;
            return view.Memo("panel", version, () => {
                /** @type {UiNode[]} */
                const children = [];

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
                children.push(ui.row({ gap: 6, wrap: true }, switcher));

                if (surface != null) {
                    children.push(
                        ui.surface({
                            key: "field",
                            image: surface,
                            fit: "fill",
                            w: SURFACE_W,
                            h: SURFACE_H,
                            radius: 8,
                            placeholder: "bg-weak",
                            onPointerDown: view.Handler((event) => {
                                stageFor(mode).pointerDown(event.nx ?? 0, event.ny ?? 0);
                                paintNow = true;
                                changed.Fire();
                            }),
                            onPointerMove: view.Handler((event) => {
                                stageFor(mode).pointerMove(event.nx ?? 0, event.ny ?? 0);
                                paintNow = true;
                            }),
                            onPointerUp: view.Handler(() => {
                                stageFor(mode).pointerUp();
                            }),
                        })
                    );
                    // Two lines: the hint wraps on its own, and the meter gets the next line
                    // instead of being squeezed off the end of the same row.
                    children.push(ui.text(hint(), BODY));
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