> Part of the [opencode-helpers](../../README.md) monorepo.

# opencode-mymacros

<p><a href="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/opencode-mymacros/macros.png"><img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/opencode-mymacros/macros.png" width="420" alt="Macros panel listing slash macros"></a><br><sub>Mock session data, rendered from the real desktop panel.</sub></p>

Your own `/slash` and palette commands, defined once and reused everywhere.

A macro is three things: a slash name (`grill`), a palette title (`grill me`),
and the text it puts in the composer. Picking it **inserts** the text from the
user's side — it does not send it, so you can read or edit it first.

The included example:

```
/grill
```

inserts

```
use question tool to walk me through that
```

## Configure

Open **Macros** from the palette (**Macros: configure**) or from the side
panel's **+** menu. The panel lists the macros; **New macro** and **Edit** open
a small dialog with the three fields. Validation is deliberate: a slash name is
lowercase letters, digits, `-` or `_`, and must be unique.

Every macro becomes, immediately:

- a slash command in the composer (`/grill`),
- a palette entry (⌘P → its title), and
- a command in **Settings → Shortcuts**, so you can bind a key to it.

## Storage

Macros live in the desktop app's global store:

```
plugin.jakedowns.mymacros.prefs
```

so they follow you across projects, and a macro added in one window shows in
the others.

## Load

List the package in `opencode.json(c)`; Desktop reads only that file.

```jsonc
{
  "plugins": [
    { "package": "/path/to/opencode-helpers/packages/opencode-mymacros", "options": {} }
  ],
}
```

## Build

The panel and commands are a GUI part, so they ship as a bundle:

```bash
npm run build    # vite build → dist/gui-experimental.cjs
```

If `node_modules` here was installed on another platform, point esbuild at a
native binary first:

```bash
ESBUILD_BINARY_PATH=/path/to/node_modules/@esbuild/darwin-arm64/bin/esbuild \
  node ../../node_modules/vite/bin/vite.js build
```

The server part is `src/index.ts` and needs no build; the id is
`jakedowns.mymacros`.
