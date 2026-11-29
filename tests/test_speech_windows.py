
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from speech_windows import speech_windows


class SpeechWindowsTest(unittest.TestCase):
    def test_audio_between_detected_speakers_is_preserved(self):
        windows = speech_windows(9, [(0.9, 2.2, 0), (4.6, 8.1, 1)])
        self.assertEqual([(w.start, w.end, w.speakers) for w in windows],
                         [(0, .9, ()), (.9, 2.2, (0,)), (2.2, 4.6, ()), (4.6, 8.1, (1,)), (8.1, 9, ())])

    def test_overlap_and_short_turns_do_not_get_a_verified_label(self):
        windows = speech_windows(6, [(0, 3.1, 0), (2.8, 6, 1)])
        self.assertIn((0, 1), [w.speakers for w in windows])
        self.assertEqual(windows[0].start, 0)
        self.assertEqual(windows[-1].end, 6)

    def test_empty_diarization_still_processes_all_audio(self):
        windows = speech_windows(58, [])
        self.assertEqual([(w.start, w.end) for w in windows], [(0, 24), (24, 48), (48, 58)])


if __name__ == "__main__":
    unittest.main()
