# Rune variants

OpenCode (Rune) is the Rust desktop app. It does **not** load the Electron app's
`gui-experimental` bundles — the server half loads and no command or panel appears — so a
plugin that wants to run there needs a second implementation under `rune/`. That is
[anomalyco/opencode-rune#1633](https://github.com/anomalyco/opencode-rune/issues/1633), still
open.

That half is **CommonJS JavaScript** ("PsychoScript"), not Luau. Rune `0.0.0-dev-1391`
(app `dev-528`) removed the Luau host entirely: an `init.luau` plugin fails with
`the script has no init.js`. Every package here was ported in December 2026; the `.luau` files
are kept beside the JS as reference. How to port, and the full contract-1.15 API, live in
[`rune-psychoscript.md`](./rune-psychoscript.md) and `docs/psychoscript/`.

## Convention

```text
packages/<pkg>/
  src/                     Electron half (Solid + TS), bundled to dist/gui-experimental.cjs
  rune/                    Rune half: a complete plugin folder
    plugin.toml            id, name, version, contract, [[stores]]
    init.js                window half: module.exports = plugin.defineWindow((ctx) => { … })
    app.js                 optional app half, runs once per process
    *.js                   local modules, required as require("./name")
    *.luau                 pre-port reference only — not loaded
    README.md
```

- **Ids never collide with a built-in.** Rune refuses an installed plugin that takes a built-in
  id (`review`, `terminal`, `file`, `context`, `usage`, `goal`, `browser`, `debug`,
  `details`, `sources`, `ssh`, `updater`, `btw`, `microsoft-office`, `pairing`,
  `rune-ui`, `wsl`). Ours are `jakedowns-<thing>` — and the id often differs from the package
  name, so read `plugin.toml` rather than inferring it.
- **Install** is a copy, not a build:
  `sh scripts/install-rune.sh <package>` (all packages at once without arguments). It reads the
  id from `plugin.toml` and copies `plugin.toml`, `*.js` and `*.luau` into
  `~/Library/Application Support/rune-opencode/plugins/<id>`.
- **Trust**: Rune asks once per plugin and remembers the files' SHA-256, so any edit — including
  a fresh port — asks again. Approving is a Settings › Extensions › Plugins click; nothing on
  disk can do it.
- **Verify loading** without opening the UI:
  `"/Applications/OpenCode (Rune).app/Contents/MacOS/opencode-desktop" --plugin-index`.
  `Waiting for your OK` is healthy, `On` means enabled, `Failed` plus `the script has no
  init.js` means the folder is still Luau-only.
- **Contract**: declare the lowest version that carries what you use. In practice every plugin
  here declares `1.15`, because `Server.RpcAsync` — the only way a plugin reaches its own
  server half — is 1.15. Check `api.md` for per-symbol "`Since`" notes.
- **Check the code**: `node node_modules/typescript/lib/tsc.js` with `allowJs`, `checkJs`,
  `strict`, `skipLibCheck`, `"lib": ["ES2022"]`, `"types": []`, against
  `docs/psychoscript/types/*.d.ts`. The repo's `.bin/tsc` shim is broken.

## API map

| Electron (`@opencode/plugin/gui`) | Rune (`@opencode/plugin`) |
| --- | --- |
| `Plugin.define({setup})` | `plugin.defineWindow((ctx) => {…})` + `.defineApp` |
| `ctx.add(Panel, …)` | `ctx.AddPanel({ id, title, icon, render })` |
| `ctx.add(Command, …)` | `ctx.AddCommand({ id, bind, slash, run })` |
| `ctx.add(MenuItem, {menu:"session.panel"})` | `ctx.AddMenuItem({ menu: "session.panel" })` |
| `ctx.add(ComposerPill, …)` | `ctx.AddComposerPill(…)` |
| `ctx.toast.show` | `Toast.Show / Info / Success / Error` |
| `ctx.dialogs.open/prompt/select` | `AddDialog` + `Dialog.Open / PromptAsync / SelectAsync` |
| `ctx.storage.store` | `[[stores]]` + `Store.Value(name, default)` (or `Store.Memory`) |
| `ctx.layout.open/state` | `Layout.OpenPanel / PanelState / TogglePanel` |
| `ctx.sessions.current()` | `Sessions.Routed() / List() / Get()` |
| `ctx.tabs.open` | `Tabs.Open({ server, sessionId, focus })` |
| `ctx.client.rpc(X).m(input)` | `await Server.RpcAsync("<rpcId>", "<method>", input)` |
| `ctx.client.<sdk>` | `Server.RequestAsync("GET", path)` / `Server.Resource` |
| `ctx.t("key")` + `i18n` | `I18n.T("key")` + `locales/en.json` |
| JSX / CSS | `ui.*` nodes, semantic tokens (`"surface-1"`, `"status-danger"`) |
| `<canvas>` | `Images.CreateSurface` + `Images.UpdateRgba` + `ui.surface` |

Reads are synchronous and cheap; anything returning a Promise (`RpcAsync`, `RequestAsync`,
`task.wait`) must be awaited outside a render — `task.spawn` an async function instead.

## Packaging status

| Package | Rune id | State |
| --- | --- | --- |
| `rune-test` | `rune-test` | ships: blocks, bevel lighting, cube, seven demos, surfaces |
| `opencode-mymacros` | `jakedowns-macros` | ships |
| `review-panel` | `jakedowns-inbox` | ships |
| `opencode-search` | `jakedowns-search` | ships |
| `session-inspector` | `jakedowns-capabilities` | ships |
| `nudge-opencode` | `jakedowns-nudges` | ships read-only: telemetry, chips, health, usage, folded events |
| `theme-picker` | `jakedowns-themes` | ships as a gallery: themes are contributed with `AddTheme` and chosen in Settings › Appearance, because `Theme` is read-only |
| `progress-tool` | `jakedowns-progress` | ships the panel, pill, event hook and commands; the server half is unchanged |
| `launcher-panel` | — | blocked: no API lists the host's `session.panel` menu |
| `media-panel` | — | not ported: workspace files load fine, but media **outside** the workspace has no direct reader (only `Process` + base64), and the three paged lists are a rewrite |
| `agentbook-plugin` | — | not ported: its sign-in needs `redirect: "manual"`, which `Http` does not expose |
| `audio-tool` | — | not ported: the Python daemon and a 1,360-line panel |

All eight shipped ports declare contract `1.15` and were accepted by the host
(`Installed, Waiting for your OK` on a clean install). They are typechecked against the generated
stubs and smoke-tested against a stub host; they have **not** been visually verified panel by
panel.

## Gaps worth filing upstream

1. No way to enumerate the host's panel menu (`Layout.side.menu` on Desktop) — launcher-panel's premise.
2. `Theme` is read-only; `Theme.Set` does not exist — no theme switcher can be written.
3. `HttpRequest` has no redirect control, and `HttpResponse` does not say where a redirect went.
4. There is **no general `file:` image source**. `Images.Load` takes `http(s):`, `/api/…`, a
   `data:` URL (base64 works) and a path inside the plugin's own folder; `Images.LoadWorkspace`
   covers images inside the active workspace off disk. Video (`Video.Open`) and audio
   (`Audio.PlayFileAsync`) take the same set. Anything **outside** the workspace has no reader —
   the only route is `Process.RunAsync` plus a `data:` URL. Base64 is supported, just rarely the
   right answer: a workspace file needs none, and a large embed costs ~33% in size and memory.
5. `icon` and `IconName` are plain `string`; a typo fails silently at render rather than at typecheck.
6. `PanelSpec.launcher` defaults to **true**, so every panel is already listed in the + menu /
   New tab view. Adding a `session.panel` `AddMenuItem` for the same panel lists it twice — and
   when both share an `id` the host also logs `duplicate sibling key`
   (`side-launch-<pluginId>-<id>`). Ours contribute the panel only: no `AddMenuItem`, launcher
   left at its default. (The built-ins do the reverse — launcher off, menu item on — which works
   equally well but hides the panel from the New tab view.)
