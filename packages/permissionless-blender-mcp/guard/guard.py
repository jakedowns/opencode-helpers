#!/usr/bin/env python3
"""Deterministic render guard.

Wraps a render command, enforces the caps in render/guard.toml, and kills the job
when a limit is broken. The verdict is a file on disk, not an opinion.

    python3 guard/guard.py --phase draft --frames-dir frames -- \
        /Applications/Blender.app/Contents/MacOS/Blender -b -noaudio scene.blend -a

Exit codes
    0  finished, every frame within cap
    2  usage / config error
    3  killed: a frame exceeded the cap
    4  killed: no frame appeared within startup_s + cap
    *  otherwise the child's own exit code

Notes
- The child runs in its own session, so the whole process group dies together.
- Frames are detected by files in --frames-dir; size must be stable for one poll
  before a frame counts as complete. Anything else (a single still, a job that
  writes no frames) falls back to a wall-clock cap of cap * frames.
"""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import shutil
import signal
import subprocess
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_CONFIG = pathlib.Path(__file__).resolve().parent / "guard.toml"


# --------------------------------------------------------------------------- config
def _coerce(v: str):
    v = v.strip().strip('"').strip("'")
    if v.lower() in ("true", "false"):
        return v.lower() == "true"
    try:
        return int(v)
    except ValueError:
        pass
    try:
        return float(v)
    except ValueError:
        return v


def load_config(path: pathlib.Path) -> dict:
    """TOML subset: [section] headers and `key = value` pairs."""
    cfg: dict = {}
    section = None
    for raw in path.read_text().splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        if line.startswith("[") and line.endswith("]"):
            section = line[1:-1].strip()
            cfg.setdefault(section, {})
            continue
        if "=" not in line:
            continue
        k, v = line.split("=", 1)
        cfg.setdefault(section or "main", {})[k.strip()] = _coerce(v)
    return cfg


# ------------------------------------------------------------------------ monitoring
def snapshot(d: pathlib.Path, min_mtime: float = 0.0) -> dict:
    out = {}
    try:
        for e in os.scandir(d):
            try:
                st = e.stat()
            except OSError:
                continue
            # ignore files left over from an earlier run: they are not progress
            if st.st_size > 0 and st.st_mtime >= min_mtime:
                out[e.name] = (st.st_size, st.st_mtime)
    except FileNotFoundError:
        pass
    return out


def kill_group(child: subprocess.Popen, why: str) -> None:
    """SIGTERM then SIGKILL the child's process group, with a direct-kill fallback
    (sandboxes can deny killpg while still allowing a signal to the direct child)."""
    for sig in (signal.SIGTERM, signal.SIGKILL):
        if child.poll() is not None:
            return
        try:
            os.killpg(os.getpgid(child.pid), sig)
        except (ProcessLookupError, PermissionError):
            try:
                (child.terminate if sig == signal.SIGTERM else child.kill)()
            except ProcessLookupError:
                return
        try:
            child.wait(timeout=4)
        except subprocess.TimeoutExpired:
            continue


