"""Offline release fixtures. All workers below contain inert text."""

from __future__ import annotations

from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import pack  # noqa: E402


def digest(data):
    return sha256(data).hexdigest()


class PackTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.root = self.base / "stage"
        self.source = self.base / "weights"
        self.root.mkdir()
        self.source.mkdir()
        self.exe = self.root / "translate.exe"
        self.exe.write_bytes(b"test-only")
        self.files = {"voice/model.bin": b"weights", "models/en/es/config.json": b"{}"}
        self.index = {name: digest(value) for name, value in self.files.items()}
        for key, value in self.files.items():
            path = self.source / key
            path.parent.mkdir(parents=True)
            path.write_bytes(value)
        (self.root / "_internal").mkdir()
        (self.root / "_internal" / "library.pyd").write_bytes(b"test-only")
        (self.root / "NOTICE.txt").write_text("Test fixture", encoding="utf8")

    def test_stage_uses_explicit_pins_and_does_not_import_extra_data(self):
        (self.source / "extra.dll").write_bytes(b"unlisted")
        pack.copy_assets(self.source, self.root, self.index)
        self.assertFalse((self.root / "extra.dll").exists())
        self.assertFalse((self.root / "manifest.json").exists())
        self.exe.write_bytes(b"signed-fixture")
        pin = pack.seal(self.root, self.index)
        data = (self.root / "manifest.json").read_bytes()
        self.assertEqual(pin, digest(data))
        receipt = json.loads(data)
        self.assertEqual("companion-ct2-v1", receipt["format"])
        self.assertEqual(
            set(receipt["files"]),
            set(self.files) | {"translate.exe", "_internal/library.pyd", "NOTICE.txt"},
        )
        self.assertEqual(receipt["files"]["translate.exe"], digest(b"signed-fixture"))
        self.assertEqual(pack.check(self.root, pin, self.index), receipt)
        with self.assertRaises(ValueError):
            pack.check(self.root, "0" * 64, self.index)
        with self.assertRaises(FileExistsError):
            pack.seal(self.root, self.index)

    def test_rejects_changed_dll_asset_and_added_code(self):
        pack.copy_assets(self.source, self.root, self.index)
        pin = pack.seal(self.root, self.index)
        for key in [
            "translate.exe",
            "_internal/library.pyd",
            "voice/model.bin",
            "unlisted.dll",
        ]:
            path = self.root / key
            before = path.read_bytes() if path.exists() else None
            path.write_bytes(b"changed")
            with self.assertRaises(ValueError):
                pack.check(self.root, pin, self.index)
            if before is None:
                path.unlink()
            else:
                path.write_bytes(before)
        (self.root / "_internal" / "unexpected.exe").write_bytes(b"blocked")
        with self.assertRaises(ValueError):
            pack.inventory(self.root, self.index)

    def test_declines_missing_or_modified_models_and_redirected_roots(self):
        (self.source / "voice" / "model.bin").write_bytes(b"changed")
        with self.assertRaises(ValueError):
            pack.copy_assets(self.source, self.root, self.index)
        self.assertEqual(list(self.root.glob("**/*.bin")), [])
        with self.assertRaises(ValueError):
            pack.seal(self.root, self.index)
        for key in (
            "../out",
            "",
            "x/./a",
            "v//x",
            "v/x.",
            "a:b",
            "C:/temp",
            "/abs",
            "v/con.txt",
            r"..\secret",
            "A $9",
        ):
            with self.subTest(key=key), self.assertRaises(ValueError):
                pack.member(key)
        (self.root / "_internal" / "link.pyd").hardlink_to(self.exe)
        with self.assertRaises(ValueError):
            pack.inventory(self.root, {})

    def test_stage_release_resources_under_neutral_names_without_altering_signed_bytes(
        self,
    ):
        pack.copy_assets(self.source, self.root, self.index)
        pin = pack.seal(self.root, self.index)
        target = self.base / "bundle"
        staged = pack.resources(self.root, pin, self.index, target)
        installed = self.base / "installed"
        for name, path in staged.items():
            self.assertRegex(name, r"^[0-9]{4}\.resource$")
            original = self.root / path
            copy = installed / path
            copy.parent.mkdir(parents=True, exist_ok=True)
            data = (target / name).read_bytes()
            self.assertEqual(data, original.read_bytes())
            copy.write_bytes(data)
        self.assertEqual(
            pack.check(installed, pin, self.index),
            pack.check(self.root, pin, self.index),
        )
        self.assertEqual(len(staged), 6)
        self.assertIn("manifest.json", staged.values())
        self.assertEqual((installed / "translate.exe").read_bytes(), b"test-only")
        with self.assertRaises(FileExistsError):
            pack.resources(self.root, pin, self.index, target)

    def test_no_release_copy_for_wrong_pin_extra_files_or_untrusted_targets(self):
        pack.copy_assets(self.source, self.root, self.index)
        pin = pack.seal(self.root, self.index)
        target = self.base / "bundle"
        with self.assertRaises(ValueError):
            pack.resources(self.root, "0" * 64, self.index, target)
        with self.assertRaises(ValueError):
            pack.resources(self.root, pin, self.index, self.root / "staging")
        (self.root / "_internal" / "extra.dll").write_bytes(b"not in sealed list")
        with self.assertRaises(ValueError):
            pack.resources(self.root, pin, self.index, target)
        self.assertFalse(target.exists())

    def test_source_cannot_silently_replace_an_existing_pack(self):
        (self.root / "voice").mkdir()
        path = self.root / "voice" / "model.bin"
        path.write_bytes(b"existing")
        with self.assertRaises(FileExistsError):
            pack.copy_assets(self.source, self.root, self.index)
        self.assertEqual(path.read_bytes(), b"existing")


if __name__ == "__main__":
    unittest.main()
