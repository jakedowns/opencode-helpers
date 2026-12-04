---
name: permissionless-blender
description: Drive a Blender project's fixed-verb runner (bt) from MCP tools when the session has no shell — job read/write, build/render/preflight/clean, watch/stop, ffprobe, frame audit and encode. Use for any render, re-render or "is this frame sequence complete" question in a project that has bin/bt, and when a shell tool is missing or denied.
---

# Permissionless Blender (`bt_*` MCP tools)

These tools wrap a project's `bt` runner so Blender work does not need a shell.
The runner still owns the command line; the tools only choose the verb, the job
file and the checks around it.

If the session has a working `shell` and the project documents the same verbs,
either path is fine. If `shell` is missing, denied, or keeps prompting, use these
without asking the person to re-enable anything.

## First look

1. `bt_status` — what the active job would do. It launches nothing. Read the
   script, scene, frames and `env`; that is the whole request.
2. `bt_job_read` — the raw job when status is not specific enough.
3. `bt_watch` — is something already running? Never start a second pass to
   "check"; the server refuses anyway, but a refused start wastes a step.

## Shape of the work

```
bt_job_write { job: { script, scene, frames: [start, end], out, phase, env } }
bt_build  (script builds a scene / bakes / renders a preview pass)
bt_render (frames from scene, through the project's render guard)
bt_watch  { run }        ← repeat this, not the verb
bt_frames { dir }        ← count, first/last, gaps, before you claim success
bt_encode { dir, out }   ← fixed libx264/yuv420p; then bt_probe { file }
```

- `build`, `render`, `preflight`, `clean` and `encode` return a **run id**
  immediately and log to `.bt/runs/<id>.log`. Nothing blocks.
- `bt_watch` reports `RUNNING`, or `FINISHED` with the real exit code, plus the
  last 40 lines. Trust it over your memory of the start.
- A 600-frame pass is minutes, not seconds. Write the job, start it, then do
  other useful work; check `bt_watch` when you come back, not in a polling loop.

## Rules that keep it honest

- **Paths are project-relative.** Absolute paths, `..` and sibling checkouts are
  refused by design. Resolve the path inside the project or copy the file in.
- **Do not edit `.bt/job.json` behind a running job.** The runner reads it at
  start; a change mid-run makes `bt_status` describe something that is not
  happening.
- **Version output directories.** `pacing_frames_v3`, not `pacing_frames`, when
  an earlier pass may still be under review.
- **Report the cap.** If the project has per-frame caps, quote frame time against
  the cap, not on its own.
- **Verify before claiming.** `bt_frames` for completeness, `bt_probe` for
  duration/codec/frames, and open the specific frames you are judging. A green
  exit code says Blender finished, not that the shot is right.

## When it goes wrong

| symptom | meaning |
| --- | --- |
| `a job is already running` | an earlier verb is alive; `bt_watch`, then `bt_stop` only if it is genuinely stuck |
| `escapes the project` | path is absolute or leaves the root; use a project-relative path |
| `no p_####.png frames` | wrong directory, or the pass wrote somewhere else — read `bt_status` |
| `FINISHED exit 1` / `124` | the script raised, or the runner's own timeout stopped it; read the log tail from `bt_watch` |
| `FINISHED` but frames missing | the pass wrote fewer frames than `frames`; check the script's step/stride |
| nothing in the log | the runner could not exec; check `BT_BIN` / `bin/bt` |

A build that dies at ~50 s with no traceback is usually an external latch killing
an unmarked background Blender. The fix belongs in the project's runner (export
`RENDER_GUARD_PHASE` for build), not in the tool call — see the package's
`docs/adopting-bt.md`.

## Config

`BT_PROJECT` (default cwd), `BT_BIN` (default `<BT_PROJECT>/bin/bt`), `FFMPEG`,
`FFPROBE`. All five verbs must exist in the runner; that is the only contract.