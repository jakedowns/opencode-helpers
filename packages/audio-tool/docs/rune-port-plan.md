# Porting `audio-tool` to Rune — plan and options

Status: **decision document**, nothing built. Written 2026-12-03 against
`packages/audio-tool` as it stands and Rune `0.0.0-dev-1391` (app `dev-528`,
PsychoScript contract 1.15). No code, no daemon runs and no app launches were part
of this pass; every Rune claim below is cited to `docs/psychoscript/api.md`
("api.md:N") or a `.d.ts`, and anything I could not confirm is marked
**UNKNOWN** instead of guessed.

---

## 0. The short version

Three facts decide this port, and only one of them is about code volume:

1. **Rune cannot synthesise speech.** `Audio` gives OS text-to-speech
   (`SpeakAsync`, api.md:629) and clip playback (`PlayFileAsync` 632,
   `PlayBytesAsync` 633). There is no "render this text to a WAV" service, so
   Piper, `length_scale`, the mp3/m4a artefacts and the share links have no host
   equivalent. Option A therefore changes the *voice*, not just the plumbing.
2. **The queue's mechanism has no Rune equivalent.** There is no file access
   outside the active workspace (`Workspace.WriteFileAsync`, api.md:431), no
   `flock`, no socket client. The one-drainer guarantee, the `playing/played/
   failed` folders and cross-process dedupe all reduce to "one app, one in-app
   queue".
3. **The queue's policy maps well.** `Sessions.Changed` (150), `Session.status`
   (2961), `Session.parentId` (2941), `Timeline.Turns` (4887), `Store` (214) and
   `McpToolSpec` (4452) cover "which reply, muted or not, deduped, and callable
   by the agent" with no Python at all.

**Headline recommendation:** build **Option A** (in-plugin queue, OS voice,
`Store`-backed) in the phase order of §5, and treat **Option B** (spawn
`audioq.py`) as a separate product decision gated on Decision 1. Do not start
with B: it is not a port, it is Rune as a thin client to the existing Python
stack, and its IPC path through `Store` is unproven (§7.6).

---

## 1. What exists today

### 1.1 Mechanism — the queue and the drainer

Everything here is `audioq.py` unless stated.

| Piece | Where | What it actually does |
|---|---|---|
| Queue layout | 1–22 (docstring), 87–96 | `<id>.wav` + `<id>.json`, plus `playing/`, `played/`, `failed/`, `.drain.lock`, `.play.lock`, `.dedupe.lock`, `drain.log` |
| Atomic visibility | 473–540 | Synthesise to `*.part`, write the JSON sidecar first, `fsync`, then `os.replace` the WAV into place. A visible WAV always has its text; a visible item is never rewritten. |
| ID / ordering | 496, 502–506 | Zero-padded `time.time_ns()` + pid + 6 hex, minted at **enqueue** time (not synthesis time), so slow producers cannot reorder. Front items get a `!` prefix, which sorts before digits. |
| Single drainer | 1113–1131 | Non-blocking `flock` on `.drain.lock`; a second drainer prints one line and exits 0. |
| Claim / finish | 683–721 | `os.replace` into `playing/` before playing (cannot be claimed twice), then into `played/` or `failed/`; failures get `<id>.err`. |
| Startup recovery | 722–729 | Anything left in `playing/` is moved to `failed/` — never replayed. |
| Pruning | 730–753, 659–682 | `played/` keeps the newest 100 by mtime; `.part` older than 6 h and orphan sidecars older than 60 s are deleted; `drain.log` rotates at 1 MiB (636–649). |
| Playback + watchdog | 918–1112 | Spawns `afplay`/`aplay`, publishes `.playing.json` every 0.5 s, polls `.playback-control.json` every 0.1 s for pause/resume/seek/rate/next, kills a player that overruns its WAV by 3 s (watchdog; 875–917 also sweeps players orphaned by a dead drainer). |
| Seek | 812–826 | Trims the WAV from the target offset and restarts the player — real seek, because the player is a child process. |
| Dedupe | 377–465 | Text normalised (295), then `playing/`, queue and `played/` scanned for the same text within a window, optionally scoped to one session; `.dedupe.lock` closes the check-then-enqueue race. |
| Auto-dedupe of alerts | 73, 480–481 | Any text containing "needs your attention" gets a 180 s dedupe even when no flag was passed. |
| Synthesis path | 295–376 | Unix-socket request to `piperd.py` (299), one-shot `piper` fallback (329). `piperd.py` keeps the model resident (its docstring, 1–20). |
| CLI | 1272–1450 | `say`, `enqueue`, `list`, `status`, `clear`, `drain`, plus `share/serve/pair/devices/revoke` delegated to `share.py`. |

