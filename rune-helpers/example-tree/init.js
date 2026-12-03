// Example Tree: a nested expand/collapse panel for Rune's PsychoScript host.
//
// The host has no accordion or <details> builder. This is the pattern:
//   - plain state (a Set of open ids) mutated by a press handler;
//   - ctx.CreateSignal() + changed.Fire() so the panel rebuilds;
//   - changed.Version() in the view.Memo version;
//   - ui.box with onPress for the header row, and a recursive ui.col for children.
//
// Only the header row has onPress, so pressing a row inside the body cannot
// collapse its parent: handlers belong to nodes, not to a bubbling DOM.
//
// Contract: 1.15. Install with `sh rune-helpers/install.sh example-tree`.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

/**
 * @typedef {object} TreeNode
 * @property {string} id
 * @property {string} label
 * @property {string} [detail]
 * @property {TreeNode[]} [children]
 */

/** @type {TreeNode[]} */
const TREE = [
    {
        id: "workspace",
        label: "Workspace",
        detail: "the open project",
        children: [
            {
                id: "src",
                label: "src",
                detail: "panel source",
                children: [
                    { id: "gui", label: "gui.tsx", detail: "Electron panel" },
                    { id: "collect", label: "collect.ts", detail: "data loading" },
                    { id: "report", label: "report.ts", detail: "standalone HTML" },
                ],
            },
            { id: "readme", label: "README.md", detail: "docs" },
        ],
    },
    {
        id: "permissions",
        label: "Permissions",
        detail: "what this session may do",
        children: [
            { id: "agent-rules", label: "agent rules", detail: "from config" },
            { id: "saved", label: "saved approvals", detail: "project" },
            { id: "session", label: "session rules", detail: "temporary" },
        ],
    },
    { id: "audit", label: "Audit prompt", detail: "a leaf: press me for a toast" },
];

module.exports = plugin.defineWindow((ctx) => {
    const Toast = ctx.GetService("Toast");
    const changed = ctx.CreateSignal();

    /** @type {Set<string>} */
    const openIds = new Set();

    /** @param {string} id */
    function toggle(id) {
        if (openIds.has(id)) {
            openIds.delete(id);
        } else {
            openIds.add(id);
        }
        changed.Fire();
    }

    /**
     * @param {TreeNode[]} nodes
     * @returns {string[]}
     */
    function branchIds(nodes) {
        /** @type {string[]} */
        const out = [];
        for (const node of nodes) {
            if (node.children && node.children.length > 0) {
                out.push(node.id);
                out.push(...branchIds(node.children));
            }
        }
        return out;
    }

    function expandAll() {
        for (const id of branchIds(TREE)) {
            openIds.add(id);
        }
        changed.Fire();
    }

    function collapseAll() {
        openIds.clear();
        changed.Fire();
    }

    /**
     * @param {View} view
     * @param {TreeNode} node
     * @returns {UiNode}
     */
    function renderNode(view, node) {
        const children = node.children ?? [];
        const hasChildren = children.length > 0;
        const open = hasChildren && openIds.has(node.id);
        const label = hasChildren
            ? ui.text(node.label, { size: 12.5, weight: "semibold" })
            : ui.text(node.label, { size: 12.5 });

        /** @type {(UiNode | null)[]} */
        const head = [
            ui.text(hasChildren ? (open ? "▾" : "▸") : "·", { size: 10, color: "text-weak" }),
            label,
            node.detail !== undefined ? ui.text(node.detail, { size: 11, color: "text-weak" }) : null,
            hasChildren ? ui.badge({ text: String(children.length) }) : null,
        ];

        const header = ui.box(
            {
                key: "row-" + node.id,
                role: "button",
                focusable: true,
                label: node.label,
                hover: "surface-hover",
                radius: 6,
                pad: 4,
                cursor: "pointer",
                onPress: view.Handler(() => {
                    if (hasChildren) {
                        toggle(node.id);
                    } else {
                        Toast.Info("Selected", node.label);
                    }
                }),
            },
            [ui.row({ align: "center", gap: 6 }, head)]
        );

        if (!open) {
            return ui.col({ key: "branch-" + node.id, gap: 0 }, [header]);
        }

        return ui.col({ key: "branch-" + node.id, gap: 0 }, [
            header,
            ui.col({ gap: 0, pl: 14, ml: 6 }, renderNodes(view, children)),
        ]);
    }

    /**
     * @param {View} view
     * @param {TreeNode[]} nodes
     * @returns {UiNode[]}
     */
    function renderNodes(view, nodes) {
        /** @type {UiNode[]} */
        const out = [];
        for (const node of nodes) {
            out.push(renderNode(view, node));
        }
        return out;
    }

    ctx.AddPanel({
        id: "main",
        title: "Example Tree",
        description: "A nested expand/collapse tree built from Rune primitives",
        icon: "file-tree",
        order: 150,
        width: 340,
        render: (view) => {
            const version = String(changed.Version());
            return view.Memo("example-tree", version, () =>
                ui.col({ w: "full", h: "full", gap: 8, pad: 10, scrollY: true }, [
                    ui.row({ align: "center", gap: 8 }, [
                        ui.col({ gap: 2, grow: 1, minW: 0 }, [
                            ui.text("Example Tree", { size: 15, weight: "semibold" }),
                            ui.text("Press a branch to open it; a leaf shows a toast.", {
                                size: 11,
                                color: "text-weak",
                            }),
                        ]),
                        ui.button({
                            text: "Expand all",
                            size: "small",
                            variant: "ghost",
                            onPress: view.Handler(expandAll),
                        }),
                        ui.button({
                            text: "Collapse all",
                            size: "small",
                            variant: "ghost",
                            onPress: view.Handler(collapseAll),
                        }),
                    ]),
                    ui.divider({}),
                    ui.col({ gap: 1 }, renderNodes(view, TREE)),
                ])
            );
        },
    });
});
