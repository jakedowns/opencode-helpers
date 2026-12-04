# @jakedowns/permissionless-blender-mcp

Drive a Blender pipeline from an agent that has **no shell tool**.

Blender work means a long tail of commands: `blender -b …`, `ffmpeg …`, `ffprobe …`,
`python3 …`. Each one is a new string for a permission prompt to examine, and each
prompt can only offer `*` (the grant never matches next time). A project can solve
that with a fixed-verb runner — the reference one is `bt` (`bt status`, `bt build`,
`bt render`, `bt preflight`, `bt clean`), where the command never varies and the
variable part lives in `.bt/job.json`.

That works until the session loses its `shell` tool entirely (Code Mode catalog
changes do this). Then the verbs are unreachable, even though they are perfectly
safe. This server exposes them as MCP tools, plus the media checks a render needs.

## Tools

| tool | does | launches |
| --- | --- | --- |
| `bt_status` | what the active job would do | `bt status` |
| `bt_job_read` | read `.bt/job.json` | — |
| `bt_job_write` | replace `.bt/job.json` (object or JSON text) | — |
| `bt_build` | headless `blender -b --python job.script` | `bt build` |
| `bt_preflight` | one cheap frame through the render guard | `bt preflight` |
| `bt_render` | `job.frames` through the render guard | `bt render` |
| `bt_clean` | delete `job.out` inside the project | `bt clean` |
| `bt_watch` | `RUNNING`/`FINISHED` + exit code + last 40 log lines | — |
| `bt_stop` | SIGTERM the run's process group | — |
| `bt_probe` | ffprobe one project file: duration, size, codec, fps, frames | ffprobe |
| `bt_frames` | audit `p_####.png`: count, first/last, gaps | — |
| `bt_encode` | fixed `libx264 -pix_fmt yuv420p` encode to mp4 | ffmpeg |

Long verbs (`build`, `render`, `preflight`, `clean`, `encode`) return a run id
immediately and log to `.bt/runs/<id>.log`; a 25-minute pacing pass must not sit on
one tool call. A small wrapper stamps the real exit code into
`.bt/runs/<id>.json`, so `bt_watch` can still give a verdict after a server restart.

## No extra authority

- Every verb is `spawn(<bt>, [verb])` — no shell, no arguments invented here, and
  `bt` remains the thing that validates the job and confines its paths.
- Every path argument (`bt_probe`, `bt_frames`, `bt_encode`) is resolved and refused
  unless it stays inside the project root.
- `fps`, `playback` and `crf` are numbers clamped to sane ranges; `out` must be `.mp4`.
- One long job at a time: a second start is refused while one is alive.

## Configure

```jsonc
"mcp": {
  "servers": {
    "blender": {
      "type": "local",
      "command": [
        "node",
        "/path/to/opencode-helpers/packages/permissionless-blender-mcp/index.js"
      ],
      "environment": {
        "BT_PROJECT": "/absolute/path/to/your/project"
      }
    }
  }
}
```

| variable | default |
| --- | --- |
| `BT_PROJECT` | current working directory |
| `BT_BIN` | `<BT_PROJECT>/bin/bt` |
| `FFMPEG` | `/opt/homebrew/bin/ffmpeg` |
| `FFPROBE` | `/opt/homebrew/bin/ffprobe` |

`--root <dir>` and `--bt <path>` work too, for a launcher that can pass argv.

## Test

```sh
node --test test/*.test.js
```

The suite builds a throwaway project with a stand-in `bin/bt`, so it never touches
Blender: it covers the tool list, job round-trip, status, detached build → `bt_watch`
verdict, the path-escape refusal, frame-gap auditing, encode validation, and the
shipped guard killing a job that overruns its cap.

## Iteration caps: the guard

Tools alone make Blender *reachable*; they do not make it *fast to iterate on*. That
is the guard, and it ships here because a render pipeline without caps quietly
turns every "is this better?" into a 40-minute answer.

```
guard/guard.py            wraps a render: per-frame cap, CPU share, startup allowance,
                          kills the process group on overrun (exit 3) or no first
                          frame (exit 4), writes render/guard_report.json
guard/guard.toml          the caps — phase0 5 s, draft 45 s, final 90 s per frame
guard/latchd.py           launchd daemon: kills any *unmarked* background Blender
guard/install_latchd.py   installs/removes/stats that daemon (label per project)
```

The three phases are the iteration ladder: `phase0` greybox in seconds to check
framing and motion, `draft` stills for lookdev, `final` for the pass. Raise a cap
in `guard.toml` when the work genuinely needs it; never bypass the wrapper.

**The trap this exists to prevent:** the latch kills background Blender without
`RENDER_GUARD_PHASE` in its environment, and a *build* is background Blender too.
A build that skips the guard therefore dies at ~50 s with no traceback, and bakes
silently never save. `examples/bt` exports the marker for builds and bounds them
with `build_timeout_s`; that is the shape to copy.

```sh
cp examples/bt bin/bt && chmod +x bin/bt
cp -r guard .                            # guard.py + guard.toml + latchd
python3 guard/install_latchd.py          # optional: kill unmarked background Blender
bt preflight                             # one frame; compare its time to the cap
```

## For agents

`skills/permissionless-blender/SKILL.md` is a ready skill: when to use `bt_*`
instead of a shell, the write-job → start → watch cadence, the "don't re-run to
check" rule, and what each failure means. Install it where your agent looks:

```sh
ln -s "$PWD/skills/permissionless-blender" ~/.config/opencode/skills/permissionless-blender
```

## Reference runner

`examples/bt` is a complete five-verb runner (status/build/render/preflight/clean):
argv lists only, every job path confined, builds latch-marked and timeout-bounded,
renders routed through `guard/guard.py`. Any runner with the same five verbs works
— that is the whole contract; `docs/adopting-bt.md` is the long version.