`share.py` (1,596 lines) is a separate subsystem: loopback HTTP file server,
pairing, HMAC session tokens, optional `opentunnel`/`tailscale` tunnel, QR
codes. It is not part of the queue and should be judged separately (§4).

### 1.2 Policy — what gets said, when, and to whom

All in `plugin/index.ts` unless stated.

| Rule | Where | Detail |
|---|---|---|
| Trigger | 3026 | `session.hook("experimental.idle")` — one utterance per finished turn, not per token. |
| Text source | 1036–1051 | Last assistant message from `ctx.session.context()`. |
| Cleanup | 315–342 | Strips fences, inline code, URLs, hashes, paths, tables and markdown marks; drops sentences under two words. |
| Chunking | 344–384 | Splits at sentence/clause boundaries to `maxChars` (default 2000). |
| Duplicate turn guard | 2298, 3105–3112 | In-memory `spoken` set of message ids. |
| Duplicate text guard | 1073–1089, 2226 | 20 s cooldown keyed on session+text, plus `speakInFlight` so the same line cannot be double-queued while synthesising. |
| Alert throttles | 1091–1117, 2227, 3004–3024 | `permission.asked` events become "`<session>` needs your attention", 180 s per session, `--front`, cross-process stamp file. |
| Mutes | 1602–1620, `state.ts` 277–300 | Three scopes: session id, project (directory), global. Any one silences. |
| Subagents | 2270–2286, 3038–3046 | `parentId` present + `speakSubagents` off means skip. |
| Preamble | `audioq.py` 198–240 | "`{session}, here: {msg}`"; the session title comes from a sqlite read of `opencode.db` (index.ts 371–386). |
| Output sink (host) | 2241–2313 | A 2 s timer writes queue counts, playback, cache and audio state into the shared folder; another re-reads a per-machine mode override. |
| Output sink (client) | 644–833, 1985–2010 | Polls `.voice-requests/`, plays locally, writes control requests back. |
| Retention | 886–944, `state.ts` 444–458 | Purges generated WAVs older than N days, tracks bytes freed. |
| History | 997–1025 | `.voice-index.json`, newest-first, 20 shown. |

The mechanism is ~60% of `audioq.py`; the policy is ~25% of `index.ts`. They
port very differently.

### 1.3 The two-machine mode that will not survive

`host`/`client`/`remote` (index.ts 62–64, 2317–2370) exists because the Electron
plugin can run inside a *server* on another machine while the sound card is on
this one, sharing `/media/share` between them. It relies on a shared writable
folder, `.voice-requests/` as a mailbox, a per-machine override file, a host
heartbeat, and an "another host is active" warning in the panel (gui.tsx ~700).

Rune has one app, one machine, and plugins run in a **window** half; `Audio` is
window-half only (api.md:623). `Workspace` is confined to the active workspace
(api.md:417–445), and `App.PluginDataDir()` (386) hands out a path with **no
documented reader or writer**. So the shared-folder protocol has nowhere to
live. Drop host/client/remote wholesale; the replacement is "speak in the app
that is open" (§4).

### 1.4 The Electron surface, by size

| File | Lines | Role |
|---|---:|---|
| `plugin/index.ts` | 3,172 | options, config, mode switch, synthesis+enqueue, policy hooks, RPC handlers, state assembly |
| `plugin/src/gui.tsx` | 1,422 | the whole panel (Solid JSX + inline CSS) |
| `plugin/state.ts` | 617 | JSON state file, mutes, stats, playback, overrides |
| `plugin/rpc.ts` | 443 | typed RPC schema shared with the GUI |
| `plugin/src/tui.tsx` | 380 | terminal sidebar panel |
| `plugin/commands.ts` | 126 | 11 palette commands + 5 slash aliases |
| `audioq.py` / `piperd.py` / `share.py` | 1,450 / 186 / 1,596 | queue / resident Piper / sharing |
| `tests/` | 471 | 3 pytest files |

The brief's "~3.6k lines across four files" matches the four non-panel TS files
(4,358 lines by `wc -l`); the panel is another 1,422, and that is the part that
cannot be copied.

---

## 2. Capability matrix

### 2.1 Rune services this port would actually use

