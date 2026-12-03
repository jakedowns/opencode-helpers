> Part of the [opencode-helpers](../../README.md) monorepo.

# @jakedowns/opencode-nudge

<p><a href="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/nudge-opencode/nudges.png"><img src="https://raw.githubusercontent.com/jakedowns/opencode-helpers/master/screenshots/nudge-opencode/nudges.png" width="420" alt="Nudges panel showing fires, gate decisions and recent events"></a><br><sub>Mock session data, rendered from the real desktop panel.</sub></p>

Shared host adapter for the nudge engine.

**Phase 2a (done):** `createNudgeAdapter(host, options)`

- shared `~/.config/opencode/nudge-state.json` with atomic lock
- one standing `nudge` key, legacy `progress-reminder` cleanup
- mute, gap, grace, per-session cap, duplicate/priority
- context delivery; synthetic only for `block`
- per-session touch/clear/status
- basic fire/suppress telemetry through `host.log`

**Phase 2b (done):**
- generic `nudge` agent tool (`status|mute|unmute|clear`) in `tool.ts`
- unified `nudge.json` loader with global/project merge and legacy fallback
- 14 adapter tests (gate + tool + config)

**Phase 2c (done):**
- `attachNudge(ctx, options)`: host wiring, one 5s timer, prompt reset,
  idle/tool callbacks, first-loader `nudge` tool registration
- 16 adapter tests (gate + tool + config + host)

**Phase 2d (done):**
- standalone OpenCode plugin (`src/plugin.ts`, id `opencode-nudge`) with a
  process-wide host registry shared with producer plugins
- RPC surface for telemetry, mute, test, purge, and log truncation
- desktop **Nudges** panel (`./gui-experimental`) with its own side tab
- producer plugins only submit candidates; panel ownership lives here

Build both halves with `npm run build` (`dist/index.js` + `dist/gui-experimental.cjs`).

**Still to do:** cross-process concurrency stress and producer integration.

Tests: 8 adapter cases (`npm test` once dependencies are installed).
