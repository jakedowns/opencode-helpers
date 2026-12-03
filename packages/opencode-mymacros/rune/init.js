// Macros: your own /slash and palette commands, configured in a side panel. A macro is a
// name, a palette title and the text it puts in the composer — from the user's side, so it
// can be read and edited before sending.
//
// Rune half of packages/opencode-mymacros. The Electron half is src/gui.tsx; both keep the
// same store name and macro shape, so the definitions line up.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

/** @typedef {{ id: string, slash: string, title: string, text: string }} Macro */
/** @typedef {{ macros: Macro[] }} Prefs */

/** The one included example: /grill and "grill me". @type {Macro} */
const EXAMPLE = {
    id: "grill",
    slash: "grill",
    title: "grill me",
    text: "use question tool to walk me through that",
};

const HINT = Object.freeze({ size: 12, color: "text-weak" });
const MUTED = Object.freeze({ size: 12, color: "text-weak" });
// The character classes a slash name is built from: it starts with one of PREFIX and holds
// only SLASH characters after that.
const SLASH = "a-z0-9_-";
const PREFIX = "a-z0-9";
const FIRST_CHAR = new RegExp("^[" + PREFIX + "]");
const SLASH_ONLY = new RegExp("^[" + SLASH + "]+$");

/**
 * Lua's trim: `text:gsub("^%s+", ""):gsub("%s+$", "")`, spelled with JS's regular expression.
 * @param {string} text
 * @returns {string}
 */
function trim(text) {
    return text.replace(/^\s+/, "").replace(/\s+$/, "");
}

/**
 * @param {string} text
 * @returns {string}
 */
