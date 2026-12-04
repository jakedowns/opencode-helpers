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
verdict, the path-escape refusal, frame-gap auditing and encode validation.

## Reference runner

`runcycle/bin/bt` is the implementation this was written against: five verbs, no
arguments, every path confined, and a `render/guard.py` + latch daemon behind the
render verbs. Any runner with the same five verbs works — that is the whole
contract.