| Need | API | Cite | Notes |
|---|---|---|---|
| Session list / change | `Sessions.List`, `.Get`, `.Changed` | api.md:140–150 | `Changed` fires **with a session after it changes** (150) — the idle edge has to be derived from `status`/`busy`. |
| Session status | `Session.status`, `.busy`, `.updated`, `.parentId`, `.title` | api.md:2931–2962 | `"idle"`, `"busy"`, `"waiting-permission"`, `"error"` (2961). Kills the sqlite title hack. |
| Turn text | `Timeline.Turns(sessionId?)` | api.md:713–720, 4887–4897 | Each turn has `role`, `text`, `completed`, `timestamp`. Window half only. |
| Server events | `Server.OnEvent(prefix, {server})` | api.md:174, 4526–4532 | Prefix-matched event stream; the exact type strings are the OpenCode server's, **not documented in api.md** (UNKNOWN, §7.4). |
| Speak | `Audio.SpeakAsync(text, {voice, rate})` | api.md:629, 3781–3788 | **Cancels any prior utterance** (629) — a queue is mandatory, and concurrency is a bug. |
| Stop | `Audio.StopSpeaking()` | api.md:630 | Documented as plugin-scoped. |
| Voices | `Audio.VoicesAsync()` | api.md:631, 3798–3808 | `{id, name, locale}` — the voice picker is real. |
| Clip playback | `PlayFileAsync` / `PlayBytesAsync` | api.md:632–633, 3790–3796 | `volume` only; up to 32 MiB for bytes. |
| Pause / resume clip | `Audio.Pause` / `Audio.Resume` | api.md:634–635 | Clip playback only, not speech. |
| Persistence | `Store.Value` / `.SessionValue` / `.Memory` | api.md:214–222, 3221–3238 | Shared by halves and windows; disk within 250 ms; `Memory` survives hot reload, not restart. |
| Mic (not used today) | `ListInputDevicesAsync`, `StartCaptureAsync` | api.md:637–638, 3830–3841 | Nothing in the current plugin records audio; ignore for v1. |
| Config | `Workspace.ReadFileAsync` | api.md:423 | `.dev/audiomode.jsonc` is inside the workspace, so it is readable — but JSONC must be stripped in JS (port `audioq.py` 111–147). |
| Panel | `AddPanel`, `PanelSpec` | api.md:74, 4008–4036 | `render(view, props)` is synchronous; async work goes in `task.spawn`. |
| Commands | `AddCommand`, `CommandSpec`, `CommandSlash` | api.md:73, 3907–3915, 3917–3946 | Palette + keybind + `/voice`. |
| Settings | `AddSettingsPage`, `AddSetting` | api.md:75–76, 4039–4105 | Full page, or rows under Settings › Plugins. |
| Agent-facing call | `AddMcpTool`, `McpToolSpec` | api.md:89, 4452–4461 | Replaces "agent shells out to `audioq.py say`". **`call` fails after 30 s** (4460) — enqueue and return, never wait for playback. |
| Toasts / system notification | `Toast.*`, `Notifications.Notify` | api.md:247–256, 409–416 | Error toasts persist until dismissed (254). |
| Logging | `Console.Log/Warn/Error/Lines` | api.md:234–245 | The panel can render `Console.Lines()` directly — a free debug pane. |
| Timers | `task.spawn/delay/wait` | api.md:45–55 | There is **no** `setInterval`/`setTimeout` (grep of api.md and the `.d.ts` finds none); loops are `while (running) await task.wait(n)`. |
| Jump to session | `Tabs.Open`, `Layout.OpenPanel` | api.md:284–295, 305 | "Jump to the speaker" survives. |
| Options / dirs | `App.PluginOptions()`, `.PluginDataDir()`, `.TempDir()` | api.md:385–387 | Options yes; the two dirs are paths with no documented file I/O for plugins. |
| Hot reload | `BindHotState`, `Disposing`, `Store.Memory` | api.md:70, 91, 222 | Save/restore plain state across a code reload; flush on `Disposing`. |

### 2.2 Feature-by-feature

Legend: **yes** = host API suffices; **partial** = possible with a behaviour
change; **no** = no API, redesign required.

