#!/usr/bin/env python3
"""Install/uninstall the render latch daemon as a launchd agent.

    python3 render/install_latchd.py            # install + start
    python3 render/install_latchd.py --remove   # stop + remove
    python3 render/install_latchd.py --status
"""
import argparse
import pathlib
import subprocess
import sys

REPO = pathlib.Path(__file__).resolve().parent.parent
# one label per project, so two checkouts do not fight over the same agent
SLUG = "".join(c if c.isalnum() else "-" for c in REPO.name.lower()).strip("-") or "project"
LABEL = f"com.{SLUG}.renderlatch"
PLIST = pathlib.Path.home() / "Library" / "LaunchAgents" / f"{LABEL}.plist"
DAEMON = REPO / "guard" / "latchd.py"
# launchd agents cannot read the Desktop (TCC), so the running copy lives outside
# it — per project, or two checkouts would overwrite each other's daemon
INSTALL_DIR = (pathlib.Path.home() / "Library" / "Application Support" /
               f"renderlatch-{SLUG}")
INSTALLED = INSTALL_DIR / "latchd.py"
LOG = INSTALL_DIR / "latchd.log"
UID = subprocess.run(["id", "-u"], capture_output=True, text=True).stdout.strip()

TEMPLATE = f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>{LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{sys.executable}</string>
    <string>{INSTALLED}</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>WorkingDirectory</key><string>{REPO}</string>
  <key>StandardOutPath</key><string>{LOG}</string>
  <key>StandardErrorPath</key><string>{LOG}</string>
</dict>
</plist>
"""


def run(*args) -> subprocess.CompletedProcess:
    return subprocess.run(list(args), capture_output=True, text=True)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--remove", action="store_true")
    ap.add_argument("--status", action="store_true")
    a = ap.parse_args()

    if a.status:
        r = run("launchctl", "print", f"gui/{UID}/{LABEL}")
        print("loaded" if r.returncode == 0 else "not loaded",
              "|", PLIST, "exists" if PLIST.exists() else "missing")
        if r.returncode == 0:
            for line in r.stdout.splitlines():
                if "pid =" in line or "state =" in line:
                    print(" ", line.strip())
        return 0

    if a.remove:
        run("launchctl", "bootout", f"gui/{UID}/{LABEL}")
        if PLIST.exists():
            PLIST.unlink()
        print("removed", LABEL)
        return 0

    INSTALL_DIR.mkdir(parents=True, exist_ok=True)
    INSTALLED.write_text(DAEMON.read_text())
    PLIST.parent.mkdir(parents=True, exist_ok=True)
    PLIST.write_text(TEMPLATE)
    run("launchctl", "bootout", f"gui/{UID}/{LABEL}")
    r = run("launchctl", "bootstrap", f"gui/{UID}", str(PLIST))
    if r.returncode != 0:
        print("bootstrap failed:", r.stderr.strip(), file=sys.stderr)
        return 1
    print("installed", LABEL)
    print("  daemon:", INSTALLED)
    print("  log:", LOG)
    print("  unguarded background renders are killed within ~10 s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
