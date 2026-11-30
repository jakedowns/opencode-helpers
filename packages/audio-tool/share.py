#!/usr/bin/env python3
"""audioq share — private, expiring HTTP access to generated replies.

This is the implementation of phases 1–4 in ``docs/remote-audio-pairing.md``:

* a loopback-only file server that serves only ``reply-*`` audio files from
  ``output.directory`` (GET/HEAD, Range, no listing, 404 by default);
* a pairing flow that mints per-device keys (``pair``, ``devices``, ``revoke``);
* short-lived HMAC session tokens (``POST /session``), plus file-scoped share
  tokens for a single copied link;
* optional tunnel control (``opentunnel``, ``tailscale serve``, or ``none``)
  with an explicit TTL and cleanup.

Nothing is uploaded and the tunnel only carries bytes.  On opentunnel TLS
terminates in this process's machine, so the relay cannot read the audio or the
token.  Tailscale serve exposes the server only inside the tailnet.

The file server binds ``127.0.0.1`` by default.  It is never a general-purpose
static server: unknown paths, bad tokens, names outside ``output.directory``,
non-audio names and directories all answer 404.

Usage (normally through ``audioq.py``)::

    audioq.py serve [--tunnel opentunnel|tailscale|none] [--ttl-minutes 30]
    audioq.py share FILE [--ttl 900] [--json]
    audioq.py pair [--ttl 300] [--qr ansi|none]
    audioq.py devices [--json]
    audioq.py revoke DEVICE_ID

State lives in ``.dev/audio-pairing.json`` and ``.dev/audio-pairing.secret``
(0600, git-ignored with the rest of ``.dev/``).  Pairing codes are in memory
only and expire after 5 minutes.  A copied ``share`` link carries a file-scoped
token that expires; a device's session token lasts 15 minutes.
"""

from __future__ import annotations

import argparse
import base64
import contextlib
import fcntl
import hashlib
import hmac
import html
import json
import os
import re
import secrets
import shlex
import shutil
import signal
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlsplit

DEFAULT_OUTPUT_DIR = "/media/share/tmp/audio/opencode-audio-tool"
DEFAULT_STATE_DIRNAME = ".dev"
DEFAULT_TUNNEL = "opentunnel"
DEFAULT_FALLBACK = "tailscale-serve"
DEFAULT_TTL_MINUTES = 30
SESSION_TTL = 15 * 60
SHARE_TTL = 15 * 60
PAIR_TTL = 5 * 60
MAX_PAIR_FAILURES = 5
STATE_NAME = "audio-share.json"
DEVICES_NAME = "audio-pairing.json"
SECRET_NAME = "audio-pairing.secret"
LOG_NAME = "audio-share.log"
LOCK_NAME = "audio-share.lock"
# Bump when the HTTP routes/state contract change. ensure_server replaces a
# live server from an older version instead of reusing a process that predates
# the new routes.
SHARE_VERSION = 2

NAME_RE = re.compile(r"^reply-[A-Za-z0-9._-]+\.(?:wav|mp3|m4a)$", re.IGNORECASE)
ROUTE_RE = re.compile(r"Added route\s+(\S+)")
URL_RE = re.compile(r"https?://[^\s|]+")

CONTENT_TYPES = {
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
}


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------

def _now() -> float:
    return time.time()