| Capability today | Electron implementation | Rune | Verdict |
|---|---|---|---|
| Synthesise a reply to audio | Piper daemon/socket (`audioq.py` 295–376) | none — OS TTS only (api.md:629) | **no** |
| Voice choice | Piper `.onnx` models + `length_scale` (`audioq.py` 44–47) | OS voices + `rate` (api.md:629, 631, 3781) | **partial** |
| Speak one thing | `audioq.py say` | `Audio.SpeakAsync` | **yes** |
| FIFO queue | filenames + `flock` | in-memory array in `Store` | **partial** |
| Exactly one drainer, app-wide | `.drain.lock` | no lock API, so a lease in `Store` (§3.1) | **partial** |
| Queue survives app restart | filesystem | `Store` (214–222) | **partial** (≤250 ms exposure) |
| Queue shared with CLI / other apps | queue directory | no | **no** |
| Atomic "visible means synthesised" | `os.replace` (473–540) | nothing to be atomic about; enqueue is a `Store.Set` | **yes** (by construction) |
| Cross-process dedupe | `.dedupe.lock` + sidecar scan | one app, one `Store` — strictly easier | **yes** |
| Duplicate-turn guard | in-memory `Set` | `Store.Memory` + message id | **yes** |
| Mutes (session/project/global) | JSON state file | `Store.Value` + `Session.parentId`/`directory` | **yes** |
| Subagent skip | `parentId` | `Session.parentId` (2941) | **yes** |
| Permission alert | `permission.asked` SSE (3004) | `Session.status === "waiting-permission"` (2961) or `Server.OnEvent` | **partial** (edge detection needed) |
| Preamble with session title | sqlite read (371–386) | `Sessions.Get(id).title` | **yes** (better) |
| Playback position / duration | `.playing.json`, 0.5 s publish | none: `SpeakAsync` returns `boolean` | **no** |
| Pause / seek / speed a reply | SIGSTOP + WAV trim + player rate | speech: stop only; clips: pause/resume, no seek, no rate | **no** |
| Volume | `wpctl`/sink control (1712–1740) | none for speech; `volume` per clip call (3792) | **no** |
| Played history + replay | `.voice-index.json`, wav files | keep the last N **texts** in `Store`; replay = speak again | **partial** |
| Reply artefacts (mp3/m4a, link) | ffmpeg + output dir (1400–1560) | no file writer outside the workspace | **no** |
| Share links / QR / pairing | `share.py`, tunnel | `Http` is client-only; no server, no tunnel | **no** |
| Phone push / SMS recap | external services | `Notifications.Notify` is local only | **no** |
| Host/client across machines | shared folder + mailbox | one app, one machine | **no** (drop) |
| Retention purge of files | directory walk | nothing to purge but history | **n/a** |
| Panel: queue, mute, voice, history | 1,422-line JSX | `ui.*` tree, ~4 screens | **partial** |
| Agent-callable `say` | shell out to Python | `AddMcpTool` (4452) | **yes** (better) |
| Mic capture | not implemented | `StartCaptureAsync` (638) | **n/a** (available if wanted later) |

### 2.3 Things Rune simply has no API for

State these plainly so nobody plans around them:

- **Durable queue shared across processes.** `Store` is per-app (214), and
  `App.PluginDataDir()` (386) is a path with no documented read/write service.
  `Workspace.*` is workspace-confined (417–445); writing queue files into a
  user's repo is not acceptable.
- **A blocking play with a queue position.** `SpeakAsync` resolves to a boolean
  at the end of an utterance (629); there is no progress signal, no duration and
  no on-start callback. "What is playing" can only be what *we* handed it.
- **Seek / rate for anything but OS speech.** `AudioPlayOptions` has `volume`
  only (3790–3796); `rate` exists only in `AudioSpeakOptions` (3781–3788).
- **Cross-process locking.** No `flock`-like primitive anywhere in api.md.
- **Serving HTTP.** `Http` is a client (197–203). `share.py` has no Rune shape.
- **Reading a file outside the workspace.** Confirmed as a known gap in
  `docs/rune-variants.md` ("anything outside the workspace has no reader").
- **TTS synthesis.** Already covered, but it is the one that changes the
  product: `SpeakAsync` is the only way to turn text into sound.

---

## 3. Design options

### 3.1 Option A — reimplement in-plugin (recommended)

One `rune/` folder, no Python, no spawned binaries. The queue is a `Store`
value; the drainer is a single async loop; speech is OS TTS.

**Shape**

- `store:queue` becomes `{ items, playing, played, failed }`, capped (played
  100, failed 20, text ≤ 240 chars per item).
- `Item` is `{ id, text, sessionId?, sessionTitle?, createdAt, front, source: "turn" | "alert" | "manual" | "replay" }`.
- Enqueue: `Store.Set` immediately (no synthesis step), then `Signal.Fire` to
  wake the drainer.
- Drainer: `task.spawn(async () => { while (alive) { const item = take(); if (!item) { await wake.Wait(); continue } await Audio.SpeakAsync(item.text, { voice, rate }) } })`.
  `SpeakAsync` cancels the previous utterance, so the loop is not an
  optimisation — it is a correctness requirement.
- Single drainer across windows: `store:drainerLease = { windowId, at }`,
  renewed every 2 s; a window takes the lease when `at` is older than 6 s.
  In-process `Store.Memory` marks "am I the drainer" across hot reloads.
- Pause becomes `StopSpeaking()` + re-enqueue at the head (it restarts the
  utterance; there is no resume).
- History keeps text, timestamps, outcome and measured duration
  (`System.Now()` around the await) — not files.

**What is preserved:** enqueue-then-play ordering, front-of-queue alerts, all
three mute scopes, per-session dedupe, subagent skip, session preamble, panel
queue/history, agent tool, survival across restart (history and pending items),
and it works on a stock Rune install.

**What is lost:** the Piper voice and its `length_scale`; mp3/m4a artefacts and
any link to them; true seek/rate/volume; progress bars; pause mid-reply;
share/pairing/phone delivery; cross-process queue sharing with the CLI; the
"exactly once" `playing/` move (a crash between speak-start and completion can
re-speak one item).

