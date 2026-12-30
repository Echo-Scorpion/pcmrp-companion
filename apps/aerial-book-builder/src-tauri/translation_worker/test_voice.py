"""Private-worker narration checks, with no sound device or installed model."""

import base64
import io
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import voice
import worker


class VoiceCases(unittest.TestCase):
    def test_numbers_and_punctuation_follow_the_original_timeline(self):
        segments = voice.timeline(
            [50364, 0, 1, 50439, 50489, 2, 50514],
            ["ĠTwelve", "Ġwashers.", "ĠStop."],
            2890,
        )
        self.assertEqual(
            segments,
            [
                {"startMs": 0, "endMs": 1500, "text": "Twelve washers."},
                {"startMs": 2500, "endMs": 2890, "text": "Stop."},
            ],
        )

    def test_multilingual_bytes_can_span_vocab_tokens(self):
        self.assertEqual(
            voice.timeline(
                [50364, 0, 1, 2, 3, 50414], ["ĠRevisi", "Ã", "³", "n."], 1700
            )[0]["text"],
            "Revisión.",
        )

    def test_language_comes_from_the_approved_vocabulary(self):
        self.assertEqual(voice.language_token("es-MX", ["x", "<|en|>", "<|es|>"]), 2)
        for language in [
            "ES",
            "x",
            "auto",
            "../../es",
            "",
            "fr",
            "en_US",
            "es-US-ES",
            None,
        ]:
            with self.subTest(language=language), self.assertRaises(ValueError):
                voice.language_token(language, ["<|en|>", "<|es|>"])

    def test_malformed_or_ambiguous_timestamps_never_drop_words(self):
        for ids in (
            [0, 50430],
            [50364, 0],
            [50364, 0, 50364],
            [50364, 50359, 50392],
            [50365, 0, 50366, 50364, 0, 50396],
            [50364, 0, 51864],
            [50365, 0, 50394, 0],
            [50364, 0, 50499, 50624, 0, 50654],
            [50364, 0, 51865],
        ):
            with self.subTest(ids=ids), self.assertRaises(ValueError):
                voice.timeline(ids, ["One"], 2000)

    def test_hidden_characters_repetitions_and_empty_tokens_are_not_suggestions(self):
        for token in ["", "Ġ", "ĊĊ", "âĢ®", "x" * 1201]:
            with self.subTest(token=token), self.assertRaises(ValueError):
                voice.timeline([50364, 0, 50439], [token], 1800)
        with self.assertRaises(ValueError):
            voice.timeline([50364] + [0] * 14 + [50439], ["Ġlook"], 1800)

    def test_oversized_extra_or_odd_pcm_does_not_load_a_model(self):
        def pcm(data):
            return {"language": "en", "pcm": base64.b64encode(data).decode()}

        def fail(*args):
            self.fail("rejected audio reached the engine")

        for request in (
            pcm(b""),
            pcm(b"x" * 8011),
            pcm(b"x" * 960002),
            {**pcm(b"xx" * 10000), "url": "test"},
            {"language": "en", "pcm": "x\nxxx"},
            {"language": "en", "pcm": 4},
        ):
            with self.subTest(size=len(str(request))), self.assertRaises(ValueError):
                voice.recognize(request, Path(), fail)

    def test_audio_uses_one_isolated_response_and_never_returns_the_input(self):
        data = b"\x01\x02" * 16000
        expected = [{"startMs": 10, "endMs": 800, "text": "Inspect."}]

        def engine(folder, source, language):
            self.assertEqual((folder, source, language), (Path("voice"), data, "en"))
            return expected

        result = voice.recognize(
            {"pcm": base64.b64encode(data).decode(), "language": "en"}, Path(), engine
        )
        self.assertEqual(result, {"segments": expected})

    def test_wrong_command_or_failed_recognition_keeps_standard_output_empty(self):
        for request in (
            {"voice": {}},
            {"pcm": "fail"},
            {"pcm": "x", "language": "en", "source": "es"},
        ):
            out = io.BytesIO()
            self.assertEqual(
                worker.process(
                    io.BytesIO(json.dumps(request).encode()), out, Path(), None
                ),
                1,
            )
            self.assertEqual(out.getvalue(), b"")


if __name__ == "__main__":
    unittest.main()
