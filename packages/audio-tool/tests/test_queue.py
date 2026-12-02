"""Queue-clear tests; run with the share tests from the package root."""

import os
import sys
import tempfile
import unittest
import wave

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

    def test_attention_repeat_is_deduped_without_a_flag(self):
        source = os.path.join(self.tmp.name, "attention.wav")
        with wave.open(source, "wb") as handle:
            handle.setnchannels(1)
            handle.setsampwidth(2)
            handle.setframerate(22050)
            handle.writeframes(b"\0\0" * 100)
        first = audioq.enqueue_file(
            source,
            queue_dir=self.queue,
            text="BLENDER needs your attention",
            session_id="ses_same",
        )
        second = audioq.enqueue_file(
            source,
            queue_dir=self.queue,
            text="BLENDER needs your attention",
            session_id="ses_same",
        )
        self.assertTrue(first.get("queued"))
        self.assertTrue(second.get("deduped"))
        self.assertEqual(first["id"], second["id"])

    def test_no_flags_removes_nothing(self):
        with open(os.path.join(self.queue, "001.wav"), "wb") as handle:
            handle.write(b"wav")
        self.assertEqual(audioq.clear_queue(self.queue), {})
        self.assertTrue(os.path.exists(os.path.join(self.queue, "001.wav")))


class DedupeTest(unittest.TestCase):
    """The shared queue is the only cross-process gate, so its key matters."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.queue = audioq.ensure_queue(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def _item(self, name, text, session_id=""):
        import json
        import wave

        wav = os.path.join(self.queue, name + ".wav")
        with wave.open(wav, "wb") as handle:
            handle.setnchannels(1)
            handle.setsampwidth(2)
            handle.setframerate(8000)
            handle.writeframes(b"\0\0" * 80)
        with open(os.path.join(self.queue, name + ".json"), "w", encoding="utf-8") as handle:
            json.dump({
                "text": text,
                "norm": audioq.normalise_text(text),
                "sessionID": session_id,
            }, handle)
        return wav

    def test_same_session_is_a_duplicate(self):
        self._item("001", "Hunt quadruped jump asset needs your attention", "ses_a")
        norm = audioq.normalise_text("Hunt quadruped jump asset needs your attention")
        self.assertIsNotNone(audioq.find_duplicate(self.queue, norm, 60, session_id="ses_a"))

    def test_another_session_with_the_same_title_is_not(self):
        self._item("001", "Untitled needs your attention", "ses_a")
        norm = audioq.normalise_text("Untitled needs your attention")
        self.assertIsNone(audioq.find_duplicate(self.queue, norm, 60, session_id="ses_b"))
        self.assertIsNotNone(audioq.find_duplicate(self.queue, norm, 60))

    def test_queue_holdings_ignore_the_window(self):
        # A pile waiting to play is still a duplicate however long ago it queued.
        self._item("001", "A session needs your attention", "ses_a")
        norm = audioq.normalise_text("A session needs your attention")
        os.utime(os.path.join(self.queue, "001.wav"), (0, 0))
        self.assertIsNotNone(audioq.find_duplicate(self.queue, norm, 1, session_id="ses_a"))


if __name__ == "__main__":
    unittest.main()
