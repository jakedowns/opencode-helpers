/**
 * assistant-voice — GUI part (OpenCode Desktop).
 *
 * Palette and slash commands (the "Voice" group), a side-panel tab, and a
 * launcher entry on the New tab page. All state comes from the server part
 * through RPC because a window has no filesystem.
 */
import { Command, MenuItem, Panel, Plugin, Registry, usePlugin } from "@opencode/plugin/gui"
import type { IconName, PanelTab } from "@opencode/plugin/gui"
import { For, Show, createSignal, onCleanup, onMount } from "solid-js"
import { Voice } from "../rpc.ts"
import { VOICE_ALIASES, VOICE_PALETTE, VOICE_SLASH, parseVoiceInput, voiceSlashName } from "../commands.ts"

/**
 * The Launcher panel's handoff: it reads these tiles and, while its owner row
 * says it owns the New tab view, this package withdraws its own row below. The
 * ids are fixed so neither package imports the other; without the Launcher the
 * row registers as usual.
 */
type LauncherTile = {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly icon: IconName
  readonly order: number
  readonly opened: boolean
  run(): void
}
const LauncherTiles = Registry.define<LauncherTile>("@jakedowns/opencode-launcher-panel.tiles")
const LauncherOwner = Registry.define<{ readonly ownsNewTab: boolean }>(
  "@jakedowns/opencode-launcher-panel.owner",
)

type Entry = { path: string; seconds?: number; at: number; session?: string; sessionID?: string; child?: boolean }
type ShareResult = {
  url: string
  expiresAt: number
  baseUrl: string
  localUrl: string
  path: string
  name: string
  tunnel: string
  loopback?: boolean
  serverExpiresAt?: number
}
type Mutes = { session: boolean; project: boolean; global: boolean }
type Purge = { at: number; removed: number; bytes: number }
type Cache = { at: number; files: number; bytes: number }
type Audio = { at: number; available: boolean; muted: boolean; volume: number }
type QueueStats = { queued: number; playing: number; failed: number; playingSession?: string; playingSessionID?: string }
type LastSpeaker = { at: number; session: string; sessionID?: string }
type VoiceStatsRow = { turns: number; spoken: number; skipped: Record<string, number> }
type VoiceStats = {
  at: number
  windowStart: number
  turns: number
  spoken: number
  skipped: Record<string, number>
  sessions: Record<string, VoiceStatsRow>
}
type State = {
  entries: Entry[]
  mutes: Mutes
  sidebar: boolean
  recapDelivery?: "push" | "sms" | "host"
  version?: string
  mode?: "host" | "client" | "remote"
  modeSource?: "option" | "override" | "auto"
  modeOverride?: { at: number; mode: "auto" | "host" | "client" }
  canHost?: boolean
  source?: "local" | "host"
  statsAgeMs?: number
  cache?: Cache
  audio?: Audio
  queue?: QueueStats
  generating?: number
  stats?: VoiceStats
  lastSpeaker?: LastSpeaker
  lastPurge?: Purge
  lastAttempt?: Purge
  lastAction?: { at: number; kind: string; status: "running" | "ok" | "empty" | "error"; detail?: string }
  clientPlayback?: { at: number; enabled: boolean }
  hostHeartbeat?: { machine: string; at: number }
  otherHost?: { machine: string; at: number }
  playback?: {
    at: number
    file?: string
    session?: string
    seconds: number
    position: number
    paused: boolean
    rate: number
    source: "local" | "host"
  }
  playbackRate?: number
  log?: Array<{ at: string; kind: string; status: string; detail?: string }>
}

type Session = { id: string; directory: string }