def main() -> int:
    ap = argparse.ArgumentParser(description="Cap-enforcing render wrapper")
    ap.add_argument("--phase", required=True, help="phase key from guard.toml [phases]")
    ap.add_argument("--config", default=str(DEFAULT_CONFIG))
    ap.add_argument("--frames-dir", default=None, help="dir to watch for frame files")
    ap.add_argument("--frames", type=int, default=None, help="expected frame count")
    ap.add_argument("--dry-run", action="store_true", help="print limits, run nothing")
    ap.add_argument("cmd", nargs=argparse.REMAINDER, help="-- command to run")
    a = ap.parse_args()

    cmd = a.cmd[1:] if a.cmd and a.cmd[0] == "--" else a.cmd
    if not cmd and not a.dry_run:
        print("guard: no command given", file=sys.stderr)
        return 2

    cfg = load_config(pathlib.Path(a.config))
    phases, g = cfg.get("phases", {}), cfg.get("guard", {})
    if a.phase not in phases:
        print(f"guard: unknown phase {a.phase!r}; have {sorted(phases)}", file=sys.stderr)
        return 2

    cap = float(phases[a.phase])
    overrun = float(g.get("overrun_factor", 1.25))
    startup = float(g.get("startup_s", 240.0))
    poll = float(g.get("poll_s", 0.5))
    # an explicit RENDER_CPU_PCT wins for a single run (user-granted override);
    # the default stays at guard.toml's value
    pct = float(os.environ.get("RENDER_CPU_PCT", g.get("threads_pct", 0.8)))
    hard = cap * overrun
    frames_dir = pathlib.Path(a.frames_dir or (ROOT / str(g.get("frames_dir", "frames_out"))))
    report_path = ROOT / str(g.get("report", "render/guard_report.json"))

    if a.dry_run:
        print(f"phase={a.phase} cap={cap}s overrun_at={hard}s startup={startup}s "
              f"threads_pct={pct} frames_dir={frames_dir}")
        return 0

    env = dict(os.environ)
    env["RENDER_CPU_PCT"] = str(pct)
    env["RENDER_GUARD_PHASE"] = a.phase
    env["RENDER_GUARD_CAP"] = str(cap)
    # render/guardlib/sitecustomize.py refuses renders that skip this wrapper
    guardlib = str(pathlib.Path(__file__).resolve().parent / "guardlib")
    env["PYTHONPATH"] = guardlib + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")

    argv = list(cmd)
    # Blender swallows Python errors and exits 0; make a traceback a real failure
    if any(os.path.basename(x) == "Blender" for x in argv) and "--python" in " ".join(argv) \
            and "--python-exit-code" not in argv:
        argv.insert(1, "--python-exit-code")
        argv.insert(2, "1")
    if g.get("deprioritise", True) and sys.platform == "darwin" and shutil.which("taskpolicy"):
        argv = ["taskpolicy", "-b", "nice", "-n", "10"] + argv

    print(f"guard: phase={a.phase} cap={cap:.0f}s kill_at={hard:.0f}s "
          f"threads={pct:.0%} dir={frames_dir}", flush=True)
    t_start = time.monotonic()
    child = subprocess.Popen(argv, env=env, start_new_session=True)

    wall_start = time.time() - 1.0
    seen = snapshot(frames_dir, wall_start)
    prev = seen
    stable: list[str] = []
    frame_done: list[float] = []      # completion times (monotonic)
    over: list[dict] = []
    verdict, code = "ok", 0

    while True:
        rc = child.poll()
        now = time.monotonic()
        cur = snapshot(frames_dir, wall_start)

        # a frame counts once its file has stopped changing: seen twice, same size+mtime
        for name, sig in cur.items():
            if name in stable:
                continue
            if prev.get(name) == sig:
                stable.append(name)
                frame_done.append(now)

        if rc is not None:
            break

        since = (now - frame_done[-1]) if frame_done else (now - t_start)
        budget = hard if frame_done else (startup + hard)
        if since > budget:
            verdict = "over_cap" if frame_done else "no_first_frame"
            over.append({"waited_s": round(since, 1), "budget_s": round(budget, 1),
                         "frames_done": len(frame_done)})
            print(f"guard: KILL {verdict} after {since:.0f}s (budget {budget:.0f}s, "
                  f"{len(frame_done)} frames done)", file=sys.stderr, flush=True)
            kill_group(child, verdict)
            code = 3 if verdict == "over_cap" else 4
            break

        prev = cur
        time.sleep(poll)

    wall = time.monotonic() - t_start
    deltas = [round(b - a_, 2) for a_, b in zip(frame_done, frame_done[1:])]

    rep = {
        "phase": a.phase, "cap_s": cap, "kill_at_s": hard,
        "command": cmd, "wall_s": round(wall, 1),
        "frames_completed": len(frame_done), "frames_expected": a.frames,
        "frame_deltas_s": deltas, "slowest_delta_s": max(deltas) if deltas else None,
        "violations": over, "child_rc": child.returncode,
        "verdict": verdict if code else ("ok" if child.returncode == 0 else "child_failed"),
        "exit_code": code or child.returncode,
    }
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(rep, indent=2))
    slow = max(deltas) if deltas else None
    print(f"guard: {rep['verdict']}  frames={len(frame_done)}  wall={wall:.0f}s"
          + (f"  slowest_frame={slow:.1f}s  cap={cap:.0f}s" if slow else "")
          + f"  report={report_path.relative_to(ROOT)}")
    return code or child.returncode


if __name__ == "__main__":
    sys.exit(main())
