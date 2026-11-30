"""Unit tests for share.py (remote-audio-pairing phases 1–4).

Run from the package root:

    python3 -m unittest discover -s tests -v
"""

import json
import os
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import share  # noqa: E402


def _request(url, method="GET", headers=None, body=None):
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
    request = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    if body is not None:
        request.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            return response.status, response.headers, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.headers, error.read()


class ShareTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.output = os.path.join(self.tmp.name, "out")
        self.state = os.path.join(self.tmp.name, "state")
        os.makedirs(self.output)
        self.file = os.path.join(self.output, "reply-test.wav")
        with open(self.file, "wb") as handle:
            handle.write(b"RIFF" + b"0123456789" * 10)
        self.app = share.AudioShare(self.output, self.state, port=0).start()

    def tearDown(self):
        self.app.stop()
        self.tmp.cleanup()

    def _token(self, name="reply-test.wav", ttl=60):
        token, _ = share.mint_share_token(self.app.secret, name, ttl)
        return token

    def _file_url(self, name="reply-test.wav", token=None):
        token = token or self._token(name)
        return f"{self.app.local_url}/a/{name}?t={token}"

    # -- tokens ------------------------------------------------------------

    def test_share_token_is_file_scoped_and_expires(self):
        token, expires = share.mint_share_token(self.app.secret, "reply-test.wav", 60)
        self.assertTrue(share.verify_share_token(self.app.secret, token, "reply-test.wav"))
        self.assertFalse(share.verify_share_token(self.app.secret, token, "reply-other.wav"))
        self.assertFalse(share.verify_share_token(self.app.secret, token + "x", "reply-test.wav"))
        expired, _ = share.mint_share_token(self.app.secret, "reply-test.wav", -1)
        self.assertFalse(share.verify_share_token(self.app.secret, expired, "reply-test.wav"))
        self.assertGreater(expires, time.time())

    def test_session_token_is_device_bound(self):
        code, _ = self.app.issue_pair(60)
        device = self.app.redeem_pair(code, "127.0.0.1")
        self.assertIsNotNone(device)
        devices = share._load_devices(self.app.devices_path)
        token, expires = share.mint_session_token(self.app.secret, device["id"])
        self.assertGreater(expires, time.time())
        self.assertEqual(share.verify_session_token(self.app.secret, token, devices)["id"], device["id"])
        self.assertIsNone(share.verify_session_token(self.app.secret, token, []))
        expired, _ = share.mint_session_token(self.app.secret, device["id"], -1)
        self.assertIsNone(share.verify_session_token(self.app.secret, expired, devices))

    def test_pair_code_is_single_use_and_rate_limited(self):
        code, _ = self.app.issue_pair(60)
        self.assertIsNone(self.app.redeem_pair("wrong", "1.1.1.1"))
        device = self.app.redeem_pair(code, "1.1.1.1")
        self.assertIsNotNone(device)
        self.assertIsNone(self.app.redeem_pair(code, "1.1.1.1"))

        code, _ = self.app.issue_pair(60)
        for _ in range(share.MAX_PAIR_FAILURES):
            self.assertIsNone(self.app.redeem_pair("wrong", "2.2.2.2"))
        self.assertEqual(self.app.pair_status(code), "used")  # burned by failures
        self.assertIsNone(self.app.redeem_pair(code, "2.2.2.2"))

    # -- path safety -------------------------------------------------------

    def test_whitelist_and_containment(self):
        self.assertIsNotNone(share.file_for("reply-test.wav", self.output))
        self.assertIsNone(share.file_for("other.wav", self.output))
        self.assertIsNone(share.file_for("reply-test.txt", self.output))
        self.assertIsNone(share.file_for("../reply-test.wav", self.output))
        self.assertIsNone(share.file_for("..", self.output))
        self.assertIsNone(share.file_for("reply-missing.wav", self.output))

        outside = os.path.join(self.tmp.name, "reply-outside.wav")
        with open(outside, "wb") as handle:
            handle.write(b"nope")
        link = os.path.join(self.output, "reply-link.wav")
        os.symlink(outside, link)
        self.assertIsNone(share.file_for("reply-link.wav", self.output))

    def test_loopback_link_base(self):
        state = {
            "base_url": "https://node.ts.net",
            "local_url": "http://127.0.0.1:1234",
            "loopback_links": False,
        }
        self.assertEqual(share.link_base(state), "https://node.ts.net")
        self.assertEqual(share.link_base(state, True), "http://127.0.0.1:1234")
        self.assertEqual(share.link_base({**state, "loopback_links": True}), "http://127.0.0.1:1234")

    def test_prefer_m4a(self):
        wav = os.path.join(self.output, "reply-pair.wav")
        m4a = os.path.join(self.output, "reply-pair.m4a")
        with open(wav, "wb") as handle:
            handle.write(b"wav")
        with open(m4a, "wb") as handle:
            handle.write(b"m4a")
        self.assertEqual(share.prefer_m4a(wav), m4a)
        self.assertEqual(share.prefer_m4a(self.file), self.file)

    def test_range_parser(self):
        self.assertEqual(share.parse_range(None, 100), None)
        self.assertEqual(share.parse_range("bytes=0-9", 100), (0, 9))
        self.assertEqual(share.parse_range("bytes=90-", 100), (90, 99))
        self.assertEqual(share.parse_range("bytes=-10", 100), (90, 99))
        self.assertEqual(share.parse_range("bytes=100-", 100), "invalid")
        self.assertEqual(share.parse_range("bytes=0-1,4-5", 100), "invalid")
        self.assertEqual(share.parse_range("bytes=nope", 100), "invalid")

    # -- HTTP --------------------------------------------------------------

    def test_get_head_range_and_404s(self):
        url = self._file_url()
        status, headers, body = _request(url)
        self.assertEqual(status, 200)
        with open(self.file, "rb") as handle:
            self.assertEqual(body, handle.read())
        self.assertEqual(headers.get("Accept-Ranges"), "bytes")
        self.assertEqual(headers.get("Content-Type"), "audio/wav")
        self.assertIn("private", headers.get("Cache-Control", ""))

        status, headers, body = _request(url, method="HEAD")
        self.assertEqual(status, 200)
        self.assertEqual(body, b"")
        self.assertEqual(int(headers.get("Content-Length")), os.path.getsize(self.file))

        status, headers, body = _request(url, headers={"Range": "bytes=0-3"})
        self.assertEqual(status, 206)
        self.assertEqual(body, b"RIFF")
        self.assertEqual(headers.get("Content-Range"), f"bytes 0-3/{os.path.getsize(self.file)}")

        status, headers, body = _request(url, headers={"Range": "bytes=9999-"})
        self.assertEqual(status, 416)
        self.assertEqual(headers.get("Content-Range"), f"bytes */{os.path.getsize(self.file)}")

        self.assertEqual(_request(self.app.local_url + "/")[0], 404)
        self.assertEqual(_request(self.app.local_url + "/a/reply-missing.wav")[0], 404)
        self.assertEqual(_request(self._file_url(token="bad"))[0], 404)
        self.assertEqual(_request(f"{self.app.local_url}/a/not-reply.wav?t={self._token()}")[0], 404)
        self.assertEqual(_request(f"{self.app.local_url}/a/../etc/passwd?t={self._token()}")[0], 404)

    def test_player_wrapper_and_attachment(self):
        token = self._token()
        page_url = f"{self.app.local_url}/p/reply-test.wav?t={token}"
        status, headers, body = _request(page_url)
        self.assertEqual(status, 200)
        self.assertIn(b"<audio", body)
        self.assertIn(b"Download", body)
        self.assertIn(b"/a/reply-test.wav?t=", body)
        self.assertIn(b"dl=1", body)
        self.assertIn("media-src 'self'", headers.get("Content-Security-Policy", ""))
        self.assertEqual(_request(f"{self.app.local_url}/p/reply-test.wav?t=bad")[0], 404)

        # The download link is the direct file endpoint and forces attachment.
        status, headers, _ = _request(self._file_url(token=token) + "&dl=1")
        self.assertEqual(status, 200)
        self.assertTrue(headers.get("Content-Disposition", "").startswith("attachment"))

    def test_pair_http_session_and_revoke(self):
        code, _ = self.app.issue_pair(60)
        status, _, body = _request(
            self.app.local_url + "/pair",
            method="POST",
            body={"code": code},
        )
        self.assertEqual(status, 200)
        device = json.loads(body)
        self.assertTrue(device["device_id"].startswith("dev_"))
        self.assertTrue(device["key"])

        status, _, body = _request(
            self.app.local_url + "/session",
            method="POST",
            headers={"Authorization": "Device " + device["key"]},
        )
        self.assertEqual(status, 200)
        session = json.loads(body)
        self.assertEqual(session["device_id"], device["device_id"])

        status, _, body = _request(self._file_url(token=session["token"]))
        self.assertEqual(status, 200)

        share._save_devices(self.app.devices_path, [])
        self.assertEqual(_request(self._file_url(token=session["token"]))[0], 404)

        status, _, body = _request(
            self.app.local_url + "/session",
            method="POST",
            headers={"Authorization": "Device wrong"},
        )
        self.assertEqual(status, 404)

    def test_pair_page_and_control_are_not_public(self):
        status, headers, body = _request(self.app.local_url + "/pair")
        self.assertEqual(status, 200)
        self.assertIn(b"Pair this device", body)
        self.assertIn("frame-ancestors 'none'", headers.get("Content-Security-Policy", ""))

        status, _, _ = _request(self.app.local_url + "/control/issue-pair", method="POST", body={})
        self.assertEqual(status, 404)

        control = share.control_token(self.app.secret)
        status, _, body = _request(
            self.app.local_url + "/control/issue-pair",
            method="POST",
            headers={"X-Audioq-Control": control},
            body={"ttl": 60},
        )
        self.assertEqual(status, 200)
        issued = json.loads(body)
        self.assertIn("#", issued["url"])
        self.assertEqual(self.app.pair_status(issued["code"]), "pending")

    def test_tunnel_custom_command_and_cleanup(self):
        command = os.path.join(self.tmp.name, "tunnel.sh")
        cleanup = os.path.join(self.tmp.name, "cleanup.sh")
        marker = os.path.join(self.tmp.name, "cleaned")
        with open(command, "w", encoding="utf-8") as handle:
            handle.write("#!/bin/sh\necho 'Added route testroute -> 127.0.0.1:$PORT'\necho 'https://testroute.example'\n")
        with open(cleanup, "w", encoding="utf-8") as handle:
            handle.write(f"#!/bin/sh\necho cleaned > {marker}\n")
        os.chmod(command, 0o755)
        os.chmod(cleanup, 0o755)

        tunnel = share.Tunnel(
            "custom",
            1234,
            command=f"sh {command}",
            cleanup=f"sh {cleanup}",
        )
        self.assertEqual(tunnel.start(), "https://testroute.example")
        self.assertEqual(tunnel.route, "testroute")
        tunnel.stop()
        self.assertTrue(os.path.exists(marker))

    def test_tunnel_none(self):
        self.assertIsNone(share.start_tunnel("none", "tailscale-serve", 1234))

    def test_tunnel_timeout_reports_text_not_bytes(self):
        tunnel = share.Tunnel("custom", 1234, command="sleep 5", timeout=1)
        with self.assertRaises(share.TunnelError) as caught:
            tunnel.start()
        self.assertIn("did not return within", str(caught.exception))


if __name__ == "__main__":
    unittest.main()