**Effort:** ~9–11 days for phases 0–6 (§5), ~1,500–1,900 lines of JS including
tests, plus a stub-host harness.

**Reload:** `Store` survives; `Store.Memory` survives; an utterance in flight is
killed by the host with the old half, so the item must be written back as
`playing` **before** awaiting `SpeakAsync` and marked `played` after. The new
half then sees a stale `playing` item and fails it (same policy as
`audioq.py` 722–729) rather than replaying it.

**Restart:** `Store` is re-read before setup (216), so the queue comes back. A
crash inside the 250 ms write window loses the newest item; a crash mid-utterance
fails that one item. No silent duplicates.

### 3.2 Option B — keep the daemon, drive it with `Process`

`rune/app.js` supervises one long-lived child; the window half renders and
sends control messages.

**Shape**

- App half (api.md:94–108, has `Process` and `Store`):
  `Process.Spawn({ program: "python3", args: [audioq.py, "drain"], keepStdin: true })`,
  or `Spawn` a small new `bridge` command that reads JSON lines on stdin and
  writes JSON progress on stdout.
- `ProcessHandle.Output` is line-buffered (api.md:3218) — a JSON line per
  dequeue/play/fail is a free event stream. `Write(text)` is the control channel
  for pause/seek/rate/clear.
- Panel state: the app half copies each status line into
  `Store.Value("audioq.state")`; the window half reads it (synchronously, in the
  render) and sends commands by bumping `Store.Value("audioq.cmd")`; a `Changed`
  subscription in the app half forwards to stdin.
- Lifecycle: spawn from the **app** half, not a window. A child is killed when
  the half that started it goes away (3207), and window halves go away with
  their window (`Disposing` reason `"window-close"`, api.md:91). `detached: true`
  (api.md:3181) survives reload but also orphans the pipe, so attached-to-app is
  the right lifetime.

**What is preserved:** Piper's voice and `length_scale`; the real queue and its
locks; exactly-once claim/finish; played/failed folders; pause/seek/rate;
`--dedupe`; `share.py` still reachable through the same child; behaviour
identical to the Electron host path.

**What is lost / added cost:** a `python3` + Piper binary dependency and its
permissions/prompts (**UNKNOWN** whether Rune prompts per program; api.md's
`Process` section documents none); `/tmp` paths and `afplay` assumptions; a
second process to keep alive; an IPC design that has never been tried on this
host; and the plugin is no longer self-contained, which is the point of the Rune
port effort.

**Effort:** ~5–7 days JS + ~1–2 days Python (a `serve-stdin` / JSON-lines
command for `audioq.py`, because today's control path is a *file* the daemon
polls, `_play` 990–1055). Total roughly comparable to A, with more unknowns and
a permanent external dependency.

**Reload:** the child belongs to the app half, so a window reload does not touch
it; an app-half reload does (3207). Queue state on disk is authoritative —
recovery already exists (`_recover_playing`, 722).
**Restart:** fully durable; the daemon is re-spawned and drains what is on disk.
The only loss is a control message in flight.

### 3.3 Option C — speak-only (the honest minimum)

No queue object. `Audio.SpeakAsync` behind a promise chain (so two calls cannot
cancel each other), a mute switch, a voice picker, a `/voice speak` command and
an `audio_say` MCP tool. ~1 day, ~250 lines, no panel beyond a settings row.

**Preserved:** "the agent can talk". **Lost:** ordering guarantees beyond
first-come-first-served, history, alerts, dedupe, restart survival.
**Use:** as phase 1 of A (it is literally phase 1), not as the final product.

### 3.4 Comparison

| | A: in-plugin | B: keep daemon | C: speak-only |
|---|---|---|---|
| Voice | OS TTS | Piper (unchanged) | OS TTS |
| Python dependency | none | `python3` + Piper | none |
| Exact queue semantics | in-app only | unchanged | none |
| Survives app restart | yes (`Store`) | yes (disk) | no |
| Pause / seek / rate | stop + restart only | full | no |
| Progress / position | no | yes | no |
| Share / phone | no | yes (via `share.py`) | no |
| Panel | ~4 screens, rewrite | ~3 screens, thinner | settings row |
| Effort | 9–11 d | 6–9 d + Python | ~1 d |
| Main risk | voice quality rejected | IPC + permissions unproven | not a product |

---

## 4. Panel scope

The Electron panel is 1,422 lines of JSX + inline CSS + a plugin-to-plugin
`Registry` tile (gui.tsx:29–32). Rune panels are `ui.*` builder calls with
semantic tokens (api.md:760–800, 832–894), so this is a rewrite at roughly a
third of the line count, not a port.

### 4.1 Keep vs drop