function cleanSlash(text) {
    return trim(text).replace(/^\//, "").toLowerCase();
}

/**
 * @param {string} name
 * @returns {boolean}
 */
function validSlash(name) {
    if (name === "" || !FIRST_CHAR.test(name)) {
        return false;
    }
    return SLASH_ONLY.test(name);
}

module.exports = plugin.defineWindow((ctx) => {
    const Store = ctx.GetService("Store");
    const Composer = ctx.GetService("Composer");
    const Layout = ctx.GetService("Layout");
    const Dialog = ctx.GetService("Dialog");
    const System = ctx.GetService("System");
    const Toast = ctx.GetService("Toast");

    const prefs = Store.Value("prefs", /** @type {Prefs} */ ({ macros: [EXAMPLE] }));
    const changed = ctx.CreateSignal();

    /** @returns {Macro[]} */
    function macros() {
        return prefs.Get().macros;
    }

    /** @param {Macro[]} next */
    function save(next) {
        prefs.Set({ macros: next });
        changed.Fire();
    }

    // One command per macro, re-registered whenever the list changes.
    /** @type {Contribution[]} */
    const live = [];
    function republish() {
        for (const contribution of live) {
            contribution.Withdraw();
        }
        live.length = 0;
        for (const macro of macros()) {
            live.push(
                ctx.AddCommand({
                    id: "macro." + macro.id,
                    title: macro.title !== "" ? macro.title : macro.slash,
                    description: macro.text,
                    keywords: "macro slash " + macro.slash,
                    group: "Macros",
                    section: "prompt",
                    slash: { name: macro.slash },
                    run: () => {
                        if (!Composer.Active()) {
                            Toast.Info("Macros", "Open a session first");
                            return;
                        }
                        Composer.InsertText(macro.text);
                        Composer.Focus();
                    },
                })
            );
        }
    }
    republish();
    prefs.Changed.Connect(() => {
        republish();
        changed.Fire();
    });

    // The editor fields are created once: the n-th field a setup makes is the same field after
    // a hot reload, so a dialog reopens with what the user last typed.
    const slashField = ctx.CreateEditor("");
    const titleField = ctx.CreateEditor("");
    const textField = ctx.CreateEditor("");
    /** @type {Macro | null} */
    let editing = null;
    let problem = "";

    function commit() {
        const name = cleanSlash(slashField.Text());
        if (!validSlash(name)) {
            problem = "A slash name is lowercase letters, digits, - or _.";
            changed.Fire();
            return;
        }
        const body = trim(textField.Text());
        if (body === "") {
            problem = "Say what it inserts.";
            changed.Fire();
            return;
        }
        const id = editing !== null ? editing.id : System.RandomId();
        for (const macro of macros()) {
            if (macro.id !== id && macro.slash === name) {
                problem = "That slash name is already a macro.";
                changed.Fire();
                return;
            }
        }
        let title = trim(titleField.Text());
        if (title === "") {
            title = name;
        }
        /** @type {Macro[]} */
        const next = [];
        let replaced = false;
        for (const macro of macros()) {
            if (macro.id === id) {
                replaced = true;
                next.push({ id: id, slash: name, title: title, text: body });
            } else {
                next.push(macro);
            }
        }
        if (!replaced) {
            next.push({ id: id, slash: name, title: title, text: body });
        }
        save(next);
        Dialog.Close();
    }

    /** @param {Macro | null} macro */
    function edit(macro) {
        editing = macro;
        problem = "";
        slashField.SetText(macro !== null ? macro.slash : "");
        titleField.SetText(macro !== null ? macro.title : "");
        textField.SetText(macro !== null ? macro.text : "");
        Dialog.Open("edit");
    }

    /** @param {Macro} macro */
    function remove(macro) {
        /** @type {Macro[]} */
        const next = [];
        for (const item of macros()) {
            if (item.id !== macro.id) {
                next.push(item);
            }
        }
        save(next);
        Toast.Success("Macros", "Deleted /" + macro.slash);
    }

    ctx.AddDialog({
        id: "edit",
        title: "Macro",
        size: "normal",
        render: (view) => {
            const version = `${changed.Version()}:${slashField.Version()}:${titleField.Version()}:${textField.Version()}:${editing !== null}`;
            return view.Memo("edit", version, () => {
                /** @type {UiNode[]} */
                const children = [
                    ui.field({ label: "Slash name", editor: slashField, placeholder: "grill" }),
                    ui.field({ label: "Palette title", editor: titleField, placeholder: "grill me" }),
                    ui.field({
                        label: "Inserts",
                        editor: textField,
                        placeholder: EXAMPLE.text,
                        multiline: true,
                        minH: 88,
                    }),
                ];
                if (problem !== "") {
                    children.push(ui.text(problem, { size: 12, color: "status-danger" }));
                }
                children.push(
                    ui.row({ gap: 6, justify: "end" }, [
                        ui.button({
                            text: "Cancel",
                            size: "small",
                            variant: "ghost",
                            onPress: view.Handler(() => {
                                Dialog.Close();
                            }),
                        }),
                        ui.button({
                            text: "Save",
                            size: "small",
                            variant: "contrast",
                            onPress: view.Handler(commit),
                        }),
                    ])
                );
                return ui.col({ gap: 10 }, children);
            });
        },
    });

    ctx.AddCommand({
        id: "configure",
        title: "Macros: configure",
        description: "Your /slash and palette macros",
        keywords: "macro macros slash prompt snippet",
        group: "Macros",
        section: "prompt",
        bind: "mod+shift+m",
        run: () => {
            Layout.TogglePanel("macros");
        },
    });


    ctx.AddPanel({
        id: "macros",
        title: "Macros",
        description: "Your /slash and palette macros",
        icon: "console",
        order: 150,
        width: 320,
        render: (view) => {
            const version = `${changed.Version()}:${prefs.Version()}`;
            return view.Memo("panel", version, () => {
                /** @type {UiNode[]} */
                const children = [];
                children.push(
                    ui.text(
                        "Each macro is a /slash and a palette command. Both insert its text into the composer, from your side.",
                        HINT
                    )
                );

                const list = macros();
                if (list.length === 0) {
                    children.push(ui.text("No macros yet.", MUTED));
                }
                for (const macro of list) {
                    children.push(
                        ui.row({ gap: 6, align: "center", py: 6 }, [
                            ui.col({ gap: 2, grow: 1, minW: 0 }, [
                                ui.text("/" + macro.slash, { size: 13, weight: "semibold" }),
                                ui.text(macro.title, { size: 12, color: "text-weak" }),
                            ]),
                            ui.button({
                                text: "Edit",
                                size: "small",
                                variant: "ghost",
                                onPress: view.Handler(() => {
                                    edit(macro);
                                }),
                            }),
                            ui.button({
                                text: "Delete",
                                size: "small",
                                variant: "ghost-muted",
                                onPress: view.Handler(() => {
                                    remove(macro);
                                }),
                            }),
                        ])
                    );
                    children.push(ui.divider({}));
                }

                children.push(
                    ui.button({
                        text: "New macro",
                        variant: "neutral",
                        onPress: view.Handler(() => {
                            edit(null);
                        }),
                    })
                );
                return ui.col({ w: "full", h: "full", gap: 10, pad: 12, scrollY: true }, children);
            });
        },
    });
});
