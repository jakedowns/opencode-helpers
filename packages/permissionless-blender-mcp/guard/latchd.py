#!/usr/bin/env python3
"""Render latch daemon: kills Blender background renders that did not go through
render/guard.py.

Enforcement lives outside Blender on purpose. Startup-script handlers are wiped when
Blender loads its startup file, and bpy.ops cannot be monkeypatched, so nothing inside
Python is authoritative. This daemon reads each process's environment via `ps -E` and
requires the RENDER_GUARD_PHASE marker that guard/guard.py exports.

    RENDER_GUARD_ALLOW=1  -> deliberate override, left alone
    no -b / --background  -> interactive GUI session, left alone
"""
from __future__ import annotations

import os
import pathlib
import signal
import subprocess
import sys
import time

BLENDER_MARK = "Blender.app/Contents/MacOS/Blender"
GRACE_S = 8.0            # let a guarded process prove itself before acting
KILL_AFTER_TERM_S = 3.0
POLL_S = 1.5
LOG = pathlib.Path(__file__).resolve().parent / "latchd.log"


def log(msg: str) -> None:
    line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}"
    print(line, flush=True)
    try:
        with LOG.open("a") as fh:
            fh.write(line + "\n")
    except OSError:
        pass


def parse_etime(s: str) -> float:
    """macOS etime: [[dd-]hh:]mm:ss"""
    days = 0
    if "-" in s:
        d, s = s.split("-", 1)
        days = int(d)
    parts = [int(p) for p in s.split(":")]
    while len(parts) < 3:
        parts.insert(0, 0)
    h, m, sec = parts
    return days * 86400 + h * 3600 + m * 60 + sec


def processes() -> list[tuple[int, float, str]]:
    """Identify by the real executable (comm). Command lines only *mention* Blender,
    so matching on them kills wrapper shells and guard.py itself."""
    out = subprocess.run(["ps", "-axo", "pid=,etime=,comm="],
                         capture_output=True, text=True).stdout
    rows = []
    for line in out.splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) != 3:
            continue
        pid, etime, cmd = parts
        try:
            rows.append((int(pid), parse_etime(etime), cmd))
        except ValueError:
            continue
    return rows


def env_of(pid: int) -> str:
    return subprocess.run(["ps", "-E", "-p", str(pid)],
                          capture_output=True, text=True).stdout


def args_of(pid: int) -> str:
    return subprocess.run(["ps", "-o", "args=", "-p", str(pid)],
                          capture_output=True, text=True).stdout.strip()


def is_blender(comm: str) -> bool:
    return os.path.basename(comm.strip()) == "Blender"


def is_background(args: str) -> bool:
    return " -b" in args or "--background" in args


def main() -> int:
    log(f"latchd up (grace {GRACE_S:.0f}s, poll {POLL_S}s) - "
        "unguarded background renders will be killed")
    seen: dict[int, str] = {}
    while True:
        try:
            for pid, age, comm in processes():
                if not is_blender(comm) or pid == os.getpid():
                    continue
                if pid in seen:
                    continue
                if age < GRACE_S:
                    continue
                args = args_of(pid)
                if not is_background(args):
                    seen[pid] = "gui"
                    continue
                env = env_of(pid)
                if "RENDER_GUARD_PHASE=" in env:
                    seen[pid] = "guarded"
                    log(f"allow pid={pid} (guarded) {args[:90]}")
                    continue
                if "RENDER_GUARD_ALLOW=1" in env:
                    seen[pid] = "override"
                    log(f"allow pid={pid} (RENDER_GUARD_ALLOW=1)")
                    continue
                log(f"KILL pid={pid} unguarded background render: {args[:110]}")
                try:
                    os.kill(pid, signal.SIGTERM)
                    time.sleep(KILL_AFTER_TERM_S)
                    os.kill(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                seen[pid] = "killed"
            live = {p for p, _, _ in processes()}
            seen = {p: v for p, v in seen.items() if p in live}
        except Exception as exc:          # never die on a transient ps failure
            log(f"warn: {exc}")
        time.sleep(POLL_S)


if __name__ == "__main__":
    sys.exit(main())
