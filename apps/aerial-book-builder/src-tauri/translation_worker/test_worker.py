"""Exercise the private stream protocol in isolated Python with synthetic language data."""

import io
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import worker  # noqa: E402


class WorkerTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(__file__).resolve().parent
        self.request = {
            "source": "en",
            "target": "es",
            "texts": ["Fit the clip.", "Blue"],
        }
        self.model = Mock()
        self.model.translate_batch.return_value = [
            SimpleNamespace(hypotheses=[["Ajustar", "clip.", "</s>"]]),
            SimpleNamespace(hypotheses=[["Azul", "</s>"]]),
        ]
        source = SimpleNamespace(encode=lambda text, out_type: text.split())
        target = SimpleNamespace(decode=" ".join)
        self.factory = Mock(return_value=(source, target, self.model))

    def run_job(self, request):
        data = io.BytesIO(json.dumps(request).encode("utf-8"))
        out = io.BytesIO()
        result = worker.process(data, out, self.root, self.factory)
        return result, out.getvalue()

    def test_direct_pair_and_ordered_result(self):
        result, output = self.run_job(self.request)
        self.assertEqual(result, 0)
        self.assertEqual(
            json.loads(output), {"translations": ["Ajustar clip.", "Azul"]}
        )
        self.factory.assert_called_once_with(self.root / "models" / "en" / "es")
        call = self.model.translate_batch.call_args
        self.assertEqual(call.args[0], [["Fit", "the", "clip."], ["Blue"]])
        self.assertTrue(call.kwargs["return_end_token"])
        self.assertEqual(call.kwargs["max_input_length"], 0)

    def test_marian_tokenizer_respects_verified_export_configuration(self):
        from tempfile import TemporaryDirectory
        from unittest.mock import patch

        def encode(_text, out_type):
            self.assertIs(out_type, str)
            return ["piece"]

        fake = SimpleNamespace(encode=encode)
        with (
            TemporaryDirectory() as temp,
            patch.dict(
                sys.modules,
                {
                    "sentencepiece": SimpleNamespace(
                        SentencePieceProcessor=lambda **_: fake
                    ),
                    "ctranslate2": SimpleNamespace(
                        Translator=lambda *_, **__: self.model
                    ),
                },
            ),
        ):
            pair = Path(temp)
            for name in ("source.spm", "target.spm"):
                (pair / name).write_bytes(b"fixture")
            for implicit in (True, False):
                with self.subTest(implicit=implicit):
                    (pair / "config.json").write_text(
                        json.dumps({"add_source_eos": implicit, "eos_token": "</s>"}),
                        encoding="utf-8",
                    )
                    source, _, _ = worker.load_pair(pair)
                    self.assertEqual(
                        source.encode("OK", out_type=str),
                        ["piece"] if implicit else ["piece", "</s>"],
                    )
            for config in (
                {},
                {"add_source_eos": "no"},
                {"add_source_eos": False, "eos_token": "other"},
                {"add_source_eos": True, "add_source_bos": True},
            ):
                (pair / "config.json").write_text(json.dumps(config), encoding="utf-8")
                with self.assertRaises(ValueError):
                    worker.load_pair(pair)

    def test_repeated_output_cannot_enter_a_review(self):
        for error in [
            ["clip"] * 6,
            ["the", "square"] * 5,
            ["a", "b", "c", "d"] * 6,
            ["run"] * 80,
        ]:
            self.model.translate_batch.return_value[0].hypotheses = [error + ["</s>"]]
            self.assertEqual(self.run_job(self.request), (1, b""))

    def test_clear_attachment_instructions_may_repeat_real_part_numbers(self):
        self.model.translate_batch.return_value[0].hypotheses = [
            ["A", "B", "A", "B", "C", "A", "B", "</s>"]
        ]
        self.assertEqual(self.run_job(self.request)[0], 0)

    def test_preserves_nonbreaking_spaces_between_measurement_and_unit(self):
        self.model.translate_batch.return_value = [
            SimpleNamespace(hypotheses=[["20\u202fmm", "</s>"]]),
        ]
        status, out = self.run_job(self.request | {"texts": ["20\u00a0mm"]})
        self.assertEqual(status, 0)
        self.assertEqual(json.loads(out), {"translations": ["20\u202fmm"]})

    def test_rejects_external_paths_extra_fields_and_wrong_languages_before_runtime(
        self,
    ):
        for changes in [
            {"source": "C:\\models"},
            {"target": ".."},
            {"target": "en"},
            {"target": "https://example.invalid/"},
            {"path": "other"},
            {"texts": []},
            {"texts": [""]},
            {"texts": ["a" * 1201]},
            {"texts": ["a\x00b"]},
            {"texts": ["a\u202eb"]},
        ]:
            self.assertEqual(self.run_job(self.request | changes), (1, b""))
        self.factory.assert_not_called()

    def test_partial_unknown_or_truncated_output_is_never_released(self):
        for tokens in [["malformed"], ["<unk>", "</s>"], ["</s>"]]:
            self.model.translate_batch.return_value[0].hypotheses = [tokens]
            self.assertEqual(self.run_job(self.request), (1, b""))
        self.model.translate_batch.return_value = []
        self.assertEqual(self.run_job(self.request), (1, b""))

    def test_internal_error_is_private_and_output_stays_empty(self):
        self.factory.side_effect = RuntimeError("Confidential input")
        self.assertEqual(self.run_job(self.request), (1, b""))

    def test_runtime_rejects_network_and_child_launch_events_without_touching_either(
        self,
    ):
        for event in (
            "socket.__new__",
            "socket.connect",
            "urllib.Request",
            "subprocess.Popen",
            "os.system",
            "_winapi.CreateProcess",
        ):
            with self.assertRaises(PermissionError):
                worker.local_only(event, ())


if __name__ == "__main__":
    unittest.main()
