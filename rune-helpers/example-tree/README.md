# Example Tree — Rune / PsychoScript

A minimal, installable Rune panel that demonstrates nested expand/collapse:

- no accordion or `<details>` builder exists in the host; this builds one from
  `ui.box` + `onPress`, `ctx.CreateSignal()`, and `view.Memo`;
- every branch starts collapsed;
- pressing a branch header toggles it; pressing a leaf shows a toast;
- pressing a row inside an open branch does **not** collapse the parent, because
  only the header node has `onPress`;
- **Expand all** and **Collapse all** show the same state pattern in bulk.

## Install

From the repo root:

```sh
sh rune-helpers/install.sh example-tree
```

Then enable **Example Tree** in Rune's **Settings › Extensions › Plugins** (Rune
asks again after each file change), and open it from the side panel's **+** menu.

## How the state works

```js
const changed = ctx.CreateSignal();
const openIds = new Set();

function toggle(id) {
    if (openIds.has(id)) openIds.delete(id);
    else openIds.add(id);
    changed.Fire();
}
```

The render puts `changed.Version()` in the memo version:

```js
return view.Memo("example-tree", String(changed.Version()), () => { ... });
```

For an **accordion** (one branch open at a time), replace the `Set` with a
single `let openId = ""`:

```js
function toggle(id) {
    openId = openId === id ? "" : id;
    changed.Fire();
}

const open = openId === node.id;
```

Everything else stays the same.

## Files

| File | Purpose |
|---|---|
| `plugin.toml` | Rune manifest: id `jakedowns-example-tree`, contract `1.15`. |
| `init.js` | Window half: the panel, tree data and recursive renderer. |
| `tsconfig.json` | Typecheck with the repo's generated contract stubs. |

## Typecheck

```sh
node node_modules/typescript/lib/tsc.js --noEmit -p rune-helpers/example-tree
```
