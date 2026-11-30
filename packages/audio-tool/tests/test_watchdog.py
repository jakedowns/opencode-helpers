"""Playback watchdog tests: a wedged player must never block the queue."""

import os
import sys
import tempfile
import time
import unittest
import wave

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import audioq  # noqa: E402


def write_wav(path, seconds, rate=8000):
    with wave.open(path, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(b"\x00\x00" * int(rate * seconds))


class StallWatchdogTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.queue = audioq.ensure_queue(self.tmp.name)
        self.grace = audioq.STALL_GRACE
        audioq.STALL_GRACE = 0.3

    def tearDown(self):
        audioq.STALL_GRACE = self.grace
        self.tmp.cleanup()

    def test_wedged_player_is_killed_and_item_failed(self):
        write_wav(os.path.join(self.queue, "001.wav"), 0.4)
        # A player that never returns, like afplay blocked on a dead device.
        player = [sys.executable, "-c", "import time; time.sleep(30)"]
        started = time.time()
        audioq.drain(self.queue, player=player, once=True)
        elapsed = time.time() - started
        self.assertLess(elapsed, 8.0, "drainer waited on a wedged player")
        self.assertTrue(os.path.exists(os.path.join(self.queue, "failed", "001.wav")))
        with open(os.path.join(self.queue, "failed", "001.err"), encoding="utf-8") as handle:
            self.assertIn("watchdog", handle.read())

    def test_player_that_finishes_on_time_is_kept(self):
        write_wav(os.path.join(self.queue, "002.wav"), 0.4)
        player = [sys.executable, "-c", "import time; time.sleep(0.1)"]
        audioq.drain(self.queue, player=player, once=True)
        self.assertTrue(os.path.exists(os.path.join(self.queue, "played", "002.wav")))

    def test_stale_player_from_a_dead_drainer_is_killed(self):
        wav = os.path.join(self.queue, "playing", "003.wav")
        write_wav(wav, 0.2)
        proc = __import__("subprocess").Popen([sys.executable, "-c", "import time; time.sleep(30)", wav])
        try:
            time.sleep(0.6)
            audioq._sweep_stale_players(self.queue)
            time.sleep(1.0)
            self.assertIsNotNone(proc.poll(), "stale player survived the sweep")
        finally:
            if proc.poll() is None:
                proc.kill()
            proc.wait()


if __name__ == "__main__":
    unittest.main()