| Electron control (gui.tsx anchor) | Rune | Why |
|---|---|---|
| Mode line: host/client/remote, data source, auto-speak state (~600) | **drop**, replace with a mute pill | no multi-machine mode (§1.3) |
| "Run as host on this machine" checkbox (~634) | **drop** | same |
| "⚠ other host also host" + Fix (~700) | **drop** | same |
| Recap delivery push/SMS/host (~666) | **drop** | no delivery service |
| Queue counts + "Jump to speaker" + "Clear queue" (~720) | **keep** | `Tabs.Open`, queue in `Store` |
| Pause / Next / seek range / time / speed (~780–830) | **reduce** to Stop + Skip | no position, no seek, no rate for speech (api.md:629, 3790) |
| Cache size + purge retention (~690, ~1180) | **drop** | no file walk; history purge only |
| History: repeat / share / open / reveal / delete (~1030–1100) | **keep** repeat/copy, **drop** share/reveal/delete-file | no file or link layer |
| Stats line (turns/spoken/missed, ~840) | **keep as one line** | `Session` + our own counters in `Store` |
| Volume slider (~1130) | **drop** | no speech volume (api.md:3781–3796) |
| `/voice` palette + aliases (commands.ts 20–120) | **keep ~7 of 16** | see §4.3 |
| Launcher tile registry (gui.tsx 20–32) | **drop** | Electron plugin-to-plugin contract |

### 4.2 First-cut screens (one panel, four views)

