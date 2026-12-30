"""Build policy without downloading, freezing or starting a program."""

import sys
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))

import freeze  # noqa: E402


class TestFreeze(unittest.TestCase):
    def test_fixed_cpu_entry_point_and_local_inputs_only(self):
        with TemporaryDirectory() as d:
            root = Path(d)
            command = freeze.arguments(root, root / "site-packages")
            self.assertEqual(command[-1], str(freeze.HERE / "worker.py"))
            self.assertIn("--onedir", command)
            self.assertIn("--noupx", command)
            self.assertNotIn("--onefile", command)
            self.assertNotIn("--noconsole", command)
            self.assertIn("ctranslate2.dll:ctranslate2", " ".join(command))
            self.assertNotIn("cudnn", " ".join(command))
            for package in (
                "huggingface_hub",
                "requests",
                "fsspec",
                "torch",
                "transformers",
            ):
                self.assertIn(package, command)
                self.assertEqual(
                    command[command.index(package) - 1], "--exclude-module"
                )

    def test_external_notices_are_pinned_and_no_runtime_extras_are_permitted(self):
        with TemporaryDirectory() as d:
            root = Path(d)
            folder = root / "notices"
            folder.mkdir()
            with self.assertRaises((FileNotFoundError, ValueError)):
                freeze.notices(folder)
            (root / "_internal").mkdir()
            (root / "_internal" / "sample.pyd").write_bytes(b"cpu")
            freeze.require_cpu(root)
            for item in (
                "cudnn64_9.dll",
                "cublasLt64_12.dll",
                "nvcuda.dll",
                "onnxruntime_providers_cuda.dll",
            ):
                with self.subTest(extra=item):
                    extra = root / "_internal" / item
                    extra.write_bytes(b"rejected")
                    with self.assertRaises(ValueError):
                        freeze.require_cpu(root)
                    extra.unlink()

    def test_deny_changed_versions_before_the_build(self):
        locked = freeze.versions()
        self.assertEqual(locked["pyinstaller"], "6.19.0")
        freeze.confirm_versions(locked.__getitem__)
        with self.assertRaises(ValueError):
            freeze.confirm_versions(
                lambda name: "0.0.1" if name == "onnxruntime" else locked[name]
            )
