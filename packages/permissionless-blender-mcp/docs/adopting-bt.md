# Adopting `bt` in your project

`permissionless-blender-mcp` is a thin MCP surface over a **fixed-verb runner**.
It works as soon as your project has one. This page is the contract, the why, and
the traps — enough to add the runner without copying another project's history.

## Why a runner at all

Shell commands are gated by pattern. Blender work is a long tail of them
(`blender -b …`, `ffmpeg …`, `ffprobe …`, `python3 …`), and each new string is a
new permission prompt that can only offer `*` — so the grant never matches next
time and the person is asked again. A runner turns all of it into five constant
words:

```sh
bt status      # what the active job would do; launches nothing
bt build       # run job.script headless
bt render      # job.frames from job.scene, through the render guard
bt preflight   # one cheap frame
bt clean       # delete job.out, inside the project only
```

The command never varies. Everything variable lives in `.bt/job.json`, which is a
file edit (path-scoped permission), not a new command. One rule —

```jsonc
{ "action": "shell", "resource": "bt build", "effect": "allow" }
```

— is now exactly the capability. No wildcard, nothing to widen later.

## The contract

The MCP server only needs the five verbs. It does not care how they are spelled
internally, as long as:

- **No arguments.** `bt <verb>`, five verbs, anything else exits non-zero.
- **The job is the only variable.** `.bt/job.json` carries script, scene, frames,
  output dir, phase and extra env.
- **Paths are confined.** Every path in the job resolves inside the project root
  (symlinks included) or the verb refuses.
- **argv, never a shell string.** `subprocess`/`spawn` with a list, so nothing in
  the job can add a flag or chain a command.
- **Exit codes are honest.** `0` only when the work actually finished; a timeout
  should be distinguishable (`124` is a good convention).

`examples/bt` in this package is a complete runner that satisfies all of it, and
`guard/` ships the cap enforcement it routes renders through. Copy both into your
project, then grow them.

## Job schema

```json
{
  "script": "render/pass.py",
  "scene": "render/shot.blend",
  "frames": [1, 120],
  "out": "render/frames",
  "phase": "draft",
  "build_timeout_s": 2700,
  "preflight_frame": 1,
  "preflight_phase": "phase0",
  "env": { "STEP": "2" }
}
```

| key | used by | meaning |
| --- | --- | --- |
| `script` | build, render, preflight | `.py` run with `--python` |
| `scene` | render, preflight | `.blend` to open |
| `frames` | render | `[start, end]` or `"start-end"` |
| `out` | render, preflight, clean | frame directory, inside the project |
| `phase` | render, build | guard cap name; also the latch marker for build |
| `build_timeout_s` | build | hard stop, default 2700 |
| `preflight_frame`, `preflight_phase` | preflight | the cheap single frame |
| `env` | all | variables exported to Blender, so `CAP=45 cmd` never becomes a shell prefix |

## The part people get wrong: background Blender

A render guard that enforces per-frame caps has to live **outside** Blender —
startup-file handlers are wiped when the startup file loads, and `bpy.ops` cannot
be monkeypatched. That means two mechanisms in the project, not one:

1. **Guard** (`render/guard.py`): exports a marker such as `RENDER_GUARD_PHASE`,
   throttles CPU, watches the frame directory, kills the process group on
   overrun or when no first frame appears.
2. **Latch** (`render/latchd.py` under launchd): kills any background Blender
   whose environment lacks that marker — including one started from a fresh
   shell, another agent, or a stray script.

The catch that costs a day if you meet it cold: **a build is background Blender
too.** It produces no frames for the guard to watch, so the obvious
implementation calls Blender directly — and the latch kills it at ~50 s. Bakes
and scene rebuilds then "mysteriously" never save. The runner must export the
marker for builds itself, and take responsibility for a timeout:

```python
build_job = dict(job)
build_job["env"] = dict(job.get("env") or {})
build_job["env"]["RENDER_GUARD_PHASE"] = str(job.get("phase") or "draft")
```

Keep `RENDER_GUARD_ALLOW=1` as the separate, auditable escape. A marker that
means "bounded and deliberate" is not the same permission as "ignore the limit".

## Wiring the MCP server

```jsonc
"mcp": {
  "servers": {
    "blender": {
      "type": "local",
      "command": ["node", "…/packages/permissionless-blender-mcp/index.js"],
      "environment": { "BT_PROJECT": "/absolute/path/to/your/project" }
    }
  }
}
```

`BT_BIN` overrides the runner path, `FFMPEG`/`FFPROBE` the media binaries. The
server refuses paths outside `BT_PROJECT`, starts one long job at a time, and
returns a run id for `bt_watch` rather than blocking a tool call for minutes.

## Splitting work into passes

The order that survives contact with a deadline:

1. **Phase 0 greybox/wireframe** — seconds per frame; iterate on framing and
   motion freely.
2. **Lookdev on 2–4 stills**, contact-sheeted. Never a full pass to find out.
3. **Preflight one frame** and time it against the cap.
4. **Full pass** to a versioned directory, then encode once with `bt_encode`.

Version the frame directory (`frames_v3`) whenever an earlier pass may still be
under review; overwriting a draft someone is comparing is a real loss.

## Checklist

- [ ] five verbs, no arguments, unknown input exits 2
- [ ] every job path resolved and confined; symlinks dereferenced
- [ ] argv lists only; no `shell=True`, no string interpolation into a command
- [ ] build exports the latch marker and has its own timeout
- [ ] render/preflight route through the guard; there is no unguarded path
- [ ] exit code distinguishes success, script error and timeout
- [ ] `.bt/job.json` documented, including `env` for values that would otherwise
      be shell prefixes
- [ ] `BT_PROJECT` points at the project in the MCP config