const tab: PanelTab = {
  id: "main",
  get title() {
    return "Audio"
  },
  closable: "compact",
  fallback: true,
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function entryLabel(entry: Entry): string {
  const name = entry.path.split("/").pop() ?? entry.path
  if (!entry.session) return name
  const title = entry.session.length > 10 ? `${entry.session.slice(0, 9)}…` : entry.session
  return `${entry.child ? "↳ " : ""}${title} ${name}`
}

function age(at: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000))
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`
  return `${Math.round(seconds / 3600)}h`
}

function AudioPanel(props: { session: Session }) {
  const ctx = usePlugin()
  const [state, setState] = createSignal<State | undefined>()
  // Redeem the position without a server round trip: state polls every 2 s,
  // but the seek bar should move every half second.
  const [clock, setClock] = createSignal(Date.now())
  const [seekValue, setSeekValue] = createSignal<number | null>(null)
  const [rateValue, setRateValue] = createSignal<number | null>(null)
  const [busyShare, setBusyShare] = createSignal<string | null>(null)
  const [loopbackLinks, setLoopbackLinks] = createSignal(
    (ctx.options as { debugLoopback?: boolean } | undefined)?.debugLoopback === true,
  )
  const [logOpen, setLogOpen] = createSignal(false)

  const fail = (action: string, error: unknown) => {
    ctx.toast.show({
      title: `Voice: ${action} failed`,
      description: String(error).slice(0, 300),
      variant: "error",
      duration: 8000,
    })
  }

  // An in-flight poll can resolve after a mutation and revert it. Accept a
  // response only if its clientPlayback/modeOverride timestamps are not older
  // than what we already show; a response without a flag counts as older.
  const applyState = (next: State) => {
    const incoming = next?.clientPlayback?.at ?? 0
    const current = state()?.clientPlayback?.at ?? 0
    if (incoming < current) return
    const incomingMode = next?.modeOverride?.at ?? 0
    const currentMode = state()?.modeOverride?.at ?? 0
    if (incomingMode < currentMode) return
    setState(next)
  }

  const refresh = () =>
    ctx.client
      .rpc(Voice)
      .state({ directory: props.session.directory, sessionID: props.session.id })
      .then((next: unknown) => applyState(next as State))
      .catch((error) => fail("refresh", error))

  onMount(() => {
    void refresh()
    const timer = setInterval(() => void refresh(), 2_000)
    const clockTimer = setInterval(() => setClock(Date.now()), 500)
    onCleanup(() => {
      clearInterval(timer)
      clearInterval(clockTimer)
    })
  })

  const replay = (file: string) =>
    ctx.client
      .rpc(Voice)
      .replay({ directory: props.session.directory, sessionID: props.session.id, path: file })
      .then((next: unknown) => applyState(next as State))
      .catch((error) => fail("replay", error))

  const copyText = async (text: string) => {
    try {
      await ctx.system.copy(text)
      return
    } catch {
      // The web host may not expose the Electron clipboard; fall back to the
      // browser API. It needs a secure context and, usually, a user gesture.
      if (globalThis.navigator?.clipboard?.writeText) {
        await globalThis.navigator.clipboard.writeText(text)
        return
      }
    }
    throw new Error("the clipboard is unavailable in this window")
  }

  const logShare = (message: string, detail?: unknown) => {
    // Deliberately never log the URL or token. The panel Log shows the
    // server-side `share` result; this console line identifies the client path.
    console.info(`[voice:share] ${message}`, detail ?? "")
  }

  const shareLink = async (file: string, action: "copy" | "open") => {
    if (busyShare()) return
    setBusyShare(file)
    const isDesktop = ctx.app?.platform === "desktop"
    const hasExternal = typeof ctx.system?.openExternal === "function"
    // A browser blocks window.open after an await. Open the tab while we still
    // have the click gesture, then point it at the URL when the RPC returns.
    const pendingTab =
      action === "open" && (!isDesktop || !hasExternal) && typeof globalThis.open === "function"
        ? globalThis.open("about:blank", "_blank")
        : null
    if (pendingTab) pendingTab.opener = null
    try {
      const result = (await ctx.client
        .rpc(Voice)
        .share({
          directory: props.session.directory,
          sessionID: props.session.id,
          path: file,
          loopback: loopbackLinks(),
        })) as unknown as ShareResult
      if (!result?.url) throw new Error("the server returned no share link")
      const expiry = result.expiresAt
        ? new Date(result.expiresAt * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : ""
      logShare(action, {
        platform: ctx.app?.platform,
        external: isDesktop && hasExternal,
        preopened: Boolean(pendingTab),
        // baseUrl is safe; result.url contains the token.
        baseUrl: result.baseUrl,
        tunnel: result.tunnel,
        loopback: result.loopback === true,
      })
      if (action === "copy") {
        await copyText(result.url)
        ctx.toast.show({
          title: "Link copied",
          description: result.loopback
            ? `Loopback debug link is on your clipboard. Expires ${expiry || "soon"}.`
            : expiry
              ? `Private reply link is on your clipboard. Expires ${expiry}.`
              : "Private reply link is on your clipboard.",
          variant: "success",
          duration: 5000,
        })
      } else if (isDesktop && hasExternal) {
        try {
          ctx.system.openExternal(result.url)
        } catch (error) {
          logShare("openExternal failed; trying a browser tab", String(error))
          const opened = globalThis.open?.(result.url, "_blank", "noopener,noreferrer")
          if (!opened) throw error
        }
        ctx.toast.show({
          title: "Opening private link",
          description: expiry ? `Expires ${expiry}.` : undefined,
          variant: "success",
          duration: 4000,
        })
      } else if (pendingTab) {
        pendingTab.location.href = result.url
        ctx.toast.show({
          title: "Opening private link",
          description: expiry ? `Expires ${expiry}.` : undefined,
          variant: "success",
          duration: 4000,
        })
      } else {
        const opened = globalThis.open?.(result.url, "_blank", "noopener,noreferrer")
        if (!opened) throw new Error("the browser blocked the new tab; use Copy link instead")
        ctx.toast.show({
          title: "Opening private link",
          description: expiry ? `Expires ${expiry}.` : undefined,
          variant: "success",
          duration: 4000,
        })
      }
    } catch (error) {
      if (pendingTab && !pendingTab.closed) pendingTab.close()
      console.error("[voice:share] failed", {
        action,
        platform: ctx.app?.platform,
        external: isDesktop && hasExternal,
        error: String(error),
      })
      fail(action === "copy" ? "copy link" : "open link", error)
    } finally {
      setBusyShare(null)
    }
  }

  const reveal = async (file: string) => {
    if (!ctx.desktop?.reveal) {
      fail("reveal", new Error("Reveal in Finder is only available in the desktop app"))
      return
    }
    try {
      const local = (await ctx.client.rpc(Voice).localPath({
        directory: props.session.directory,
        sessionID: props.session.id,
        path: file,
      })) as unknown as { path?: string }
      if (!local?.path) throw new Error("the server returned no local path")
      const shown = await ctx.desktop.reveal(local.path)
      if (!shown) throw new Error("the file manager did not reveal the file")
    } catch (error) {
      fail("reveal", error)
    }
  }

  const remove = (file: string) =>
    ctx.client
      .rpc(Voice)
      .remove({ directory: props.session.directory, sessionID: props.session.id, path: file })
      .then((next: unknown) => applyState(next as State))
      .catch((error) => fail("delete", error))

  const openEntrySession = (id?: string) => {
    if (!id || !/^ses/.test(id)) {
      ctx.toast.show({
        title: "Voice: no session to open",
        description: "Open a session first.",
        variant: "error",
        duration: 6000,
      })
      return
    }
    const ref = ctx.sessions.list().find((s) => s.id === id)
    const server = ref?.server.id || ctx.sessions.current()?.server.id || ctx.servers.list()[0]
    if (!server) {
      ctx.toast.show({
        title: "Voice: no session to open",
        description: "Open a session first.",
        variant: "error",
        duration: 6000,
      })
      return
    }
    ctx.tabs.open({ server, id }, { focus: true })
  }

  const purge = (days?: number) =>
    ctx.client
      .rpc(Voice)
      .purge({
        directory: props.session.directory,
        sessionID: props.session.id,
        ...(typeof days === "number" ? { days } : {}),
      })
      .then((next: unknown) => applyState(next as State))
      .catch((error) => fail("mute", error))

  const setVolume = (value: number) =>
    ctx.client
      .rpc(Voice)
      .setVolume({ directory: props.session.directory, sessionID: props.session.id, value })
      .then((next: unknown) => applyState(next as State))
      .catch((error) => fail("purge", error))

  const toggle = (scope: "session" | "project" | "global") => {
    const current = state()?.mutes
    const value = scope === "session" ? current?.session : scope === "project" ? current?.project : current?.global
    void ctx.client
      .rpc(Voice)
      .setMute({
        directory: props.session.directory,
        sessionID: props.session.id,
        scope,
        value: !value,
      })
      .then((next: unknown) => applyState(next as State))
      .catch(() => {})
  }

  const quickToggle = () => {
    if (activeMute()) {
      for (const scope of ["session", "project", "global"] as const) {
        if (state()?.mutes?.[scope]) toggle(scope)
      }
      return
    }
    toggle("global")
  }

  const setLocalPlayback = (enabled: boolean) =>
    ctx.client
      .rpc(Voice)
      .setClientPlayback({ directory: props.session.directory, sessionID: props.session.id, enabled })
      .then((next: unknown) => applyState(next as State))
      .catch((error) => fail("local playback", error))

  const setMode = (mode: "auto" | "host" | "client") =>
    ctx.client
      .rpc(Voice)
      .setMode({ directory: props.session.directory, sessionID: props.session.id, mode })
      .then((next: unknown) => applyState(next as State))
      .catch((error) => fail("switch mode", error))

  /**
   * Two hosts on one shared folder both drain the queue. This machine cannot
   * change the other one's mode directly, but the override file is per-host, so
   * it can set that machine's entry and the other side picks it up.
   */
  const fixOtherHost = async () => {
    const other = state()?.otherHost
    if (!other) return
    const ok = await ctx.dialogs.confirm({
      title: "Stop the second host?",
      description: `${other.machine} is also running as host on this folder, so both machines play the queue. Set it to client? It switches within a few seconds once that machine has this update.`,
      confirm: "Make it client",
    })
    if (!ok) return
    await ctx.client
      .rpc(Voice)
      .setMode({
        directory: props.session.directory,
        sessionID: props.session.id,
        mode: "client",
        machine: other.machine,
      })
      .then((next: unknown) => applyState(next as State))
      .catch((error) => fail("make the other host a client", error))
  }

  const setRecapDelivery = (value: "push" | "sms" | "host") =>
    ctx.client
      .rpc(Voice)
      .setRecapDelivery({ directory: props.session.directory, sessionID: props.session.id, value })
      .then((next: unknown) => applyState(next as State))
      .catch((error) => fail("recap delivery", error))

  const clearLog = () =>
    ctx.client
      .rpc(Voice)
      .clearLog({ directory: props.session.directory, sessionID: props.session.id })
      .then((next: unknown) => applyState(next as State))
      .catch((error) => fail("clear log", error))

  const clearQueue = () =>
    ctx.client
      .rpc(Voice)
      .clearQueue({ directory: props.session.directory, sessionID: props.session.id })
      .then((next: unknown) => applyState(next as State))
      .catch((error) => fail("clear queue", error))

  const playbackAction = (
    action: "pause" | "resume" | "seek" | "rate" | "next",
    position?: number,
    rate?: number,
  ) =>
    ctx.client
      .rpc(Voice)
      .playback({
        directory: props.session.directory,
        sessionID: props.session.id,
        action,
        ...(typeof position === "number" ? { position } : {}),
        ...(typeof rate === "number" ? { rate } : {}),
      })
      .then((next: unknown) => applyState(next as State))
      .catch((error) => fail("playback", error))

  const playback = () => state()?.playback
  const currentRate = () => rateValue() ?? playback()?.rate ?? state()?.playbackRate ?? 1
  const playbackPosition = () => {
    const p = playback()
    if (!p) return 0
    if (p.paused) return p.position
    return Math.min(p.seconds, p.position + Math.max(0, (clock() - p.at) / 1000))
  }
  const shownPosition = () => seekValue() ?? playbackPosition()
  const formatTime = (seconds: number) => {
    const whole = Math.max(0, Math.floor(seconds))
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`
  }

  const purgeText = () => {
    const last = state()?.lastPurge
    const attempt = state()?.lastAttempt
    if (attempt && attempt.removed === 0 && (!last || attempt.at >= last.at)) {
      return last && last.removed > 0
        ? `Last purge: nothing to remove · previous freed ${formatBytes(last.bytes)}`
        : "Last purge: nothing to remove"
    }
    if (last) {
      return `Last purge: removed ${last.removed} file${last.removed === 1 ? "" : "s"}, freed ${formatBytes(last.bytes)}`
    }
    return null
  }

  const muteLabel = (scope: "session" | "project" | "global", value?: boolean) =>
    `${value ? "✓" : "○"} ${scope} ${value ? "muted" : "on"}`

  const activeMute = () => {
    const m = state()?.mutes
    if (!m) return ""
    if (m.session) return "session"
    if (m.project) return "project"
    if (m.global) return "global"
    return ""
  }

  const missedCount = (row?: VoiceStatsRow) => {
    if (!row) return 0
    return ["noText", "tooLong", "error", "remote"].reduce(
      (sum, key) => sum + (row.skipped[key] ?? 0),
      0,
    )
  }
  const sessionStats = () => state()?.stats?.sessions?.[props.session.id]
  const statsTitle = () => {
    const global = state()?.stats
    const row = sessionStats()
    const fmt = (value: VoiceStatsRow | undefined) => {
      if (!value) return "no turns yet"
      const reasons = Object.entries(value.skipped)
        .map(([key, count]) => `${key} ${count}`)
        .join(", ")
      return `turns ${value.turns}, spoken ${value.spoken}, missed ${missedCount(value)}${
        reasons ? ` (${reasons})` : ""
      }`
    }
    return `This session: ${fmt(row)}\nLast 24h: ${fmt(global)}`
  }

  return (
    <div
      style={{
        height: "100%",
        "overflow-y": "auto",
        "overflow-x": "hidden",
        "box-sizing": "border-box",
      }}
    >
      <div
        style={{
          display: "flex",
          "flex-direction": "column",
          gap: "8px",
          padding: "12px",
          "font-size": "12px",
          "min-height": "100%",
          "box-sizing": "border-box",
        }}
      >
      <style>{`
        .voice-btn {
          padding: 4px 10px;
          border: 1px solid currentColor;
          border-radius: 4px;
          background: rgba(127, 127, 127, 0.12);
          color: inherit;
          font: inherit;
          font-size: 12px;
          line-height: 1.4;
          cursor: pointer;
        }
        .voice-btn:hover { background: rgba(127, 127, 127, 0.22); }
        .voice-btn:active { background: rgba(127, 127, 127, 0.32); }
        .voice-btn[data-danger="true"] { border-color: #c0504d; color: #c0504d; }
        .voice-btn[data-danger="true"]:hover { background: rgba(192, 80, 77, 0.18); }
        .voice-btn[aria-pressed="true"] { background: rgba(127, 127, 127, 0.3); font-weight: 600; }
        .voice-btn-icon { padding: 0 6px; }
        .voice-row-actions {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          max-width: 0;
          overflow: hidden;
          opacity: 0;
          pointer-events: none;
          transition: max-width 140ms ease, opacity 120ms ease;
        }
        .voice-row:hover .voice-row-actions,
        .voice-row:focus-within .voice-row-actions {
          max-width: 240px;
          opacity: 1;
          pointer-events: auto;
        }
      `}</style>
      <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center" }}>
        <div style={{ display: "flex", "align-items": "baseline", gap: "8px" }}>
          <strong>Audio</strong>
          <Show when={state()?.version}>
            <span style={{ opacity: 0.55, "font-size": "11px" }}>v{state()?.version}</span>
          </Show>
        </div>
        <button type="button" className="voice-btn" onClick={() => void refresh()}>
          Refresh
        </button>
      </div>
      <button
        type="button"
        className="voice-btn"
        aria-pressed={!!activeMute()}
        title={activeMute() ? "Turn auto-speak back on" : "Mute auto-speak everywhere"}
        onClick={() => void quickToggle()}
        style={{
          display: "flex",
          "justify-content": "space-between",
          "align-items": "center",
          gap: "8px",
        }}
      >
        <span>
          Mode: {state()?.mode ?? "?"}
          {state()?.modeSource ? ` (${state()?.modeSource})` : ""} · Data: {state()?.source ?? "?"}
          {typeof state()?.statsAgeMs === "number"
            ? ` (${Math.max(0, Math.round((state()?.statsAgeMs ?? 0) / 1000))}s old)`
            : ""}{" "}
          · Auto-speak:{" "}
          {activeMute() ? <strong>muted ({activeMute()})</strong> : <strong>on</strong>}
        </span>
        <span style={{ opacity: 0.6 }}>{activeMute() ? "turn on" : "mute all"}</span>
      </button>
      <div
        style={{
          display: "flex",
          "align-items": "center",
          gap: "8px",
          "flex-wrap": "wrap",
          "min-width": "0",
        }}
      >
        <label
          style={{ display: "flex", "align-items": "center", gap: "6px", "flex": "0 0 auto" }}
          title={
            state()?.canHost === false
              ? "No piper binary for this machine; run ./fetch-macos.sh or set piperBin"
              : "Synthesise and play on this machine instead of sending requests to another host"
          }
        >
          <input
            type="checkbox"
            checked={state()?.mode === "host"}
            disabled={state()?.canHost === false && state()?.mode !== "host"}
            onChange={(event) => void setMode(event.currentTarget.checked ? "host" : "client")}
          />
          Run as host on this machine
        </label>
        <label
          style={{ display: "flex", "align-items": "center", gap: "6px", "flex": "0 0 auto" }}
          title="Debug: copy/open links as http://127.0.0.1:<port> instead of the tunnel hostname. The tunnel stays up; only the link base changes."
        >
          <input
            type="checkbox"
            checked={loopbackLinks()}
            onChange={(event) => setLoopbackLinks(event.currentTarget.checked)}
          />
          Debug: loopback links
        </label>
        <label
          style={{ display: "flex", "align-items": "center", gap: "6px", "flex": "0 0 auto" }}
          title="Where a recap goes: phone notification (push), a text message, or nowhere (the Mac may speak it)"
        >
          <span>Recap delivery</span>
          <select
            value={state()?.recapDelivery ?? "push"}
            onChange={(event) =>
              void setRecapDelivery(event.currentTarget.value as "push" | "sms" | "host")
            }
            style={{ "font-size": "11px", padding: "1px 2px" }}
          >
            <option value="push">Push notification</option>
            <option value="sms">Text message</option>
            <option value="host">Host only (no network)</option>
          </select>
        </label>
        <Show when={state()?.modeSource === "override"}>
          <button
            type="button"
            className="voice-btn"
            style={{ "flex": "0 0 auto" }}
            title="Forget the per-machine override and follow the option / auto-detection"
            onClick={() => void setMode("auto")}
          >
            Auto
          </button>
        </Show>
        {/* Always mounted at a fixed height: the warning follows the other
            machine's heartbeat, and must not move the page when it comes or goes. */}
        <div
          style={{
            "margin-left": "auto",
            display: "flex",
            "align-items": "center",
            "justify-content": "flex-end",
            gap: "6px",
            height: "18px",
            "flex": "0 1 auto",
            "min-width": "0",
          }}
        >
          <Show when={state()?.mode === "host" && state()?.otherHost}>
            <span
              title={`Another host is active: ${state()?.otherHost?.machine} (${Math.max(
                0,
                Math.round((Date.now() - (state()?.otherHost?.at ?? Date.now())) / 1000),
              )}s ago)`}
              style={{
                color: "#c08020",
                "font-size": "11px",
                "min-width": "0",
                overflow: "hidden",
                "text-overflow": "ellipsis",
                "white-space": "nowrap",
              }}
            >
              ⚠ {state()?.otherHost?.machine} also host
            </span>
            <button
              type="button"
              className="voice-btn"
              style={{ "flex": "0 0 auto", "font-size": "11px", padding: "0 4px" }}
              title={`Set ${state()?.otherHost?.machine} to client, so only this machine hosts this folder`}
              onClick={() => void fixOtherHost()}
            >
              Fix
            </button>
          </Show>
        </div>
      </div>
      <Show when={state()?.cache}>
        <div style={{ opacity: 0.7 }}>
          Cache (all): {formatBytes(state()?.cache?.bytes ?? 0)} · {state()?.cache?.files ?? 0} file
          {(state()?.cache?.files ?? 0) === 1 ? "" : "s"}
        </div>
      </Show>
      <Show when={state()?.queue}>
        <div style={{ display: "flex", "align-items": "center", gap: "8px", opacity: 0.8 }}>
          <span style={{ flex: "1 1 auto", "min-width": "0" }}>
            Queue: {state()?.queue?.queued ?? 0} queued · {state()?.queue?.playing ?? 0} playing
            {(state()?.generating ?? 0) > 0 ? ` · ${state()?.generating} generating` : ""}
            {state()?.queue?.playingSession
              ? ` — ${state()?.queue?.playingSession}`
              : state()?.lastSpeaker
                ? ` · latest: ${state()?.lastSpeaker?.session}`
                : ""}
          </span>
          <button
            type="button"
            className="voice-btn"
            title="Open the session that is speaking, or spoke last"
            disabled={!(state()?.queue?.playingSession || state()?.lastSpeaker?.session)}
            onClick={() => {
              const id = state()?.queue?.playingSessionID || state()?.lastSpeaker?.sessionID
              if (!id || !/^ses/.test(id)) {
                ctx.toast.show({
                  title: "Voice: no session to open",
                  description: "Open a session first.",
                  variant: "error",
                  duration: 6000,
                })
                return
              }
              const ref = ctx.sessions.list().find((s) => s.id === id)
              const server = ref?.server.id || ctx.sessions.current()?.server.id || ctx.servers.list()[0]
              if (server) ctx.tabs.open({ server, id }, { focus: true })
            }}
            style={{ "flex": "0 0 auto" }}
          >
            {state()?.queue?.playingSession ? "Jump to speaker" : "Jump to latest"}
          </button>
          <button
            type="button"
            className="voice-btn"
            title="Remove items waiting to play; the current item is left alone"
            disabled={(state()?.queue?.queued ?? 0) === 0}
            onClick={() => void clearQueue()}
            style={{ "flex": "0 0 auto" }}
          >
            Clear queue
          </button>
        </div>
      </Show>
      <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
          <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
            <button
              type="button"
              className="voice-btn"
              aria-pressed={playback()?.paused === true}
              disabled={!playback()}
              title={playback()?.paused ? "Resume playback" : "Pause playback"}
              onClick={() => void playbackAction(playback()?.paused ? "resume" : "pause")}
            >
              {playback()?.paused ? "Play" : "Pause"}
            </button>
            <button
              type="button"
              className="voice-btn"
              disabled={!playback() && (state()?.queue?.queued ?? 0) === 0}
              title="Skip to the end of this reply and play the next one"
              onClick={() => void playbackAction("next")}
            >
              Next
            </button>
            <input
              type="range"
              min="0"
              max={Math.max(1, playback()?.seconds ?? 0)}
              step="0.1"
              disabled={!playback()}
              value={shownPosition()}
              onInput={(event) => setSeekValue(Number(event.currentTarget.value))}
              onChange={(event) => {
                const value = Number(event.currentTarget.value)
                setSeekValue(null)
                void playbackAction("seek", value)
              }}
              style={{ flex: "1 1 auto", "min-width": "0" }}
            />
            <span
              style={{
                opacity: 0.7,
                "font-variant-numeric": "tabular-nums",
                "min-width": "9ch",
                "text-align": "right",
              }}
            >
              {playback()
                ? `${formatTime(shownPosition())} / ${formatTime(playback()?.seconds ?? 0)}`
                : "--:-- / --:--"}
            </span>
          </div>
          <div
            style={{
              display: "flex",
              "align-items": "center",
              "justify-content": "space-between",
              gap: "8px",
            }}
          >
            <span
              style={{
                opacity: 0.6,
                overflow: "hidden",
                "text-overflow": "ellipsis",
                "white-space": "nowrap",
                "min-width": "0",
              }}
            >
              {playback()
                ? playback()?.source === "host"
                  ? "playing on the host"
                  : "playing on this machine"
                : "nothing playing"}
              {playback()?.session
                ? ` · ${playback()?.session}`
                : playback()?.file
                  ? ` · ${playback()?.file?.split("/").pop()}`
                  : ""}
            </span>
            <label
              style={{
                display: "flex",
                "align-items": "center",
                gap: "4px",
                opacity: 0.75,
                "flex": "0 0 auto",
              }}
              title="Playback speed (the voice is generated at 1.5× already)"
            >
              <span>Speed</span>
              <select
                value={String(currentRate())}
                onChange={(event) => {
                  const value = Number(event.currentTarget.value)
                  setRateValue(null)
                  void playbackAction("rate", undefined, value)
                }}
                style={{ "font-size": "11px", padding: "1px 2px" }}
              >
                <For each={[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]}>
                  {(value) => <option value={String(value)}>{value}×</option>}
                </For>
              </select>
            </label>
          </div>
      </div>
      <Show when={state()?.stats}>
        <div style={{ opacity: 0.7 }} title={statsTitle()}>
          Voice: this {sessionStats()?.turns ?? 0} turns · {sessionStats()?.spoken ?? 0} spoken
          {" · "}{missedCount(sessionStats())} missed
          {" | 24h "}{state()?.stats?.turns ?? 0} turns · {state()?.stats?.spoken ?? 0} spoken
          {" · "}{missedCount(state()?.stats)} missed
        </div>
      </Show>
      <Show when={state()?.mode === "client"}>
        <label style={{ display: "flex", "align-items": "center", gap: "6px" }}>
          <input
            type="checkbox"
            checked={state()?.clientPlayback?.enabled === true}
            onChange={(event) => void setLocalPlayback(event.currentTarget.checked)}
          />
          Play on this Mac (local cache)
        </label>
      </Show>
      <Show when={state()?.audio?.available}>
        <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
          <span>Volume</span>
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            value={Math.round((state()?.audio?.volume ?? 0) * 100)}
            onChange={(event) => void setVolume(Number(event.currentTarget.value) / 100)}
            style={{ flex: "1 1 auto", "min-width": "0" }}
          />
          <span style={{ width: "4ch", "text-align": "right", opacity: 0.7 }}>
            {Math.round((state()?.audio?.volume ?? 0) * 100)}%
          </span>
          {state()?.audio?.muted ? <span style={{ opacity: 0.7 }}>muted</span> : null}
        </div>
      </Show>
      <Show when={state()?.audio && !state()?.audio?.available}>
        <div style={{ opacity: 0.7 }}>Volume: host</div>
      </Show>
      <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap" }}>
        <button
          type="button"
          className="voice-btn"
          aria-pressed={state()?.mutes.session === true}
          onClick={() => toggle("session")}
        >
          {muteLabel("session", state()?.mutes.session)}
        </button>
        <button
          type="button"
          className="voice-btn"
          aria-pressed={state()?.mutes.project === true}
          onClick={() => toggle("project")}
        >
          {muteLabel("project", state()?.mutes.project)}
        </button>
        <button
          type="button"
          className="voice-btn"
          aria-pressed={state()?.mutes.global === true}
          onClick={() => toggle("global")}
        >
          {muteLabel("global", state()?.mutes.global)}
        </button>
        <button type="button" className="voice-btn" title="Delete replies older than the retention policy" onClick={() => void purge()}>
          Purge older
        </button>
        <button
          type="button"
          className="voice-btn"
          data-danger="true"
          title="Delete every generated reply, ignoring retention"
          onClick={() => void purge(0)}
        >
          Purge all
        </button>
      </div>
      <div style={{ height: "1.4em", "line-height": "1.4em", overflow: "hidden" }}>
        <Show when={state()?.lastAction}>
          <div style={{ opacity: 0.8 }}>
            Last: {state()?.lastAction?.kind}{" "}
            {state()?.lastAction?.status === "ok"
              ? "✓"
              : state()?.lastAction?.status === "error"
                ? "✗"
                : state()?.lastAction?.status === "empty"
                  ? "—"
                  : "…"}{" "}
            {state()?.lastAction?.detail ?? ""}
            {" · "}
            {Math.max(0, Math.round((Date.now() - (state()?.lastAction?.at ?? Date.now())) / 1000))}s ago
          </div>
        </Show>
      </div>
      <Show when={purgeText()}>
        <div style={{ opacity: 0.7 }}>{purgeText()}</div>
      </Show>
      <Show when={state()?.entries.length} fallback={<div style={{ opacity: 0.6 }}>No audio yet.</div>}>
        <div
          style={{
            display: "flex",
            "flex-direction": "column",
            gap: "4px",
            "padding-right": "4px",
          }}
        >
          <For each={state()?.entries ?? []}>
            {(entry: Entry) => (
              <div
                class="voice-row"
                title={`${entry.path.split("/").pop() ?? entry.path}\nClick to replay`}
                onClick={() => void replay(entry.path)}
                style={{
                  display: "flex",
                  "align-items": "center",
                  gap: "8px",
                  cursor: "pointer",
                  padding: "2px 4px",
                  "border-radius": "4px",
                }}
              >
                <span
                  style={{
                    overflow: "hidden",
                    "text-overflow": "ellipsis",
                    "white-space": "nowrap",
                    flex: 1,
                  }}
                >
                  {entryLabel(entry)}
                </span>
                <span style={{ opacity: 0.6 }}>
                  {entry.seconds ? `${entry.seconds}s · ` : ""}
                  {age(entry.at)}
                </span>
                <span class="voice-row-actions">
                  <Show when={entry.session || entry.sessionID}>
                    <button
                      type="button"
                      className="voice-btn voice-btn-icon"
                      title="Jump to the session that spoke this"
                      aria-label={`Jump to the session that spoke ${entryLabel(entry)}`}
                      onClick={(event) => {
                        event.stopPropagation()
                        openEntrySession(entry.sessionID)
                      }}
                    >
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.5"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M9 2h4a1 1 0 0 1 1 1v4" />
                        <path d="M14 2 8 8" />
                        <path d="M12 9v4a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h4" />
                      </svg>
                    </button>
                  </Show>
                  <button
                    type="button"
                    className="voice-btn voice-btn-icon"
                    title="Copy a private, expiring link to this reply"
                    aria-label={`Copy link for ${entryLabel(entry)}`}
                    disabled={busyShare() === entry.path}
                    onClick={(event) => {
                      event.stopPropagation()
                      void shareLink(entry.path, "copy")
                    }}
                  >
                    {busyShare() === entry.path ? "…" : "⧉"}
                  </button>
                  <button
                    type="button"
                    className="voice-btn voice-btn-icon"
                    title="Open this reply's private link in the browser"
                    aria-label={`Open link for ${entryLabel(entry)}`}
                    disabled={busyShare() === entry.path}
                    onClick={(event) => {
                      event.stopPropagation()
                      void shareLink(entry.path, "open")
                    }}
                  >
                    ↗
                  </button>
                  <button
                    type="button"
                    className="voice-btn voice-btn-icon"
                    title="Reveal this file in Finder"
                    aria-label={`Reveal ${entryLabel(entry)} in Finder`}
                    onClick={(event) => {
                      event.stopPropagation()
                      void reveal(entry.path)
                    }}
                  >
                    ⌖
                  </button>
                  <button
                    type="button"
                    className="voice-btn voice-btn-icon"
                    title="Delete this file from disk"
                    aria-label={`Delete ${entryLabel(entry)}`}
                    onClick={(event) => {
                      event.stopPropagation()
                      void remove(entry.path)
                    }}
                  >
                    ✕
                  </button>
                </span>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={state()?.log?.length}>
        <div style={{ "border-top": "1px solid rgba(127,127,127,0.3)", "padding-top": "6px" }}>
          <div
            style={{
              display: "flex",
              "justify-content": "space-between",
              "align-items": "center",
              gap: "8px",
            }}
          >
            <button
              type="button"
              className="voice-btn"
              aria-expanded={logOpen()}
              title={logOpen() ? "Collapse the log" : "Expand the log"}
              onClick={() => setLogOpen((open) => !open)}
              style={{ display: "flex", "align-items": "center", gap: "6px" }}
            >
              <span aria-hidden="true">{logOpen() ? "▾" : "▸"}</span>
              Log
              <span style={{ opacity: 0.55 }}>({state()?.log?.length ?? 0})</span>
            </button>
            <button
              type="button"
              className="voice-btn voice-btn-icon"
              title="Delete every line in .voice-log.jsonl"
              onClick={() => void clearLog()}
            >
              Clear
            </button>
          </div>
          <Show when={logOpen()}>
            <div
              style={{
                display: "flex",
                "flex-direction": "column",
                gap: "2px",
                "font-family": "ui-monospace, SFMono-Regular, Menlo, monospace",
                "font-size": "11px",
                "max-height": "140px",
                "overflow-y": "auto",
                "margin-top": "4px",
              }}
            >
              <For each={[...(state()?.log ?? [])].reverse()}>
                {(line) => (
                  <div style={{ opacity: line.status === "error" ? 1 : 0.75 }}>
                    {line.at.slice(11, 19)} {line.kind} {line.status}
                    {line.detail ? ` · ${line.detail}` : ""}
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>
      </Show>
      </div>
    </div>
  )
}

export default Plugin.define({
  icons: {
    speaker:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none"><path d="M3 6h2.5L9 3.5v9L5.5 10H3z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M11 5.5c.8.7 1.2 1.5 1.2 2.5s-.4 1.8-1.2 2.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  },
  i18n: {
    en: {
      title: "Audio",
      open: "Voice: open audio tool",
      status: "Voice: auto-speak status",
      mute: "Voice: mute auto-speak",
      unmute: "Voice: unmute auto-speak",
      menu: "Audio",
      menuDetail: "recent replies",
    },
  },
  setup(ctx) {
    const current = (): Session | undefined => ctx.sessions.current() as Session | undefined

    const openTool = () => {
      const session = current()
      if (session) ctx.layout.open(`${ctx.id}:main`, session)
    }

    const fail = (action: string, error: unknown) => {
      ctx.toast.show({
        title: `Voice: ${action} failed`,
        description: String(error).slice(0, 300),
        variant: "error",
        duration: 8000,
      })
    }

    const openSessionTab = (id: string) => {
      const ref = ctx.sessions.list().find((s) => s.id === id)
      const server = ref?.server.id || ctx.sessions.current()?.server.id || ctx.servers.list()[0]
      if (!server) {
        ctx.toast.show({ title: "Voice: no session to open", description: "Open a session first.", variant: "error", duration: 6000 })
        return
      }
      ctx.tabs.open({ server, id }, { focus: true })
    }

    const jumpToSpeaker = async (session?: Session) => {
      const here = session ?? current()
      const directory = here?.directory ?? ctx.sessions.list()[0]?.location?.directory
      if (!directory) {
        ctx.toast.show({ title: "Voice: nothing to jump to", description: "Open a session first.", duration: 6000 })
        return
      }
      try {
        const s = (await ctx.client.rpc(Voice).state({ directory, ...(here ? { sessionID: here.id } : {}) })) as State
        const speaking = s?.queue?.playingSession || s?.lastSpeaker?.session
        if (!speaking) {
          ctx.toast.show({ title: "Voice: nothing is speaking", description: "No reply has been spoken in this project yet.", duration: 5000 })
          return
        }
        const id = s?.queue?.playingSessionID || s?.lastSpeaker?.sessionID
        if (!id || !/^ses/.test(id)) {
          ctx.toast.show({ title: "Voice: no session to open", description: "Open a session first.", variant: "error", duration: 6000 })
          return
        }
        openSessionTab(id)
      } catch (error) {
        fail("jump to the speaking session", error)
      }
    }

    const runCommand = (input?: string) => {
      const { verb, parts } = parseVoiceInput(input)
      const scope = (parts[1] ?? "session").toLowerCase()
      if (!verb || verb === "open" || verb === "tool") return openTool()
      const session = current()
      if (!session) return
      if (verb === "jump" || verb === "speaker") return void jumpToSpeaker(session)
      if (verb === "status") return openTool()
      if (verb === "repeat" || verb === "last") {
        openTool()
        void ctx.client
          .rpc(Voice)
          .repeat({ directory: session.directory, sessionID: session.id })
          .catch((error) => fail("speak previous reply", error))
        return
      }
      if (verb === "summary" || verb === "summarize") {
        openTool()
        void ctx.client
          .rpc(Voice)
          .summary({ directory: session.directory, sessionID: session.id })
          .catch((error) => fail("summarise", error))
        return
      }
      if (verb === "sidebar") return // TUI-only surface
      if (verb === "purge") {
        const days = parts[1] !== undefined ? Number(parts[1]) : undefined
        void ctx.client
          .rpc(Voice)
          .purge({
            directory: session.directory,
            sessionID: session.id,
            ...(typeof days === "number" && Number.isFinite(days) ? { days } : {}),
          })
          .then(() => openTool())
          .catch((error) => fail("purge", error))
        return
      }
      // Pause is a hard stop: no future recaps, nothing queued, and the clip
      // playing now stops. Resume turns recaps back on. 'all' means this
      // machine, not every scope.
      if (verb === "pause" || verb === "resume") {
        const target = scope === "all" ? "global" : scope
        if (target !== "session" && target !== "project" && target !== "global") return
        const paused = verb === "pause"
        void ctx.client
          .rpc(Voice)
          .setMute({ directory: session.directory, sessionID: session.id, scope: target, value: paused })
          .then(() =>
            paused
              ? ctx.client.rpc(Voice).clearQueue({ directory: session.directory })
              : Promise.resolve(undefined),
          )
          .then(() =>
            ctx.client.rpc(Voice).playback({ directory: session.directory, action: paused ? "pause" : "resume" }),
          )
          .then(() =>
            ctx.toast.show({
              title: paused ? "Voice: paused" : "Voice: resumed",
              description: paused ? `${target} recaps off, queue cleared` : `${target} recaps on`,
              duration: 3000,
            }),
          )
          .catch((error) => fail(paused ? "pause" : "resume", error))
        return
      }
      if (verb === "phone" || verb === "push" || verb === "here") {
        const value = verb === "phone" ? "sms" : verb === "push" ? "push" : "host"
        void ctx.client
          .rpc(Voice)
          .setRecapDelivery({ directory: session.directory, value })
          .then(() =>
            ctx.toast.show({
              title: "Voice: recap destination",
              description: verb === "phone" ? "text message" : verb === "push" ? "push notification" : "this machine only",
              duration: 3000,
            }),
          )
          .catch((error) => fail("set recap destination", error))
        return
      }
      if (verb === "mute" || verb === "unmute" || verb === "toggle") {
        if (scope !== "session" && scope !== "project" && scope !== "global") return
        if (verb === "toggle") {
          void ctx.client
            .rpc(Voice)
            .state({ directory: session.directory, sessionID: session.id })
            .then((current: unknown) => {
              const mutes = (current as { mutes?: Record<string, boolean> })?.mutes ?? {}
              const value = !(scope === "global" ? mutes.global : scope === "project" ? mutes.project : mutes.session)
              return ctx.client
                .rpc(Voice)
                .setMute({ directory: session.directory, sessionID: session.id, scope, value })
            })
            .catch((error) => fail("toggle mute", error))
          return
        }
        void ctx.client.rpc(Voice).setMute({
          directory: session.directory,
          sessionID: session.id,
          scope,
          value: verb === "mute",
        })
      }
    }

    for (const spec of VOICE_PALETTE.filter((entry) => entry.clients.includes("gui"))) {
      ctx.add(
        Command,
        (): Command => ({
          id: spec.id,
          title: spec.title,
          group: "Voice",
          keywords: spec.keywords,
          slash:
            spec.id === "open"
              ? {
                  name: VOICE_SLASH.name,
                  aliases: [...VOICE_SLASH.aliases],
                  arguments: true as const,
                }
              : { name: voiceSlashName(spec) },
          ...(spec.id === "open" ? { featured: true } : {}),
          run: (value?: string) => runCommand(value?.trim() ? value : spec.input),
        }),
      )
    }

    for (const alias of VOICE_ALIASES) {
      ctx.add(
        Command,
        (): Command => ({
          id: alias.id,
          title: alias.title,
          group: "Voice",
          hidden: true,
          slash: { name: alias.slash },
          run: () => runCommand(alias.input),
        }),
      )
    }

    const panelOpened = () => {
      const session = ctx.sessions.current()
      return !!session && ctx.layout.state(`${ctx.id}:main`, session) !== "closed"
    }

    ctx.add(LauncherTiles, (): LauncherTile => ({
      id: "main",
      title: "Audio",
      description: "recent replies and mute",
      icon: ctx.icons.speaker,
      order: 120,
      opened: panelOpened(),
      run: openTool,
    }))

    ctx.add(
      MenuItem,
      (): MenuItem | undefined => {
        if (ctx.list(LauncherOwner).some((owner) => owner.ownsNewTab)) return undefined
        return {
          menu: "session.panel",
          id: "main",
          title: "Audio",
          description: "recent replies and mute",
          icon: ctx.icons.speaker,
          order: 120,
          run: openTool,
        }
      },
    )

    ctx.add(Panel, {
      id: "main",
      region: "side",
      width: "narrow",
      list: (input) => (input.open.includes("main") ? [tab] : []),
      render: (props) => <AudioPanel session={props.session as unknown as Session} />,
    })
  },
})
