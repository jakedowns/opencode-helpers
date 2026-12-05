// Example Sticky Header: iOS-style section headers for Rune's PsychoScript host.
//
// Rune has no CSS position:sticky, so this demo computes the sticky header:
//   - every row has a fixed height, so section starts are known without layout
//     measurement;
//   - onScroll records the offset;
//   - one header is drawn above the scroll area, translated up by the amount the
//     next section header has entered the top;
//   - the body still contains the real headers, so the next one is uncovered as
//     the overlay is pushed out.
//
// This is the push behavior iOS lists use. The real Capabilities panel cannot
// use it yet: its rows have variable heights, and the host exposes no layout
// measurement. There the open section's header is simply pinned.
//
// Contract: 1.15. Install with `sh rune-helpers/install.sh example-sticky`.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const BUILD = "2026-12-05.1823";
const HEADER_H = 34;
const ROW_H = 40;

/**
 * @typedef {object} DemoSection
 * @property {string} key
 * @property {string} title
 * @property {string} note
 * @property {number} rows
 */

/** @type {DemoSection[]} */
const SECTIONS = [
    { key: "long", title: "Long list", note: "40 rows", rows: 40 },
    { key: "second", title: "Second section", note: "20 rows", rows: 20 },
    { key: "third", title: "Third section", note: "12 rows", rows: 12 },
];

module.exports = plugin.defineWindow((ctx) => {
    const changed = ctx.CreateSignal();
    let scrollY = 0;

    /**
     * @param {DemoSection} section
     * @param {string} key
     * @returns {UiNode}
     */
    function header(section, key) {
        return ui.row(
            { key: key, w: "full", h: HEADER_H, align: "center", gap: 6, px: 8, fill: "surface-2" },
            [
                ui.text(section.title, { size: 12.5, weight: "semibold" }),
                ui.text(section.note, { size: 11, color: "text-weak" }),
                ui.badge({ text: String(section.rows) + " rows" }),
            ]
        );
    }

    /**
     * @param {DemoSection} section
     * @returns {UiNode[]}
     */
    function rows(section) {
        /** @type {UiNode[]} */
        const out = [];
        for (let index = 1; index <= section.rows; index += 1) {
            out.push(
                ui.row(
                    {
                        key: section.key + "-row-" + String(index),
                        w: "full",
                        h: ROW_H,
                        align: "center",
                        gap: 8,
                        px: 8,
                        fill: index % 2 === 0 ? "surface-1" : undefined,
                    },
                    [
                        ui.text("Row " + String(index), { size: 12 }),
                        ui.text(
                            index % 6 === 0
                                ? "The next section header pushes the pinned one out."
                                : "A normal row in the section body.",
                            { size: 10.5, color: "text-weak" }
                        ),
                    ]
                )
            );
        }
        return out;
    }

    /**
     * @param {DemoSection[]} sections
     * @returns {number[]}
     */
    function sectionStarts(sections) {
        /** @type {number[]} */
        const starts = [];
        let cursor = 0;
        for (const section of sections) {
            starts.push(cursor);
            cursor += HEADER_H + section.rows * ROW_H;
        }
        return starts;
    }

    ctx.AddPanel({
        id: "main",
        title: "Example Sticky Header",
        description: "iOS-style sticky headers that push each other",
        icon: "file-tree",
        order: 151,
        width: 360,
        render: (view) => {
            const starts = sectionStarts(SECTIONS);
            let activeIndex = 0;
            for (let index = 0; index < SECTIONS.length; index += 1) {
                if (scrollY >= starts[index]) {
                    activeIndex = index;
                }
            }
            const active = SECTIONS[activeIndex];
            const nextStart = activeIndex + 1 < SECTIONS.length ? starts[activeIndex + 1] : Number.POSITIVE_INFINITY;
            const push = Math.max(0, Math.min(HEADER_H, HEADER_H - (nextStart - scrollY)));

            const version = String(changed.Version()) + ":" + String(scrollY);
            return view.Memo("example-sticky", version, () => {
                /** @type {UiNode[]} */
                const body = [];
                for (const section of SECTIONS) {
                    body.push(header(section, "static-" + section.key));
                    for (const row of rows(section)) {
                        body.push(row);
                    }
                }

                return ui.col({ w: "full", h: "full", gap: 6, pad: 10 }, [
                    ui.row({ w: "full", align: "center", gap: 8 }, [
                        ui.col({ gap: 2, grow: 1, minW: 0 }, [
                            ui.row({ align: "center", gap: 6 }, [
                                ui.text("Example Sticky Header", { size: 15, weight: "semibold" }),
                                ui.text("build " + BUILD, { size: 10, color: "text-weaker" }),
                            ]),
                            ui.text(
                                "Scroll the body: each header sticks, then the next one pushes it out.",
                                { size: 11, color: "text-weak" }
                            ),
                        ]),
                    ]),
                    ui.divider({}),
                    ui.box({ w: "full", grow: 1, minH: 0 }, [
                        view.Memo("sticky-body", "static", () =>
                            ui.col(
                                {
                                    key: "content",
                                    w: "full",
                                    h: "full",
                                    scrollY: true,
                                    onScroll: view.Handler((event) => {
                                        const next =
                                            event.fy !== undefined && event.maxY !== undefined
                                                ? event.fy * event.maxY
                                                : Math.max(0, event.y ?? 0);
                                        if (next !== scrollY) {
                                            scrollY = next;
                                            changed.Fire();
                                        }
                                    }),
                                },
                                body
                            )
                        ),
                        ui.box(
                            {
                                w: "full",
                                pin: { top: 0, left: 0, right: 0 },
                                h: HEADER_H,
                                clip: true,
                                raise: true,
                            },
                            [
                                ui.box({ key: "pinned", w: "full", offset: { y: -push }, h: HEADER_H }, [
                                    header(active, "pinned-header"),
                                ]),
                            ]
                        ),
                    ]),
                ]);
            });
        },
    });
});