1. **Now** — state pill (`on` / `muted: session|project|all`), current voice,
   one line "Speaking: `<first 80 chars>` · `<session title>` · `<n>`s", queue
   depth, failed count. Buttons: **Speak test**, **Stop**, **Skip**, **Mute**
   (scope menu). No progress bar — say why in the UI copy ("the OS does not
   report position").
2. **Queue** — ordered rows: index, first 80 chars, session, age, source
   (`turn` / `alert` / `manual`). Row action: remove. Footer: **Clear queued**,
   **Clear failed**. Empty state: "Nothing waiting".
3. **History** — newest 100: text, outcome, measured duration, time; **Repeat**
   (re-enqueue the text), **Copy text**. `Console.Lines()` behind a "Log"
   disclosure is a free second tab and costs ~30 lines.
4. **Settings** (`AddSettingsPage`, api.md:4070) — enable auto-speak, voice
   (`VoicesAsync` → `ui.select`, api.md:2469), rate (`ui.select` of 0.75–2),
   max chars (`ui.field`, 2408), duplicate cooldown, speak alerts, speak
   subagents, mute scope, and the JSONC config's path + parsed summary
   (`Workspace.ReadFileAsync`, api.md:423).

Explicitly out: any seek bar, progress ring, volume slider, "share" button,
cache meter, mode switch or per-machine warning. Each needs an API Rune does not
have, and a disabled control is worse than no control.

### 4.3 Commands and tools

Keep (from `commands.ts` 26–120): `open`, `status`, `repeat`, `mute-session`,
`mute-project`, `mute-global`, `purge` (= clear history). Add `stop`, `skip`,
`speak`. Drop `jump` (the panel has it), `sidebar` (TUI-only), `phone`, `push`
and `here` (no delivery).

`CommandSlash` (api.md:3907) gives `/voice <verb>` with `arguments: true`;
`CommandSpec.run(input)` receives the text (3917–3944).

Three MCP tools (`AddMcpTool`, 4452): `say {text, front?}`, `status {}`,
`mute {scope, value}`. `call` must return immediately — the host fails a call
after 30 s (4460), and a long reply is longer than that. This replaces an agent
shelling out to `audioq.py say`, and it is strictly better: no shell, no path,
no permission.

---

## 5. Phased plan

Each phase ends in something a person can use. Sizes are one experienced dev
who has read `docs/rune-psychoscript.md`.

| # | Milestone | Ends when | Files | Size | Verify |
|---|---|---|---|---|---|
| 0 | Scaffold | Rune lists the plugin and shows an empty panel | `rune/plugin.toml`, `init.js`, `lib/store.js`, `lib/audio.js`, `tools/stub-host.js` | 0.5–1 d | `--plugin-index` shows `(contract 1.15, Dev, On)`; panel opens |
| 1 | Speak one thing | A command and an MCP tool speak a sentence, and a second call queues behind the first | `init.js`, `lib/speech.js` | 1 d | palette "Voice: speak test"; `audio_say` from a session; two rapid calls do not cut each other |
| 2 | Queue + drainer | Enqueue survives a reload, plays FIFO, front items jump the line, history shows outcomes | `lib/queue.js`, `lib/lease.js`, `test/queue.test.js` | 1.5–2 d | stub host with a fake `SpeakAsync`: ordering, dedupe, lease takeover |
| 3 | Policy | A finished turn is spoken once, muted scopes respected, alerts jump the queue | `lib/policy.js`, `lib/sanitise.js`, `lib/mutes.js` | 2 d | dry-run setting logs the sentence instead of speaking; then live |
| 4 | Panel state | The four views render live from `Store` | `rune/panel.js` | 2–3 d | open/close panel, queue drains while it is open, no flicker on 2 s updates |
| 5 | Commands + settings | `/voice` verbs and a Settings page with voice/rate/mute | `rune/commands.js`, `rune/settings.js`, `locales/en.json` | 1–1.5 d | palette, slash, Settings search |
| 6 | Verify and document | Install/verify recipe, known gaps, `rune/README.md` | docs + README | 1 d | clean-machine install; `--plugin-index`; one real session end-to-end |

Phase 1 is Option C. If the maintainer stops after phase 1 the work is not
wasted — it is the foundation of the drainer.

### 5.1 What each phase must not do

- Phase 1 must not add a queue "for later"; it needs the promise-chain mutex
  only. A queue with no drainer is worse than none.
- Phase 2 must not read or write files. If `Store` cannot hold the queue, stop
  and re-decide (Decision 4) rather than inventing a workspace file.
- Phase 3 must default to **dry-run** (log the exact sentence) so a policy bug
  is visible in `Console.Lines()` before it is audible.
- Phase 4 must not draw a seek bar or volume slider, even disabled.

### 5.2 Verification without clicking blindly

1. **Typecheck** the folder with `node node_modules/typescript/lib/tsc.js`
   (`allowJs`, `checkJs`, `strict`, `skipLibCheck`, `lib: ["ES2022"]`,
   `types: []`, `paths` → `docs/psychoscript/types/plugin.d.ts`, `ui.d.ts`).
   The `.bin/tsc` shim is broken on this machine (`docs/rune-psychoscript.md`,
   "Verify").
2. **Index** without opening the UI:
   `"/Applications/OpenCode (Rune).app/Contents/MacOS/opencode-desktop" --plugin-index`
   → `Waiting for your OK` / `On` is healthy, `Failed` is not.
3. **Stub host** (`tools/stub-host.js`, built in phase 0): a Node script that
   `require`s `rune/init.js` with a fake `ctx` — `Store` backed by a `Map`,
   `Audio.SpeakAsync` a recording stub with controllable latency,
   `Sessions`/`Timeline` fixtures, `task.wait` a real timer, `ui.*` returning
   plain objects. It asserts FIFO order, front insertion, dedupe window, lease
   takeover after a fake crash, and `Disposing` flushing `playing` → failed.
   This is the only way to test the drainer without a sound card.
4. **Plugin console**: `Console.Lines()` rendered in the panel's Log view, or
   `Console.Eval(id, "Queue.depth()")` on a local build (api.md:243).
5. **Re-approve** after every edit: Rune re-prompts when an installed plugin's
   hash changes (`docs/rune-psychoscript.md`, "Verify").

---

## 6. Decisions needed from the maintainer

These change the design, not the schedule:

1. **Is a non-Piper voice acceptable?** If OS `say`/`spd-say` is not the
   product, Option A is the wrong answer and the port is Option B (Python
   dependency) or nothing. This is the only decision that can invalidate the
   plan.
2. **Must a queued reply survive an app restart?** If no, the queue can be
   `Store.Memory` and phase 2 gets ~30% smaller with no recovery edge cases.
3. **Is queue order global or per-session?** Today it is one global FIFO with a
   `!` front lane per item (`audioq.py` 502–506). Per-session lanes would make
   "two agents talking at once" fairer but change the model and the panel.
4. **Is `Store` an acceptable home for the queue?** It is the only durable
   store Rune offers (api.md:214–222), it is capped at an undocumented size
   (UNKNOWN, §7.3), and it is not shared with the CLI. If the answer is no, the
   only alternative is Option B.
5. **Do `permission.asked` alerts stay?** They are the reason "front of queue"
   exists. In Rune they are inferred from `Session.status`
   (`"waiting-permission"`, api.md:2961), which fires on *state*, not on a
   request id — so repeated requests in one turn may collapse. Acceptable?
6. **Share links / phone delivery: in or out?** `share.py` has no Rune shape
   (client-only `Http`, no server). Out is the recommendation; in means Option
   B plus the existing tunnel code, judged separately.
7. **Does speech need to work with no window open?** `Audio` is window-half only
   (api.md:623) and a window half is disposed on `"window-close"` (91). If
   "notify me when I'm away" is required, that is an Option B argument.

---

## 7. Risks and unknowns

Labelled so the maintainer can see what is verified and what is not.

1. **`SpeakAsync` cancellation scope — UNKNOWN.** api.md:629 says it "cancels
   any prior utterance"; only `StopSpeaking` is explicitly "started by this
   plugin" (630). If cancellation is app-wide, another plugin speaking (progress
   announcements, say) will cut our reply and vice versa. Test with two plugins
   before phase 3.
