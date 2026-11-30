"""Queue-clear tests; run with the share tests from the package root."""

import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import audioq  # noqa: E402


class ClearQueueTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.queue = audioq.ensure_queue(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_queued_removes_ready_items_not_playing_or_control(self):
        ready_wav = os.path.join(self.queue, "001.wav")
        ready_json = os.path.join(self.queue, "001.json")
        control = os.path.join(self.queue, ".playback-control.json")
        drain_log = os.path.join(self.queue, "drain.log")
        playing = os.path.join(self.queue, "playing", "002.wav")
        for path, body in (
            (ready_wav, b"wav"),
            (ready_json, b"{}"),
            (control, b"{}"),
            (drain_log, b"log"),
            (playing, b"wav"),
        ):
            with open(path, "wb") as handle:
                handle.write(body)

        removed = audioq.clear_queue(self.queue, queued=True)

        self.assertEqual(removed["queued"], 1)
        self.assertFalse(os.path.exists(ready_wav))
        self.assertFalse(os.path.exists(ready_json))
        self.assertTrue(os.path.exists(control))
        self.assertTrue(os.path.exists(drain_log))
        self.assertTrue(os.path.exists(playing))

    def test_no_flags_removes_nothing(self):
        with open(os.path.join(self.queue, "001.wav"), "wb") as handle:
            handle.write(b"wav")
        self.assertEqual(audioq.clear_queue(self.queue), {})
        self.assertTrue(os.path.exists(os.path.join(self.queue, "001.wav")))


if __name__ == "__main__":
    unittest.main()
