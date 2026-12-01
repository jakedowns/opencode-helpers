# Rune variants

OpenCode (Rune) is the Rust desktop app. It does **not** load the Electron app's
`gui-experimental` bundles — the server half loads and no command or panel appears — so a
plugin that wants to run there needs a second, Luau implementation. That is
[anomalyco/opencode-rune#1633](https://github.com/anomalyco/opencode-rune/issues/1633), still
open; the migration guide is
[`crates/opencode-plugin-spec/docs/writing-a-plugin.md`](https://github.com/anomalyco/opencode-rune/blob/main/crates/opencode-plugin-spec/docs/writing-a-plugin.md).

## Convention

A package that ships both keeps the Rune plugin in `rune/`:

```text
packages/<pkg>/
  src/                     Electron half (Solid + TS), bundled to dist/gui-experimental.cjs
  rune/                    Rune half: a complete plugin folder
    plugin.toml            id, name, version, contract, [[stores]]
    init.luau              plugin.defineWindow(...)
    *.luau                 local modules, required with @self/<name>
    README.md
```

- **Ids never collide with a built-in.** Rune refuses an installed plugin that takes a built-in
  id (`review`, `terminal`, `file`, `context`, `usage`, `goal`, `browser`, `debug`,
  `details`, `sources`, `ssh`, `updater`). Ours are `jakedowns-<thing>`.
- **Install** is a copy, not a build:
  `sh scripts/install-rune.sh <package>` (all packages at once without arguments). It reads the
  id from `plugin.toml` and copies into `~/Library/Application Support/rune-opencode/plugins/<id>`.
- **Trust**: Rune asks once per plugin and remembers the files' SHA-256, so editing a file asks
  again. `opencode-desktop --plugin-index` lists what loaded and what it contributed.
- **Contract**: declare the lowest version that carries what you use (`1.0` unless you need
  `Tabs`/`Images:LoadWorkspace` (1.14) or `Timeline:ScrollToMessage`/`Store:Memory` (1.15)).
- **Check**: `luau-compile --binary <file>` for syntax, `luau-analyze --mode=strict` for types
  on modules that do not touch host globals.

## API map

| Electron (`@opencode/plugin/gui`) | Rune (`@opencode/plugin`) |
| --- | --- |
| `Plugin.define({setup})` | `plugin.defineWindow(fn)` + `defineApp(fn)` |
| `ctx.add(Panel, …)` | `ctx:AddPanel({ id, title, icon, render })` |
| `ctx.add(Command, …)` | `ctx:AddCommand({ id, bind, slash, run })` |
| `ctx.add(MenuItem, {menu:"session.panel"})` | `ctx:AddMenuItem({ menu = "session.panel" })` |
| `ctx.add(ComposerPill, …)` | `ctx:AddComposerPill(…)` |
| `ctx.toast.show` | `Toast:Show/Info/Success/Error` |
| `ctx.dialogs.open/prompt/select` | `AddDialog` + `Dialog:Open/PromptAsync/SelectAsync` |
| `ctx.storage.store` | `[[stores]]` + `Store:Value(name, default)` |
| `ctx.layout.open/state` | `Layout:OpenPanel/PanelState/TogglePanel` |
| `ctx.sessions.current()` | `Sessions:Routed() / List() / Get()` |
| `ctx.tabs.open` | `Tabs:Open({ server, sessionId, focus })` |
| `ctx.client.rpc(X).m(input)` | `Server:RpcAsync("<rpcId>", "<method>", input)` |
| `ctx.client.<sdk>` | `Server:RequestAsync("GET", path)` / `Server:Resource` |
| `ctx.t("key")` + `i18n` | `I18n:T("key")` + `locales/en.json` |
| JSX / CSS | `ui.*` nodes, semantic tokens (`"surface-1"`, `"status-danger"`) |
| `<canvas>` | `Images:CreateSurface` + `Images:UpdateRgba` + `ui.surface` |

## Packaging status

| Package | Rune id | State |
| --- | --- | --- |
| `rune-test` | `rune-test` | ships: blocks, bevel lighting, cube, demos |
| `opencode-mymacros` | `jakedowns-macros` | ships |
| `review-panel` | `jakedowns-inbox` | ships |
| `opencode-search` | `jakedowns-search` | ships |
| `session-inspector` | `jakedowns-capabilities` | ships |
| `nudge-opencode` | `jakedowns-nudges` | ships read-only: telemetry, chips, health, usage, folded events |
| `theme-picker` | `jakedowns-themes` | ships as a gallery: themes are contributed with `AddTheme` and chosen in Settings › Appearance, because `Theme` is read-only |
| `progress tool` | `jakedowns-progress` | ships the panel, pill and core commands; server half unchanged; mutating RPCs (mute, purge, clear) stay in Electron |

### Contracts and RPCs

`Server:RpcAsync` is documented as contract 1.15, but the two ports that use it declare `1.0`. That is deliberate: any 1.x host runs a 1.0 plugin, so they load everywhere and report "did not answer" on an older host instead of being refused as incompatible. Raise the declared contract only if a port should be refused outright on older hosts.
| `launcher-panel` | — | blocked: no API lists the host's `session.panel` menu |
| `media-panel` | — | not ported: `Images:Load` refuses `file:`, and the three paged lists are a rewrite |
| `agentbook-plugin` | — | not ported: its sign-in needs `redirect: "manual"`, which `Http` does not expose |
| `audio-tool` | — | not ported: the Python daemon and a 1 360-line panel |

## Gaps worth filing upstream

1. No way to enumerate the host's panel menu (`Layout.side.menu` on Desktop) — launcher-panel's premise.
2. `Theme` is read-only; `Theme:Set` does not exist — no theme switcher can be written.
3. `HttpRequest` has no redirect control, and `HttpResponse` does not say where a redirect went.
4. `Images:Load` accepts `http(s):`, `/api/…`, `data:` and the plugin's own files, but not `file:`.