2. **No progress, duration or start signal — confirmed.** `SpeakAsync` returns
   `Promise<boolean>` (629). Any UI that implies position is a lie. Measured
   duration (wrapping the await in `System.Now()`) is the only timing available.
3. **`Store` size/shape limits — UNKNOWN.** Values must be plain data
   (3221–3230); no documented byte cap. A 100-item history of 240-char texts is
   ~30 KB — fine in practice, unverified by documentation.
4. **Server event type names — UNKNOWN.** `Server.OnEvent` takes a prefix
   (api.md:174) but api.md never lists the event types. `session.idle` /
   `message.*` are the server's names, not this contract's. Prefer
   `Sessions.Changed` + `Session.status` (150, 2961) and treat SSE as an
   optimisation until a real event is observed.
5. **`Timeline.Turns` for a non-routed session — UNKNOWN.** The signature takes
   a `sessionId` (715) but the service is described as "the active or specified
   session". If background sessions return nothing, the fallback is the server's
   HTTP API via `Server.RequestAsync` (api.md:171), whose route is not documented
   in api.md — do not guess it in code without checking the server.
6. **`Store` as cross-half IPC (Option B) — UNKNOWN.** `Changed` is documented
   to fire "also when another window sets it" (3230) but not for app↔window.
   Option B's whole control path depends on it; verify before committing.
7. **Process permission prompts — UNKNOWN.** api.md:205–212 documents no
   permission model. The brief expects prompts per spawn; if the host prompts
   per *launch*, Option B's UX is a dialog per reply unless one child is kept
   alive.
8. **Window half lifetime.** A window half disposes with its window (91).
   Auto-speak therefore stops when the last window closes even though the server
   keeps working. Whether the app keeps a hidden window half alive is not
   documented — this is the "speak while I'm away" risk behind Decision 7.
9. **Two windows, two drainers.** Every window runs its own half (and its own
   `init.js`); only `Store` is shared (216). Without a lease, both drain. The
   lease is cheap but it is a real design element, not an implementation detail.
10. **Hot-reload mid-utterance.** The host kills in-flight work with the old
    half; a `playing` item must be persisted before the await or it is lost
    silently. The `audioq.py` policy (fail stale `playing`, 722–729) is the right
    one to copy.
11. **Cursor drift.** If both the Electron plugin and the Rune plugin run on one
    machine they have separate queues and can speak over each other. Nothing
    arbitrates that; the OS mixer does. Document it, or gate auto-speak on a
    per-machine setting.
12. **JSONC parsing.** `.dev/audiomode.jsonc` must be read through
    `Workspace.ReadFileAsync` (421) and comment-stripped in JS; `audioq.py`
    111–147 is the reference, including the trailing-comma pass.
13. **No way to verify audio output headlessly.** The stub host proves ordering,
    not sound. Every phase needs one human listen; budget for it.
14. **Docs are the only spec.** `docs/psychoscript/` was generated from the app,
    and `docs/rune-variants.md` already lists "media outside the workspace has
    no reader" as a gap. If a future Rune build adds a synthesis or file API,
    Decision 1 flips and Option A gets materially better — re-read api.md before
    starting, not this document.

---

## Appendix A — Proposed `rune/` file map

| Path | Lines (est.) | Contents |
|---|---:|---|
| `plugin.toml` | 8 | `id = "jakedowns-voice"`, `contract = "1.15"`, description |
| `init.js` | ~250 | `defineWindow`: panel, commands, settings, MCP tools, signal wiring, disposal |
| `lib/speech.js` | ~120 | `SpeakAsync` wrapper, voice list cache, stop, measured duration |
| `lib/queue.js` | ~300 | store shape, enqueue/dedupe/front, take/finish, caps, history |
| `lib/lease.js` | ~60 | drainer lease + renewal + takeover |
| `lib/policy.js` | ~350 | session idle edge, mutes, subagents, alerts, throttles, chunking |
| `lib/sanitise.js` | ~90 | verbatim logic from `index.ts` 315–384 (pure functions) |
| `lib/settings.js` | ~120 | options + JSONC config read/merge |
| `rune/panel.js` | ~600 | the four views |
| `rune/commands.js` | ~150 | 10 commands + `/voice` dispatcher |
| `rune/settings.js` | ~200 | settings page rows |
| `locales/en.json` | ~40 | `I18n` keys (api.md:640–656) |
| `tools/stub-host.js` | ~250 | fake ctx for tests |
| `test/*.test.js` | ~300 | queue, lease, policy, sanitise |

The total (~2,800 lines including tests and harness) exceeds the sum of the
phase estimates because phases 0–5 overlap files; the build order is still §5.