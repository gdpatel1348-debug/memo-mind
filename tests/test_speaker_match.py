
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from speech_windows import speech_windows
from speaker_match import AdviserProfile, roles_for_segments, suggest_groups, unit


class SpeakerSuggestionsTest(unittest.TestCase):
    def test_short_text_rows_follow_longer_speaker_turns(self):
        windows = speech_windows(7, [(0.2, 2.7, 4), (3.0, 6.8, 8)], merge_short=False)
        self.assertEqual(
            roles_for_segments([(300, 900), (1000, 2200), (3300, 4000), (2700, 3200)], windows,
                               {4: "client", 8: "adviser"}),
            ["client", "client", "adviser", "unconfirmed"],
        )

    def test_overlap_and_missing_timestamps_stay_unconfirmed(self):
        windows = speech_windows(4, [(0, 2.4, 0), (1.8, 4, 1)], merge_short=False)
        self.assertEqual(
            roles_for_segments([(1850, 2300), (None, None), (2800, 3600)], windows, {0: "adviser", 1:"client"}),
            ["unconfirmed", "unconfirmed", "client"],
        )

    def test_existing_profile_format_matches_multiple_samples(self):
        profile = AdviserProfile({"model": "campplus-en", "vectors": [
            [1, .12, 0], [1, -.1, 0], [1, 0, .1], [1, 0, -.1]
        ]})
        self.assertTrue(profile.matches(unit([.85, .1, .1])))
        self.assertFalse(profile.matches(unit([.15, .8, .2])))

    def test_clear_client_cluster_requires_a_matched_adviser(self):
        profile = AdviserProfile({"model": "campplus-en", "vectors": [
            [1, .12, 0], [1, -.1, 0], [1, 0, .1], [1, 0, -.1]
        ]})
        clip = np.zeros(6 * 16000)
        windows = speech_windows(6, [(0, 3, 0), (3, 6, 1)], merge_short=False)
        client = unit([.5, .86, 0])
        with patch("speaker_match.embed", side_effect=[unit([1, 0, 0]), client]):
            self.assertEqual(suggest_groups(clip, windows, object(), profile), {0: "adviser", 1: "client"})
        with patch("speaker_match.embed", return_value=client):
            self.assertEqual(suggest_groups(clip, windows, object(), profile), {})


if __name__ == "__main__":
    unittest.main()
