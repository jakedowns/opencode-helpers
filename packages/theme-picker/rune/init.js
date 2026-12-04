// Themes: a gallery of the themes this plugin contributes to Rune.
//
// Rune's Theme service is read-only — Current, IsDark, Resolve, Font and a Changed signal.
// There is no Theme.Set, so nothing here can switch the active theme. What a plugin can do
// is AddTheme: contribute a theme that Rune lists in Settings › Appearance for the user to
// pick. This panel is the gallery around that list, not a switcher.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const palettes = require("./palettes");

/** @typedef {import("./palettes").Seeds} Seeds */
/** @typedef {import("./palettes").Palette} Palette */

// Props many nodes share, frozen: the host decodes a frozen object once and copies the node.
const HINT = Object.freeze({ size: 12, color: "text-weak" });
const MUTED = Object.freeze({ size: 11.5, color: "text-weak" });
const NAME = Object.freeze({ size: 13, weight: "semibold" });
const BADGE = Object.freeze({ size: 10.5, color: "text-weak" });
const LABEL = Object.freeze({ size: 11, color: "text-weaker", w: 40 });
// The swatch square, frozen: only its fill changes, laid over as a second object.
const SWATCH = Object.freeze({ w: 18, h: 18, radius: 5 });
const SWATCHES_ROW = Object.freeze({ gap: 4, align: "center" });

/**
 * ThemeSeeds' fields, in the order every swatch row reads.
 * @type {{ label: string, pick: (seeds: Seeds) => string }[]}
 */
const SWATCHES = [
    { label: "neutral", pick: (seeds) => seeds.neutral },
    { label: "primary", pick: (seeds) => seeds.primary },
    { label: "success", pick: (seeds) => seeds.success },
    { label: "warning", pick: (seeds) => seeds.warning },
    { label: "error", pick: (seeds) => seeds.error },
    { label: "info", pick: (seeds) => seeds.info },
    { label: "interactive", pick: (seeds) => seeds.interactive },
    { label: "diffAdd", pick: (seeds) => seeds.diffAdd },
    { label: "diffDelete", pick: (seeds) => seeds.diffDelete },
];

module.exports = plugin.defineWindow((ctx) => {
    const Layout = ctx.GetService("Layout");
    const Theme = ctx.GetService("Theme");
    const prefix = `${ctx.id}:`;

    const changed = ctx.CreateSignal();
    Theme.Changed.Connect(() => {
        changed.Fire();
    });

    // Publish every palette once. Rune lists each as `<plugin>:<id>` in Settings › Appearance;
    // AddTheme is a contribution, not a switch, so nothing is applied here.
    for (const palette of palettes) {
        ctx.AddTheme({
            id: palette.id,
            name: palette.name,
            light: { seeds: palette.light },
            dark: { seeds: palette.dark },
        });
    }

    /** @param {Seeds} seeds */
    function swatches(seeds) {
        const children = [];
        for (const entry of SWATCHES) {
            children.push(
                ui.box(SWATCH, {
                    fill: ui.hex(entry.pick(seeds)),
                })
            );
        }
        return ui.row(SWATCHES_ROW, children);
    }

    /** @param {Palette} palette */
    function card(palette) {
        return ui.col({ w: "full", gap: 6, pad: 10, radius: 8, border: "border-weak", borderWidth: 1 }, [
            ui.row({ gap: 6, align: "center", wrap: true }, [
                ui.text(palette.name, NAME),
                ui.text(prefix + palette.id, BADGE),
            ]),
            ui.row({ gap: 8, align: "center" }, [ui.text("dark", LABEL), swatches(palette.dark)]),
            ui.row({ gap: 8, align: "center" }, [ui.text("light", LABEL), swatches(palette.light)]),
        ]);
    }

    /** @param {View} view */
    function appearanceButton(view) {
        return ui.button({
            text: "Open Settings › Appearance",
            icon: "palette",
            variant: "neutral",
            onPress: view.Handler(() => {
                Layout.OpenSettings("appearance");
            }),
        });
    }

    ctx.AddCommand({
        id: "themes",
        title: "Themes: gallery",
        description: "The themes this plugin contributes, and where to pick one",
        keywords: "theme themes palette colour color appearance swatch",
        group: "Themes",
        section: "general",
        bind: "mod+alt+t",
        run: () => {
            Layout.TogglePanel("themes");
        },
    });

    ctx.AddPanel({
        id: "themes",
        title: "Themes",
        description: "Themes this plugin contributes",
        icon: "palette",
        order: 160,
        width: 360,
        render: (view) => {
            return view.Memo("themes", changed.Version(), () => {
                const children = [];

                children.push(
                    ui.text(
                        "Rune's Theme service is read-only: no plugin can switch the active theme. " +
                            "These themes are contributed with AddTheme — pick one yourself in Settings › Appearance.",
                        HINT
                    )
                );

                const current = Theme.Current();
                children.push(
                    ui.row({ gap: 6, align: "center", wrap: true }, [
                        ui.text("In use:", MUTED),
                        ui.text(current.name, { size: 12, weight: "semibold" }),
                        ui.text(current.scheme, BADGE),
                    ])
                );

                children.push(appearanceButton(view));
                children.push(ui.divider({}));

                const legend = [];
                for (const entry of SWATCHES) {
                    legend.push(entry.label);
                }
                children.push(ui.text("Seed order: " + legend.join(" · "), MUTED));

                for (const palette of palettes) {
                    children.push(card(palette));
                }

                children.push(appearanceButton(view));
                return ui.col({ w: "full", h: "full", gap: 10, pad: 12, scrollY: true }, children);
            });
        },
    });
});
