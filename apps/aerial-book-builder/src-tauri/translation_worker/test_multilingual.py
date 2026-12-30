"""The extra model sees language tags and text only. Paths stay native."""

from io import BytesIO
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import worker  # noqa: E402

LANGUAGES = "en pt es ru pl hu ro bg id hi fr de sv nl it vi zh sk ht no uk km ja ar si fil th my".split()


class ExtraLanguageTests(unittest.TestCase):
    def setUp(self):
        self.case = {"source": "en", "target": "pt", "texts": ["Check the plate."]}
        self.engine = Mock()
        self.engine.translate_batch.return_value = [
            Mock(hypotheses=[["▁Veja", "▁a", "▁chapa", ".", "</s>"]])
        ]
        self.tokenizer = Mock()
        self.tokenizer.encode.side_effect = lambda s, out_type: s.split()
        self.tokenizer.decode.return_value = "Veja a chapa."

    def request(self, **changes):
        body = self.case | changes
        data = BytesIO(json.dumps(body).encode("utf8"))
        output = BytesIO()
        factory = Mock(return_value=(self.tokenizer, self.tokenizer, self.engine))
        with patch.dict("os.environ", {"COMPANION_LANGUAGE_DATA": str(Path.cwd())}):
            code = worker.process(data, output, Path.cwd() / "work", factory)
        return code, output.getvalue(), factory

    def test_every_published_tag_gets_the_expected_target_and_sentence_boundary(self):
        for code in LANGUAGES:
            source = "pt" if code == "en" else "en"
            with self.subTest(code=code):
                rc, data, factory = self.request(source=source, target=code)
                self.assertEqual(rc, 0)
                factory.assert_called_once_with(
                    Path.cwd() / "work" / "models" / source / code
                )
                self.assertEqual(json.loads(data)["translations"], ["Veja a chapa."])
                pieces = self.engine.translate_batch.call_args.args[0]
                self.assertEqual(
                    pieces, [[f"<2{code}>", "Check", "the", "plate.", "</s>"]]
                )
        self.assertEqual(self.request(target="fr-CA")[0], 0)
        self.assertEqual(self.engine.translate_batch.call_args.args[0][0][0], "<2fr>")

    def test_no_model_control_code_or_same_language_can_be_smuggled_in(self):
        for change in (
            {"target": "xx"},
            {"target": "en-GB"},
            {"texts": ["<2fr> Check the plate."]},
            {"texts": ["Open </s> door"]},
            {"target": "nl", "path": "outside"},
            {"texts": ["desc <pad>"]},
            {"texts": ["a <unk> b"]},
        ):
            with self.subTest(change=change):
                rc, data, _ = self.request(**change)
                self.assertEqual((rc, data), (1, b""))

    def test_token_limit_hallucinated_tag_and_missing_end_fail_without_partial_rows(
        self,
    ):
        self.assertEqual(self.request(texts=["a " * 512])[0], 1)
        for tokens in (["<2ja>", "▁x", "</s>"], ["▁ok"], ["<pad>", "</s>"]):
            self.engine.translate_batch.return_value = [Mock(hypotheses=[tokens])]
            self.assertEqual(self.request()[0:2], (1, b""))


if __name__ == "__main__":
    unittest.main()