def _b64u(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _unb64u(text: str) -> bytes:
    padded = text + "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(padded.encode("ascii"))


def _read_json(path: str):
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


def _write_json_atomic(path: str, value) -> None:
    parent = os.path.dirname(path) or "."
    os.makedirs(parent, exist_ok=True)
    tmp = os.path.join(parent, f".{os.path.basename(path)}.{os.getpid()}.{secrets.token_hex(4)}.part")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(value, fh, ensure_ascii=False, separators=(",", ":"))
            fh.write("\n")
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
        os.chmod(path, 0o600)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _write_bytes_atomic(path: str, raw: bytes) -> None:
    parent = os.path.dirname(path) or "."
    os.makedirs(parent, exist_ok=True)
    tmp = os.path.join(parent, f".{os.path.basename(path)}.{os.getpid()}.{secrets.token_hex(4)}.part")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(raw)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
        os.chmod(path, 0o600)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _pid_alive(pid) -> bool:
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


@contextlib.contextmanager
def _flock(path: str):
    """Serialise read-modify-write of pairing state across processes."""
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        try:
            fcntl.flock(fd, fcntl.LOCK_UN)
        except OSError:
            pass
        os.close(fd)


def _load_config(path=None):
    """Reuse audioq.py's JSONC config loader without a hard import cycle."""
    try:
        from audioq import load_reply_config  # type: ignore
    except Exception:
        return {}
    try:
        return load_reply_config(path)
    except Exception:
        return {}


def resolve_output_dir(explicit=None, config_path=None) -> str:
    if explicit:
        return os.path.abspath(os.path.expanduser(explicit))
    env = os.environ.get("AUDIOQ_OUTPUT")
    if env:
        return os.path.abspath(os.path.expanduser(env))
    config = _load_config(config_path)
    configured = (config.get("output") or {}).get("directory") or DEFAULT_OUTPUT_DIR
    return os.path.abspath(os.path.expanduser(str(configured)))


def resolve_state_dir(explicit=None, config_path=None) -> str:
    if explicit:
        return os.path.abspath(os.path.expanduser(explicit))
    env = os.environ.get("AUDIOQ_SHARE_STATE")
    if env:
        return os.path.abspath(os.path.expanduser(env))
    if config_path:
        base = os.path.dirname(os.path.abspath(os.path.expanduser(config_path)))
        return base if os.path.basename(base) == DEFAULT_STATE_DIRNAME else os.path.join(base, DEFAULT_STATE_DIRNAME)
    return os.path.join(os.getcwd(), DEFAULT_STATE_DIRNAME)


def resolve_tunnel_defaults(config_path=None):
    config = _load_config(config_path)
    tunnel = config.get("tunnel") if isinstance(config.get("tunnel"), dict) else {}
    provider = str(tunnel.get("provider") or DEFAULT_TUNNEL)
    fallback = str(tunnel.get("fallback") or DEFAULT_FALLBACK)
    try:
        ttl = int(tunnel.get("ttl_minutes") or DEFAULT_TTL_MINUTES)
    except (TypeError, ValueError):
        ttl = DEFAULT_TTL_MINUTES
    return provider, fallback, max(1, ttl)


def _load_secret(path: str) -> bytes:
    try:
        with open(path, "rb") as fh:
            raw = fh.read(64)
        if len(raw) >= 32:
            return raw[:32]
    except OSError:
        pass
    raw = secrets.token_bytes(32)
    try:
        _write_bytes_atomic(path, raw)
        return raw
    except FileExistsError:
        with open(path, "rb") as fh:
            return fh.read(32)


def _device_key_hash(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


def _load_devices(path: str):
    data = _read_json(path)
    rows = data.get("devices") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        return []
    devices = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        if not row.get("id") or not row.get("key_sha256"):
            continue
        devices.append(row)
    return devices


def _save_devices(path: str, devices) -> None:
    _write_json_atomic(path, {"devices": devices})


# ---------------------------------------------------------------------------
# Tokens
# ---------------------------------------------------------------------------

def _sign(secret: bytes, purpose: bytes, message: str) -> bytes:
    inner = hmac.new(secret, purpose, hashlib.sha256).digest()
    return hmac.new(inner, message.encode("utf-8"), hashlib.sha256).digest()


def mint_session_token(secret: bytes, device_id: str, ttl: int = SESSION_TTL):
    expires = int(_now()) + int(ttl)
    signature = _sign(secret, b"audioq-session-v1", f"{device_id}:{expires}")
    return f"{expires}.{_b64u(signature)}", expires


def verify_session_token(secret: bytes, token: str, devices):
    """Return the device row for a valid token, or None.

    The token carries no device id (the documented format is ``<exp>.<hmac>``),
    so verification tries the small device list.  Expired, tampered and
    revoked-device tokens all fail the same way.
    """
    if not token or "." not in token:
        return None
    exp_text, sig_text = token.split(".", 1)
    try:
        expires = int(exp_text)
    except ValueError:
        return None
    if expires <= int(_now()):
        return None
    try:
        supplied = _unb64u(sig_text)
    except Exception:
        return None
    for device in devices:
        expected = _sign(secret, b"audioq-session-v1", f"{device['id']}:{expires}")
        if hmac.compare_digest(supplied, expected):
            return device
    return None


def mint_share_token(secret: bytes, name: str, ttl: int = SHARE_TTL):
    """A bearer capability for one already-validated file name."""
    expires = int(_now()) + int(ttl)
    signature = _sign(secret, b"audioq-share-v1", f"{name}:{expires}")
    return f"{expires}.{_b64u(signature)}", expires


def verify_share_token(secret: bytes, token: str, name: str) -> bool:
    if not token or "." not in token:
        return False
    exp_text, sig_text = token.split(".", 1)
    try:
        expires = int(exp_text)
    except ValueError:
        return False
    if expires <= int(_now()):
        return False
    try:
        supplied = _unb64u(sig_text)
    except Exception:
        return False
    expected = _sign(secret, b"audioq-share-v1", f"{name}:{expires}")
    return hmac.compare_digest(supplied, expected)


def control_token(secret: bytes) -> str:
    return _b64u(hmac.new(secret, b"audioq-control-v1", hashlib.sha256).digest())


# ---------------------------------------------------------------------------
# Pairing state (memory only)
# ---------------------------------------------------------------------------

class Pairing:
    def __init__(self):
        self.lock = threading.Lock()
        self.code_hash = None
        self.expires_at = 0.0
        self.used = False
        self.device = None
        self.failures = {}

    def issue(self, ttl: int = PAIR_TTL):
        code = secrets.token_urlsafe(16)
        with self.lock:
            self.code_hash = hashlib.sha256(code.encode("utf-8")).hexdigest()
            self.expires_at = _now() + max(1, int(ttl))
            self.used = False
            self.device = None
            self.failures = {}
        return code, self.expires_at

    def _matches(self, code: str) -> bool:
        if not self.code_hash:
            return False
        supplied = hashlib.sha256(code.encode("utf-8")).hexdigest()
        return hmac.compare_digest(supplied, self.code_hash)

    def redeem(self, code: str) -> bool:
        """Burn the code and report whether it was valid.

        The caller creates the device only after this returns True, so a
        failure never leaves a half-paired device behind.
        """
        with self.lock:
            if not self.code_hash or self.used or _now() >= self.expires_at:
                return False
            if not self._matches(code):
                return False
            self.used = True
            return True

    def note_failure(self, source: str):
        with self.lock:
            count = self.failures.get(source, 0) + 1
            self.failures[source] = count
            if count >= MAX_PAIR_FAILURES:
                # Burn the code rather than let a persistent source keep guessing.
                self.used = True
            return count

    def status(self, code: str):
        with self.lock:
            if not self.code_hash or not self._matches(code):
                return "invalid"
            if self.used:
                return "used"
            if _now() >= self.expires_at:
                return "expired"
            return "pending"


# ---------------------------------------------------------------------------
# Path safety and HTTP handler
# ---------------------------------------------------------------------------

def prefer_m4a(path: str) -> str:
    """When an old WAV has an m4a sibling, share the m4a (iOS-friendly)."""
    if path.lower().endswith(".wav"):
        candidate = path[:-4] + ".m4a"
        if os.path.isfile(candidate):
            return candidate
    return path


def file_for(name: str, output_dir: str):
    """Resolve a whitelisted audio name inside output_dir, or None."""
    if not name or name != os.path.basename(name) or not NAME_RE.match(name):
        return None
    root = os.path.realpath(output_dir)
    target = os.path.realpath(os.path.join(root, name))
    try:
        common = os.path.commonpath([root, target])
    except ValueError:
        return None
    if common != root:
        return None
    if not os.path.isfile(target):
        return None
    return target


def _human_bytes(size: int) -> str:
    value = float(size)
    for unit in ("B", "KB", "MB", "GB"):
        if value < 1024 or unit == "GB":
            return f"{value:.0f} {unit}" if unit == "B" else f"{value:.1f} {unit}"
        value /= 1024
    return f"{value:.1f} GB"


def parse_range(header, size: int):
    """Parse a single byte range. Returns (start, end), None for no Range, or
    the string 'invalid' for an unsatisfiable/multi-range request."""
    if not header:
        return None
    value = header.strip()
    if not value.lower().startswith("bytes="):
        return "invalid"
    spec = value[6:].strip()
    if not spec or "," in spec:
        return "invalid"
    try:
        if spec.startswith("-"):
            suffix = int(spec[1:])
            if suffix <= 0 or size <= 0:
                return "invalid"
            start = max(0, size - suffix)
            end = size - 1
        else:
            left, _, right = spec.partition("-")
            start = int(left)
            if start < 0 or start >= size:
                return "invalid"
            end = int(right) if right else size - 1
            if end < start:
                return "invalid"
            end = min(end, size - 1)
    except (TypeError, ValueError):
        return "invalid"
    return start, end


class ShareHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "audioq-share/1"
    sys_version = ""

    @property
    def app(self):
        return self.server.app  # type: ignore[attr-defined]

    def log_message(self, fmt, *args):
        # Never log the query string: it carries a bearer token.
        safe = self.path.split("?", 1)[0]
        sys.stderr.write(f"{self.address_string()} {self.command} {safe}\n")

    # -- responses ---------------------------------------------------------

    def _send(self, status: int, body: bytes = b"", headers=None, content_type=None, head=False):
        self.send_response(status)
        if content_type:
            self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if body and not head:
            self.wfile.write(body)

    def _not_found(self, head=False):
        self._send(404, b"", head=head)

    # -- routes ------------------------------------------------------------

    def do_GET(self):
        self._handle(head=False)

    def do_HEAD(self):
        self._handle(head=True)

    def _handle(self, head: bool):
        parts = urlsplit(self.path)
        path = parts.path
        if path == "/pair":
            return self._pair_page(head=head)
        if path.startswith("/p/"):
            return self._player(parts, head=head)
        if path.startswith("/a/"):
            return self._serve(parts, head=head)
        return self._not_found(head=head)

    def do_POST(self):
        path = urlsplit(self.path).path
        if path == "/pair":
            return self._pair_redeem()
        if path == "/session":
            return self._session()
        if path == "/control/issue-pair":
            return self._control_issue_pair()
        if path == "/control/pair-status":
            return self._control_pair_status()
        return self._not_found()

    # -- pairing page ------------------------------------------------------

    def _pair_page(self, head=False):
        page = PAIR_PAGE.encode("utf-8")
        self._send(
            200,
            page,
            head=head,
            content_type="text/html; charset=utf-8",
            headers={
                "Content-Security-Policy": (
                    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
                    "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
                ),
            },
        )

    # -- files -------------------------------------------------------------

    def _player(self, parts, head=False):
        """A tiny HTML player for a copied link; the direct file is the download."""
        name = os.path.basename(parts.path[3:])
        if not name or name != parts.path[3:]:
            return self._not_found(head=head)
        token = (parse_qs(parts.query).get("t") or [""])[0]
        if not self.app.authorize(name, token):
            return self._not_found(head=head)
        target = file_for(name, self.app.output_dir)
        if not target:
            return self._not_found(head=head)
        try:
            size = os.path.getsize(target)
        except OSError:
            return self._not_found(head=head)

        safe_name = html.escape(name)
        query = "?t=" + quote(token, safe="")
        audio_url = html.escape(f"/a/{quote(name, safe='')}{query}", quote=True)
        direct_url = html.escape(f"/a/{quote(name, safe='')}{query}&dl=1", quote=True)
        page = (
            PLAYER_PAGE.replace("__NAME__", safe_name)
            .replace("__AUDIO__", audio_url)
            .replace("__DIRECT__", direct_url)
            .replace("__SIZE__", _human_bytes(size))
        ).encode("utf-8")
        self._send(
            200,
            page,
            head=head,
            content_type="text/html; charset=utf-8",
            headers={
                "Cache-Control": "no-store",
                "X-Robots-Tag": "noindex, nofollow",
                "Content-Security-Policy": (
                    "default-src 'none'; style-src 'unsafe-inline'; media-src 'self'; "
                    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
                ),
            },
        )

    def _serve(self, parts, head=False):
        name = os.path.basename(parts.path[3:])
        if not name or name != parts.path[3:]:
            return self._not_found(head=head)
        token = (parse_qs(parts.query).get("t") or [""])[0]
        if not self.app.authorize(name, token):
            return self._not_found(head=head)
        target = file_for(name, self.app.output_dir)
        if not target:
            return self._not_found(head=head)

        try:
            size = os.path.getsize(target)
        except OSError:
            return self._not_found(head=head)

        parsed = parse_range(self.headers.get("Range"), size)
        if parsed == "invalid":
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.send_header("Content-Length", "0")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return

        start, end = (0, size - 1) if parsed is None else parsed
        length = max(0, end - start + 1)
        status = 200 if parsed is None else 206
        ext = os.path.splitext(name)[1].lower()
        disposition = "attachment" if (parse_qs(parts.query).get("dl") or [""])[0] in ("1", "true", "yes") else "inline"
        self.send_response(status)
        self.send_header("Content-Type", CONTENT_TYPES.get(ext, "application/octet-stream"))
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "private, max-age=60")
        self.send_header("Content-Disposition", f'{disposition}; filename="{name}"')
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if head or length == 0:
            return
        try:
            with open(target, "rb") as fh:
                fh.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = fh.read(min(64 * 1024, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    # -- pairing / sessions ------------------------------------------------

    def _read_body(self):
        try:
            length = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            return None
        if length <= 0 or length > 64 * 1024:
            return None
        return self.rfile.read(length)

    def _json_body(self):
        raw = self._read_body()
        if not raw:
            return {}
        try:
            value = json.loads(raw.decode("utf-8"))
            return value if isinstance(value, dict) else {}
        except (UnicodeDecodeError, ValueError):
            try:
                parsed = parse_qs(raw.decode("utf-8", "replace"))
                return {key: (values[0] if values else "") for key, values in parsed.items()}
            except Exception:
                return {}

    def _pair_redeem(self):
        body = self._json_body()
        code = body.get("code")
        if not isinstance(code, str) or not code or len(code) > 256:
            return self._not_found()
        source = self.client_address[0]
        device = self.app.redeem_pair(code, source)
        if not device:
            return self._not_found()
        self._send(
            200,
            json.dumps(
                {"device_id": device["id"], "name": device.get("name", "phone"), "key": device["key"]},
                separators=(",", ":"),
            ).encode("utf-8"),
            content_type="application/json",
        )

    def _session(self):
        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Device "):
            return self._not_found()
        key = auth[7:].strip()
        device = self.app.device_for_key(key)
        if not device:
            return self._not_found()
        token, expires = mint_session_token(self.app.secret, device["id"])
        self._send(
            200,
            json.dumps(
                {"token": token, "expires_at": expires, "device_id": device["id"]},
                separators=(",", ":"),
            ).encode("utf-8"),
            content_type="application/json",
        )

    # -- local control (never exposed without the control header) ----------

    def _control_ok(self):
        expected = control_token(self.app.secret)
        supplied = self.headers.get("X-Audioq-Control", "")
        if not supplied:
            return False
        return hmac.compare_digest(supplied, expected)

    def _control_issue_pair(self):
        if not self._control_ok():
            return self._not_found()
        body = self._json_body()
        try:
            ttl = int(body.get("ttl") or PAIR_TTL)
        except (TypeError, ValueError):
            ttl = PAIR_TTL
        code, expires = self.app.issue_pair(max(1, min(ttl, 3600)))
        url = f"{self.app.base_url.rstrip('/')}/pair#{quote(code, safe='')}"
        self._send(
            200,
            json.dumps(
                {"code": code, "url": url, "expires_at": expires, "base_url": self.app.base_url},
                separators=(",", ":"),
            ).encode("utf-8"),
            content_type="application/json",
        )

    def _control_pair_status(self):
        if not self._control_ok():
            return self._not_found()
        body = self._json_body()
        code = body.get("code")
        if not isinstance(code, str):
            return self._not_found()
        status = self.app.pair_status(code)
        payload = {"status": status}
        device = self.app.pair.device if status == "used" else None
        if device:
            payload.update({"device_id": device.get("id"), "name": device.get("name")})
        self._send(200, json.dumps(payload, separators=(",", ":")).encode("utf-8"), content_type="application/json")


PLAYER_PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>__NAME__ · Audio reply</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center;
    background: #f5f5f4; color: #1c1917;
    font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    padding: 1.25rem;
  }
  main { width: min(34rem, 100%); background: #fff; border: 1px solid #e7e5e4; border-radius: 16px; padding: 1.4rem; box-shadow: 0 8px 30px rgba(0,0,0,.06); }
  .eyebrow { margin: 0 0 .35rem; color: #78716c; font-size: .75rem; letter-spacing: .08em; text-transform: uppercase; }
  h1 { margin: 0 0 .25rem; font-size: 1.3rem; line-height: 1.3; overflow-wrap: anywhere; }
  .meta { margin: 0 0 1rem; color: #78716c; font-size: .875rem; }
  audio { width: 100%; margin: .4rem 0 1rem; }
  .actions { display: flex; flex-wrap: wrap; gap: .6rem; }
  .btn { display: inline-flex; align-items: center; justify-content: center; min-height: 2.6rem; padding: .55rem .9rem; border-radius: 9px; border: 1px solid #d6d3d1; color: inherit; text-decoration: none; font-weight: 600; }
  .btn.primary { background: #1c1917; border-color: #1c1917; color: #fff; }
  .note { margin: 1rem 0 0; color: #78716c; font-size: .8rem; }
  @media (prefers-color-scheme: dark) {
    body { background: #0c0a09; color: #f5f5f4; }
    main { background: #1c1917; border-color: #292524; box-shadow: none; }
    .eyebrow, .meta, .note { color: #a8a29e; }
    .btn { border-color: #44403c; }
    .btn.primary { background: #f5f5f4; border-color: #f5f5f4; color: #1c1917; }
  }
</style>
</head>
<body>
<main>
  <p class="eyebrow">Audio reply</p>
  <h1>__NAME__</h1>
  <p class="meta">__SIZE__ · private link</p>
  <audio controls preload="metadata" src="__AUDIO__"></audio>
  <div class="actions">
    <a class="btn primary" href="__DIRECT__" download="__NAME__">Download</a>
    <a class="btn" href="__AUDIO__">Open audio file</a>
  </div>
  <p class="note">This link is private and expires. Download keeps a copy on this device; the player streams from the host.</p>
</main>
</body>
</html>
"""

PAIR_PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pair this device</title>
<style>
  body { font: 16px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 2rem auto; max-width: 34rem; padding: 0 1rem; color: #222; }
  code, pre { background: #f3f3f3; padding: .2rem .35rem; border-radius: 4px; word-break: break-all; }
  pre { padding: .75rem; white-space: pre-wrap; }
  button { font: inherit; padding: .5rem .8rem; border-radius: 6px; border: 1px solid #bbb; background: #fff; }
  .muted { color: #666; }
  .error { color: #a40000; }
</style>
</head>
<body>
<h1>Pair this device</h1>
<p id="status" class="muted">Reading the pairing code…</p>
<div id="result" hidden>
  <p>This device is paired. Keep this key private; it is shown once.</p>
  <pre id="key"></pre>
  <button id="copy" type="button">Copy key</button>
</div>
<script>
(() => {
  const code = decodeURIComponent(location.hash.slice(1));
  const status = document.getElementById("status");
  const result = document.getElementById("result");
  const keyEl = document.getElementById("key");
  const copy = document.getElementById("copy");
  if (!code) { status.textContent = "No pairing code in this link."; status.className = "error"; return; }
  fetch("/pair", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code })
  }).then(async (response) => {
    if (!response.ok) throw new Error("This code is invalid, expired, or already used.");
    return response.json();
  }).then((data) => {
    status.textContent = "Paired as " + (data.name || data.device_id) + ".";
    keyEl.textContent = data.key;
    result.hidden = false;
    copy.addEventListener("click", () => {
      navigator.clipboard.writeText(data.key).then(() => { copy.textContent = "Copied"; });
    });
  }).catch((error) => {
    status.textContent = error.message;
    status.className = "error";
  });
})();
</script>
</body>
</html>
"""


# ---------------------------------------------------------------------------
# Server
# ---------------------------------------------------------------------------

class AudioShare:
    def __init__(self, output_dir: str, state_dir: str, host="127.0.0.1", port=0):
        self.output_dir = os.path.abspath(output_dir)
        self.state_dir = os.path.abspath(state_dir)
        self.host = host
        self.requested_port = int(port or 0)
        self.devices_path = os.path.join(self.state_dir, DEVICES_NAME)
        self.secret_path = os.path.join(self.state_dir, SECRET_NAME)
        self.secret = b""
        self.control = ""
        self.pair = Pairing()
        self.httpd = None
        self.thread = None
        self.port = 0
        self.local_url = ""
        self.base_url = ""
        self.started_at = 0.0
        self.expires_at = 0.0
        self.tunnel_info = {}

    def start(self):
        os.makedirs(self.state_dir, mode=0o700, exist_ok=True)
        self.secret = _load_secret(self.secret_path)
        self.control = control_token(self.secret)
        self.httpd = ThreadingHTTPServer((self.host, self.requested_port), ShareHandler)
        self.httpd.daemon_threads = True
        self.httpd.app = self  # type: ignore[attr-defined]
        self.port = self.httpd.server_address[1]
        self.local_url = f"http://127.0.0.1:{self.port}"
        self.base_url = self.local_url
        self.started_at = _now()
        self.thread = threading.Thread(target=self.httpd.serve_forever, name="audioq-share-http", daemon=True)
        self.thread.start()
        return self

    def stop(self):
        if self.httpd:
            try:
                self.httpd.shutdown()
            except Exception:
                pass
            try:
                self.httpd.server_close()
            except Exception:
                pass
            self.httpd = None
        if self.thread:
            self.thread.join(timeout=2)
            self.thread = None

    def set_base_url(self, url: str):
        self.base_url = url.rstrip("/")

    def device_for_key(self, key: str):
        digest = _device_key_hash(key)
        for device in _load_devices(self.devices_path):
            if hmac.compare_digest(device.get("key_sha256", ""), digest):
                return device
        return None

    def authorize(self, name: str, token: str) -> bool:
        if verify_share_token(self.secret, token, name):
            return True
        devices = _load_devices(self.devices_path)
        return bool(verify_session_token(self.secret, token, devices))

    def issue_pair(self, ttl=PAIR_TTL):
        return self.pair.issue(ttl)

    def pair_status(self, code: str):
        return self.pair.status(code)

    def redeem_pair(self, code: str, source: str):
        if not self.pair.redeem(code):
            self.pair.note_failure(source)
            return None
        with _flock(os.path.join(self.state_dir, LOCK_NAME + ".devices")):
            devices = _load_devices(self.devices_path)
            device = {
                "id": "dev_" + secrets.token_hex(8),
                "name": f"phone-{len(devices) + 1}",
                "key": secrets.token_urlsafe(32),
                "created_at": int(_now()),
                "last_seen": int(_now()),
            }
            stored = dict(device)
            stored.pop("key", None)
            stored["key_sha256"] = _device_key_hash(device["key"])
            devices.append(stored)
            _save_devices(self.devices_path, devices)
        # The Pairing object only tracks the code; the handler returns this
        # device once, including the plaintext key.
        self.pair.device = stored
        return device


# ---------------------------------------------------------------------------
# Tunnel control
# ---------------------------------------------------------------------------

class TunnelError(RuntimeError):
    pass


class Tunnel:
    """A one-shot tunnel command plus its cleanup command.

    ``opentunnel route add`` and ``tailscale serve --bg`` both return after the
    route is installed, which keeps this simple: no long-lived child to reap.
    """

    def __init__(self, provider: str, port: int, command=None, cleanup=None, timeout=30):
        self.provider = provider
        self.port = int(port)
        self.command = command
        self.cleanup = cleanup
        self.timeout = max(5, int(timeout))
        self.url = ""
        self.route = ""
        self.output = ""

    def _command(self):
        if self.command:
            return shlex.split(self.command.format(port=self.port))
        if self.provider == "opentunnel":
            return ["opentunnel", "route", "add", str(self.port)]
        if self.provider in ("tailscale", "tailscale-serve"):
            # HTTP inside the tailnet works without enabling HTTPS Serve on
            # the tailnet; WireGuard still encrypts the transport.
            return [
                "tailscale",
                "serve",
                "--bg",
                "--yes",
                "--http=80",
                f"http://127.0.0.1:{self.port}",
            ]
        if self.provider == "tailscale-https":
            return [
                "tailscale",
                "serve",
                "--bg",
                "--yes",
                "--https=443",
                f"http://127.0.0.1:{self.port}",
            ]
        raise TunnelError(f"unknown tunnel provider: {self.provider}")

    def _cleanup_command(self):
        if self.cleanup:
            command = self.cleanup.format(port=self.port, route=self.route)
            return shlex.split(command)
        if self.provider == "opentunnel" and self.route:
            return ["opentunnel", "route", "remove", self.route]
        if self.provider in ("tailscale", "tailscale-serve"):
            return ["tailscale", "serve", "--http=80", "off"]
        if self.provider == "tailscale-https":
            return ["tailscale", "serve", "--https=443", "off"]
        return None

    def start(self):
        if self.provider in ("none", "", None):
            return None
        command = self._command()
        try:
            result = subprocess.run(
                command,
                capture_output=True,
                text=True,
                timeout=self.timeout,
                check=False,
            )
        except FileNotFoundError:
            raise TunnelError(
                f"{command[0]} is not installed; install it or pass --tunnel none / --tunnel-cmd CMD"
            )
        except subprocess.TimeoutExpired as error:
            # TimeoutExpired may carry bytes even when text=True was requested
            # (the timeout path in subprocess does not decode them on 3.12).
            def _text(value):
                if value is None:
                    return ""
                return value.decode("utf-8", "replace") if isinstance(value, bytes) else str(value)

            output = (_text(error.stdout) + _text(error.stderr)).strip()
            raise TunnelError(f"{command[0]} did not return within {self.timeout}s: {output[-500:]}")
        self.output = (result.stdout or "") + (result.stderr or "")
        match = ROUTE_RE.search(self.output)
        if match:
            self.route = match.group(1).rstrip(".,)")
        urls = [uu.strip().rstrip(".,)") for uu in URL_RE.findall(self.output)]
        urls = [uu for uu in urls if uu.startswith(("http://", "https://"))]
        preferred = [uu for uu in urls if "opentunnel.xyz" in uu or ".ts.net" in uu]
        if not urls:
            raise TunnelError(
                f"{command[0]} returned {result.returncode} but no URL; output: {self.output.strip()[-500:]}"
            )
        # The route URL is printed before any help/docs links; prefer the
        # provider's hostname and the first match.
        self.url = (preferred or urls)[0].rstrip("/")
        return self.url

    def stop(self):
        command = self._cleanup_command()
        if not command:
            return
        try:
            subprocess.run(command, capture_output=True, text=True, timeout=15, check=False)
        except (FileNotFoundError, subprocess.TimeoutExpired) as error:
            sys.stderr.write(f"audioq share: tunnel cleanup failed: {error}\n")


def start_tunnel(provider: str, fallback: str, port: int, command=None, cleanup=None, timeout=30):
    """Start the requested provider, or the configured provider then fallback."""
    if provider in ("none", None, ""):
        return None
    providers = []
    if provider == "auto":
        providers = [DEFAULT_TUNNEL, fallback or DEFAULT_FALLBACK]
    else:
        providers = [provider]
        if fallback and fallback not in providers:
            providers.append(fallback)
    errors = []
    for candidate in providers:
        if candidate in ("none", ""):
            continue
        try:
            tunnel = Tunnel(candidate, port, command=command, cleanup=cleanup, timeout=timeout)
            url = tunnel.start()
            if url:
                return tunnel
        except TunnelError as error:
            errors.append(f"{candidate}: {error}")
    if errors:
        raise TunnelError("; ".join(errors))
    return None


# ---------------------------------------------------------------------------
# State / detached server
# ---------------------------------------------------------------------------

def state_path(state_dir: str) -> str:
    return os.path.join(state_dir, STATE_NAME)


def _state_ok(state) -> bool:
    if not isinstance(state, dict):
        return False
    if state.get("share_version") != SHARE_VERSION:
        return False
    if not state.get("base_url") or not state.get("local_url"):
        return False
    if not _pid_alive(state.get("pid")):
        return False
    try:
        return float(state.get("expires_at") or 0) > _now() + 30
    except (TypeError, ValueError):
        return False


def _stop_state(state) -> None:
    """Stop a live server from an older share.py before replacing its state."""
    if not isinstance(state, dict):
        return
    pid = state.get("pid")
    if not _pid_alive(pid):
        return
    try:
        os.kill(int(pid), signal.SIGTERM)
    except (OSError, ValueError, TypeError):
        return
    deadline = _now() + 8
    while _now() < deadline:
        if not _pid_alive(pid):
            return
        time.sleep(0.2)


def _tail(path: str, lines=20):
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            return "".join(fh.readlines()[-lines:]).strip()
    except OSError:
        return ""


def link_base(state, loopback: bool = False) -> str:
    """Base for copied links; debug loopback wins over the tunnel hostname."""
    if loopback or state.get("loopback_links") is True:
        return str(state.get("local_url") or state.get("base_url") or "")
    return str(state.get("base_url") or state.get("local_url") or "")


def ensure_server(
    output_dir: str,
    state_dir: str,
    provider: str,
    ttl_minutes: int,
    fallback: str = "",
    config_path=None,
    timeout=45,
    loopback_links: bool = False,
):
    """Return a live state dict, starting a detached ``serve`` if needed."""
    os.makedirs(state_dir, mode=0o700, exist_ok=True)
    path = state_path(state_dir)
    state = _read_json(path)
    if _state_ok(state) and os.path.realpath(state.get("output_dir", "")) == os.path.realpath(output_dir):
        return state

    lock_path = os.path.join(state_dir, LOCK_NAME)
    log_path = os.path.join(state_dir, LOG_NAME)
    with _flock(lock_path):
        state = _read_json(path)
        if _state_ok(state) and os.path.realpath(state.get("output_dir", "")) == os.path.realpath(output_dir):
            return state
        _stop_state(state)
        try:
            os.unlink(path)
        except OSError:
            pass
        audioq = os.path.join(os.path.dirname(os.path.abspath(__file__)), "audioq.py")
        command = [
            sys.executable,
            audioq,
            "serve",
            "--output-dir",
            output_dir,
            "--state-dir",
            state_dir,
            "--tunnel",
            provider,
            "--ttl-minutes",
            str(max(1, int(ttl_minutes))),
            "--json",
        ]
        if fallback:
            command += ["--fallback", fallback]
        if config_path:
            command += ["--config", config_path]
        if loopback_links:
            command.append("--loopback-links")
        log = open(log_path, "ab")
        try:
            child = subprocess.Popen(
                command,
                cwd=os.getcwd(),
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )
        except OSError as error:
            raise SystemExit(f"audioq share: could not start the server: {error}")
        finally:
            log.close()
        deadline = _now() + timeout
        while _now() < deadline:
            time.sleep(0.25)
            state = _read_json(path)
            if _state_ok(state):
                return state
            if child.poll() is not None:
                break
        detail = _tail(log_path)
        try:
            child.terminate()
        except Exception:
            pass
        raise SystemExit(f"audioq share: server did not start\n{detail}")


# ---------------------------------------------------------------------------
# Commands
# ---------------------------------------------------------------------------

def _control_post(state, path: str, payload: dict):
    secret = _load_secret(os.path.join(state.get("state_dir", ""), SECRET_NAME))
    request = urllib.request.Request(
        state["local_url"].rstrip("/") + path,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "X-Audioq-Control": control_token(secret),
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        raise SystemExit(f"audioq share: control request failed ({error.code})")
    except urllib.error.URLError as error:
        raise SystemExit(f"audioq share: control request failed: {error.reason}")


def _print_qr(url: str, mode: str):
    if mode in ("none", "", "off"):
        return
    binary = shutil.which("qrencode")
    if not binary:
        print("QR: install qrencode (e.g. apt install qrencode) or scan the URL manually.", file=sys.stderr)
        return
    try:
        result = subprocess.run([binary, "-t", "ANSIUTF8", url], capture_output=True, text=True, timeout=10)
        if result.stdout:
            print(result.stdout, end="")
    except (OSError, subprocess.TimeoutExpired):
        pass


def _cmd_serve(args) -> int:
    output_dir = resolve_output_dir(args.output_dir, args.config)
    state_dir = resolve_state_dir(args.state_dir, args.config)
    config_provider, config_fallback, config_ttl = resolve_tunnel_defaults(args.config)
    provider = args.tunnel or config_provider
    if provider == "auto":
        provider = config_provider or DEFAULT_TUNNEL
    fallback = args.fallback if args.fallback is not None else config_fallback
    ttl_minutes = args.ttl_minutes or config_ttl
    ttl_minutes = max(1, int(ttl_minutes))

    app = AudioShare(output_dir, state_dir, port=args.port).start()
    app.expires_at = _now() + ttl_minutes * 60
    tunnel = None
    try:
        tunnel = start_tunnel(
            provider,
            fallback,
            app.port,
            command=args.tunnel_cmd,
            cleanup=args.tunnel_cleanup,
            timeout=args.tunnel_timeout,
        )
        if tunnel:
            app.set_base_url(tunnel.url)
            app.tunnel_info = {"provider": tunnel.provider, "url": tunnel.url, "route": tunnel.route}
        state = {
            "version": 1,
            "share_version": SHARE_VERSION,
            "pid": os.getpid(),
            "port": app.port,
            "output_dir": app.output_dir,
            "state_dir": app.state_dir,
            "base_url": app.base_url,
            "local_url": app.local_url,
            "started_at": app.started_at,
            "expires_at": app.expires_at,
            "tunnel": tunnel.provider if tunnel else "none",
            "route": tunnel.route if tunnel else "",
            "loopback_links": bool(args.loopback_links),
        }
        _write_json_atomic(state_path(state_dir), state)
        if args.json:
            print(json.dumps(state, separators=(",", ":")), flush=True)
        else:
            print(f"Audio share: {app.base_url}", flush=True)
            print(f"Local:       {app.local_url}", flush=True)
            print(
                f"Expires:     {time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(app.expires_at))}",
                flush=True,
            )
            print("Pair a phone: audioq.py pair", flush=True)

        stop = threading.Event()

        def _stop(_signum, _frame):
            stop.set()

        old = {}
        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                old[sig] = signal.signal(sig, _stop)
            except (OSError, ValueError):
                pass
        try:
            while not stop.is_set() and _now() < app.expires_at:
                stop.wait(1)
        finally:
            for sig, handler in old.items():
                try:
                    signal.signal(sig, handler)
                except (OSError, ValueError):
                    pass
    finally:
        if tunnel:
            tunnel.stop()
        app.stop()
        current = _read_json(state_path(state_dir))
        if isinstance(current, dict) and int(current.get("pid") or 0) == os.getpid():
            try:
                os.unlink(state_path(state_dir))
            except OSError:
                pass
    return 0


def _cmd_share(args) -> int:
    output_dir = resolve_output_dir(args.output_dir, args.config)
    state_dir = resolve_state_dir(args.state_dir, args.config)
    config_provider, config_fallback, config_ttl = resolve_tunnel_defaults(args.config)
    provider = args.tunnel or config_provider
    if provider == "auto":
        provider = config_provider or DEFAULT_TUNNEL
    fallback = args.fallback if args.fallback is not None else config_fallback

    path = prefer_m4a(os.path.abspath(os.path.expanduser(args.path)))
    name = os.path.basename(path)
    if not NAME_RE.match(name):
        raise SystemExit(
            "audioq share: only reply-*.wav, reply-*.mp3 or reply-*.m4a files can be shared"
        )
    root = os.path.realpath(output_dir)
    target = os.path.realpath(path)
    try:
        if os.path.commonpath([root, target]) != root:
            raise SystemExit(f"audioq share: {path} is outside output.directory ({output_dir})")
    except ValueError:
        raise SystemExit(f"audioq share: {path} is outside output.directory ({output_dir})")
    if not os.path.isfile(target):
        raise SystemExit(f"audioq share: no such file: {path}")

    if args.no_start:
        state = _read_json(state_path(state_dir))
        if not _state_ok(state):
            raise SystemExit("audioq share: no live share server; start one with audioq.py serve")
    else:
        state = ensure_server(
            output_dir,
            state_dir,
            provider,
            args.ttl_minutes or config_ttl,
            fallback=fallback,
            config_path=args.config,
            loopback_links=args.loopback_links,
        )

    remaining = float(state.get("expires_at") or 0) - _now()
    ttl = int(args.ttl or SHARE_TTL)
    ttl = max(1, min(ttl, max(1, int(remaining) - 5)))
    secret = _load_secret(os.path.join(state_dir, SECRET_NAME))
    token, expires = mint_share_token(secret, name, ttl)
    loopback = bool(args.loopback_links or state.get("loopback_links") is True)
    base = link_base(state, loopback).rstrip("/")
    query = "?t=" + quote(token, safe="")
    direct = f"{base}/a/{quote(name, safe='')}{query}&dl=1"
    # Copy the player page, not a raw file: it embeds the audio element and
    # offers the direct file as a download.
    url = f"{base}/p/{quote(name, safe='')}{query}"
    result = {
        "url": url,
        "direct_url": direct,
        "expires_at": expires,
        "base_url": base,
        "local_url": state["local_url"],
        "path": target,
        "name": name,
        "tunnel": state.get("tunnel", "none"),
        "loopback": loopback,
        "server_expires_at": state.get("expires_at"),
    }
    if args.json:
        print(json.dumps(result, separators=(",", ":")), flush=True)
    else:
        print(url, flush=True)
        print(
            f"expires {time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(expires))} "
            f"(tunnel until {time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(float(state.get('expires_at') or 0)))})",
            file=sys.stderr,
            flush=True,
        )
    return 0


def _cmd_pair(args) -> int:
    output_dir = resolve_output_dir(args.output_dir, args.config)
    state_dir = resolve_state_dir(args.state_dir, args.config)
    config_provider, config_fallback, config_ttl = resolve_tunnel_defaults(args.config)
    provider = args.tunnel or config_provider
    if provider == "auto":
        provider = config_provider or DEFAULT_TUNNEL
    fallback = args.fallback if args.fallback is not None else config_fallback
    state = ensure_server(
        output_dir,
        state_dir,
        provider,
        args.ttl_minutes or config_ttl,
        fallback=fallback,
        config_path=args.config,
    )
    issued = _control_post(state, "/control/issue-pair", {"ttl": max(1, int(args.ttl))})
    code = issued["code"]
    url = issued["url"]
    expires = float(issued["expires_at"])
    print(f"Pairing code: {code}", flush=True)
    print(f"Open:         {url}", flush=True)
    print(
        f"Expires:      {time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(expires))} "
        f"(single use, max {MAX_PAIR_FAILURES} failed tries)",
        flush=True,
    )
    _print_qr(url, args.qr)
    try:
        while _now() < expires:
            status = _control_post(state, "/control/pair-status", {"code": code}).get("status")
            if status == "used":
                print("Paired. The device key is shown once on the phone; it is not printed here.")
                return 0
            if status in ("expired", "invalid"):
                print(f"Pairing code {status}.", file=sys.stderr)
                return 1
            time.sleep(1)
    except KeyboardInterrupt:
        print("Pairing cancelled; the code will expire on its own.", file=sys.stderr)
        return 130
    print("Pairing code expired.", file=sys.stderr)
    return 1


def _cmd_devices(args) -> int:
    state_dir = resolve_state_dir(args.state_dir, args.config)
    devices = _load_devices(os.path.join(state_dir, DEVICES_NAME))
    if args.json:
        print(json.dumps({"devices": devices}, separators=(",", ":")))
        return 0
    if not devices:
        print("No paired devices.")
        return 0
    for device in devices:
        created = time.strftime("%Y-%m-%d %H:%M", time.localtime(float(device.get("created_at") or 0)))
        seen = time.strftime("%Y-%m-%d %H:%M", time.localtime(float(device.get("last_seen") or 0)))
        print(f"{device.get('id')}  {device.get('name', 'phone'):<12}  created {created}  seen {seen}")
    return 0


def _cmd_revoke(args) -> int:
    state_dir = resolve_state_dir(args.state_dir, args.config)
    path = os.path.join(state_dir, DEVICES_NAME)
    with _flock(os.path.join(state_dir, LOCK_NAME + ".devices")):
        devices = _load_devices(path)
        remaining = [device for device in devices if device.get("id") != args.device_id]
        if len(remaining) == len(devices):
            raise SystemExit(f"audioq share: no such device: {args.device_id}")
        _save_devices(path, remaining)
    print(f"Revoked {args.device_id}.")
    return 0


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="audioq.py",
        description="Share generated replies privately over a local, expiring tunnel.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    def common(p):
        p.add_argument("--output-dir", default=None, help="directory holding reply-* files")
        p.add_argument("--state-dir", default=None, help="state directory (default: ./.dev)")
        p.add_argument("--config", default=None, help="JSONC reply config")
        p.add_argument("--tunnel", default=None,
                       help="opentunnel | tailscale | tailscale-https | none | auto "
                            "(default: config or opentunnel)")
        p.add_argument("--fallback", default=None, help="fallback provider (default: tailscale-serve)")
        p.add_argument("--ttl-minutes", type=int, default=None,
                       help="server lifetime in minutes (default: config or 30)")
        p.add_argument("--loopback-links", action="store_true",
                       help="debug: build copied links on 127.0.0.1 instead of the tunnel hostname")

    serve = sub.add_parser("serve", help="run the local file server (and optional tunnel)")
    common(serve)
    serve.add_argument("--port", type=int, default=0, help="loopback port (default: ephemeral)")
    serve.add_argument("--tunnel-cmd", default=None,
                       help="one-shot tunnel command template; {port} is substituted")
    serve.add_argument("--tunnel-cleanup", default=None,
                       help="cleanup command template; {port} and {route} are substituted")
    serve.add_argument("--tunnel-timeout", type=int, default=30, help="tunnel setup timeout in seconds")
    serve.add_argument("--json", action="store_true", help="print the state line and flush")
    serve.set_defaults(func=_cmd_serve)

    share = sub.add_parser("share", help="print an expiring link for one reply file")
    common(share)
    share.add_argument("path", help="path to reply-*.wav/.mp3/.m4a")
    share.add_argument("--ttl", type=int, default=SHARE_TTL, help="link lifetime in seconds (default: 900)")
    share.add_argument("--no-start", action="store_true", help="fail instead of starting a server")
    share.add_argument("--json", action="store_true", help="print one JSON object")
    share.set_defaults(func=_cmd_share)

    pair = sub.add_parser("pair", help="issue a single-use pairing code and wait for use")
    common(pair)
    pair.add_argument("--ttl", type=int, default=PAIR_TTL, help="code lifetime in seconds (default: 300)")
    pair.add_argument("--qr", default="ansi", help="ansi | none (default: ansi)")
    pair.set_defaults(func=_cmd_pair)

    devices = sub.add_parser("devices", help="list paired devices")
    devices.add_argument("--state-dir", default=None)
    devices.add_argument("--config", default=None)
    devices.add_argument("--json", action="store_true")
    devices.set_defaults(func=_cmd_devices)

    revoke = sub.add_parser("revoke", help="revoke a paired device")
    revoke.add_argument("device_id")
    revoke.add_argument("--state-dir", default=None)
    revoke.add_argument("--config", default=None)
    revoke.set_defaults(func=_cmd_revoke)
    return parser


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    return int(args.func(args) or 0)


if __name__ == "__main__":
    sys.exit(main())
