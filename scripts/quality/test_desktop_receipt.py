"""The detached desktop preview must match the last successful local build."""

import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from desktop_receipt import _inventory, begin_build, finish_build, verify


BUILD = (
    "node",
    "node_modules/vite/bin/vite.js",
    "build",
    "--configLoader",
    "runner",
    "--outDir",
    "../../tmp/skills-web",
)
REBUILD = r"serial_check\.py build --compact"
SECRET = "synthetic-value-must-stay-private"
PDF_FILES = ("cmaps/a.bcmap", "standard_fonts/a.pfb", "wasm/a.wasm", "iccs/a.icc")


def put(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


class DesktopReceiptTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve() / "checkout"
        self.app = self.root / "apps/aerial-book-builder"
        self.out = self.root / "tmp/skills-web"
        self.receipt = self.root / "tmp/skills-web.receipt.json"
        self.preview = self.root / "scripts/quality/preview.config.mjs"
        put(self.preview, "export default {}")
        self.env = {
            "NODE_ENV": "production",
            "VITE_DESKTOP_THEME": SECRET,
            "NODE_OPTIONS": "--max-old-space-size=1536 --max-semi-space-size=4",
            "COMPANION_TEST_MODEL_BUILD": "temporary-model-path",
        }
        lock = json.dumps(
            {
                "lockfileVersion": 3,
                "packages": {"node_modules/pdfjs-dist": {"version": "6.5.438"}},
            }
        )
        self.inputs = {
            "package.json": '{"name":"app","dependencies":{"pdfjs-dist":"6.5.438"}}',
            "package-lock.json": lock,
            "node_modules/.package-lock.json": lock,
            "node_modules/pdfjs-dist/package.json": '{"version":"6.5.438"}',
            "index.html": '<script type="module" src="/src/main.tsx"></script>',
            "tsconfig.json": "{}",
            "tsconfig.app.json": "{}",
            "tsconfig.catalog.json": "{}",
            "tsconfig.runtime.json": "{}",
            "tsconfig.tests.json": "{}",
            "tsconfig.node.json": "{}",
            "vite.config.ts": "export default {}",
            "scripts/compact-catalog.mjs": "export const compact = true",
            "scripts/interface-catalog.mjs": "export const languages = ['de']",
            "scripts/capture-vocabulary.mjs": "export const vocabulary = []",
            "src/main.tsx": "import './index.css'",
            "src/index.css": "@import 'tailwindcss';",
            "src/localization/catalog.ts": "export const catalogs = {}",
            "src/localization/core/de.json": '{"Title":"Titel"}',
            "public/icon.svg": "<svg/>",
            "tests/e2e/example.spec.ts": "const button = 'p-4'",
            ".env.production.local": "VITE_LABEL=" + SECRET,
        }
        for name in PDF_FILES:
            self.inputs["node_modules/pdfjs-dist/" + name] = "drawing"
        for name, text in self.inputs.items():
            put(self.app / name, text)

    def begin(self):
        return begin_build(self.root, BUILD, self.env)

    def emit(self):
        entry = '<script type="module" src="/assets/app.js"></script>'
        put(self.out / "index.html", entry)
        put(self.out / "assets/app.js", "export default 1")
        put(self.out / "icon.svg", "<svg/>")
        for name in PDF_FILES:
            put(self.out / "drawing-assets" / name, "drawing")

    def publish(self):
        attempt = self.begin()
        self.emit()
        finish_build(attempt, 0)
        verify(self.root, BUILD, self.env)

    def reject(self, operation, *args):
        with self.assertRaisesRegex(ValueError, REBUILD) as error:
            operation(*args)
        self.assertNotIn(SECRET, str(error.exception))

    def test_reports_only_verified_scan_times_without_writing_them_into_the_receipt(
        self,
    ):
        self.publish()
        original = self.receipt.read_bytes()
        with (
            patch(
                "desktop_receipt.perf_counter", create=True, side_effect=[10, 16, 22.5]
            ),
            patch("builtins.print") as message,
        ):
            verify(self.root, BUILD, self.env)
        message.assert_called_once_with(
            "Desktop verified in 12.50s (inputs 6.00s, outputs 6.50s).", flush=True
        )
        self.assertEqual(self.receipt.read_bytes(), original)
        put(self.out / "assets/app.js", SECRET)
        with patch("builtins.print") as message:
            self.reject(verify, self.root, BUILD, self.env)
        message.assert_not_called()

    def test_reuse_ignores_test_environment_and_generated_artifacts(self):
        self.publish()
        saved = self.receipt.read_bytes()
        self.assertNotIn(SECRET.encode(), saved)
        self.assertNotIn(b"temporary-model-path", saved)
        for name in (
            ".git/HEAD",
            "dist/index.html",
            "dist-ssr/server.js",
            "tmp/tsconfig.app.tsbuildinfo",
            "test-results/results.xml",
            "playwright-report/index.html",
            "coverage/index.html",
            "node_modules/.vite/cache.js",
        ):
            put(self.app / name, "generated")
        put(self.root / "tmp/checks/later/results.xml", "another run")
        env = self.env | {
            "COMPANION_TEST_TRANSFER": "1",
            "COMPANION_TEST_MODEL_BUILD": "another-test-folder",
            "COMPANION_DETACHED_RESULTS": "later",
        }
        verify(self.root, BUILD, env)
        self.assertEqual(self.receipt.read_bytes(), saved)

    def test_detects_same_size_restored_time_changes_to_source_and_output(self):
        self.publish()
        for path in (
            self.app / "src/main.tsx",
            self.out / "assets/app.js",
            self.preview,
        ):
            with self.subTest(file=path.name):
                original = path.read_bytes()
                times = path.stat()
                path.write_bytes(b"X" + original[1:])
                os.utime(path, ns=(times.st_atime_ns, times.st_mtime_ns))
                self.reject(verify, self.root, BUILD, self.env)
                path.write_bytes(original)
                verify(self.root, BUILD, self.env)

    def test_outdated_source_or_profile_skips_every_output_read(self):
        self.publish()
        original = self.receipt.read_bytes()
        file = self.app / "src/main.tsx"
        content = file.read_bytes()
        stamp = file.stat()
        with patch("desktop_receipt._inventory", wraps=_inventory) as scan:
            for change in ("profile", "content"):
                with self.subTest(change=change):
                    env = self.env.copy()
                    if change == "profile":
                        env["VITE_DESKTOP_THEME"] += "different"
                    else:
                        file.write_bytes(b"X" + content[1:])
                        os.utime(file, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
                    scan.reset_mock()
                    self.reject(verify, self.root, BUILD, env)
                    self.assertIn(
                        self.app, [args[0] for args, _ in scan.call_args_list]
                    )
                    self.assertNotIn(
                        self.out, [args[0] for args, _ in scan.call_args_list]
                    )
        self.assertEqual(self.receipt.read_bytes(), original)

    def test_broken_receipt_does_not_start_directory_scans(self):
        self.publish()
        original = json.loads(self.receipt.read_bytes())
        with patch("desktop_receipt._inventory", wraps=_inventory) as scan:
            for record in (
                {},
                [],
                original | {"version": True},
                original | {"inputs": None},
                original | {"inputs": "f" * 63},
                original | {"outputs": "z" * 64},
                original | {"extra": SECRET},
            ):
                with self.subTest(fields=tuple(record)):
                    put(self.receipt, json.dumps(record))
                    self.reject(verify, self.root, BUILD, self.env)
            scan.assert_not_called()

    def test_matching_inputs_still_require_every_output_and_exact_receipt(self):
        self.publish()
        saved = self.receipt.read_bytes()
        with patch("desktop_receipt._inventory", wraps=_inventory) as scan:
            verify(self.root, BUILD, self.env)
            scan.assert_any_call(self.out, output=True)
            scan.reset_mock()
            put(self.out / "assets/app.js", "unexpected")
            self.reject(verify, self.root, BUILD, self.env)
            scan.assert_any_call(self.out, output=True)
        self.emit()
        self.receipt.write_bytes(saved + b"\n")
        self.reject(verify, self.root, BUILD, self.env)

    def test_inventories_config_tailwind_catalog_npm_public_and_drawing_inputs(self):
        self.publish()
        for name, text in self.inputs.items():
            with self.subTest(name=name):
                put(self.app / name, text + " ")
                self.reject(verify, self.root, BUILD, self.env)
                put(self.app / name, text)
        verify(self.root, BUILD, self.env)

    def test_guarded_preview_tracks_the_boundary_between_unit_tests_and_the_app(self):
        config = self.root / "scripts/quality/desktop.config.mjs"
        put(config, "export default {}")
        args = (
            BUILD[:3]
            + ("--config", "../../scripts/quality/desktop.config.mjs")
            + BUILD[3:]
        )
        isolated = (
            "src/hooks/usePrintActions.test.ts",
            "src/service/forms/proof.view.test.tsx",
            "src/station/station.browser.mjs",
        )
        dependencies = (
            "src/hooks/usePrintActions.ts",
            "src/hooks/print.test.ts.bak",
            "src/service/forms/proof.test.tsx.json",
            "src/service/forms/proof.Test.tsx",
            "src/station/station.mjs",
            "src/station/browser.mjs",
            "shared/example.test.ts",
        )
        for name in (*isolated, *dependencies):
            put(self.app / name, "entry")
        self.publish()
        put(self.app / isolated[0], "updated assertion")
        self.reject(verify, self.root, BUILD, self.env)
        attempt = begin_build(self.root, args, self.env)
        self.emit()
        finish_build(attempt, 0)
        for name in isolated:
            with self.subTest(name=name):
                file = self.app / name
                put(file, "another assertion")
                verify(self.root, args, self.env)
                renamed = file.with_name("extra.test.ts")
                file.rename(renamed)
                self.reject(verify, self.root, args, self.env)
                renamed.rename(file)
        for name in dependencies:
            with self.subTest(name=name):
                file = self.app / name
                put(file, "application change")
                self.reject(verify, self.root, args, self.env)
                put(file, "entry")
        new = self.app / "src/service/fresh.test.ts"
        put(new, "extra")
        self.reject(verify, self.root, args, self.env)
        new.unlink()
        verify(self.root, args, self.env)

    def test_guarded_build_can_reuse_assertion_edits_only(self):
        config = self.root / "scripts/quality/desktop.config.mjs"
        put(config, "export default {}")
        args = (
            BUILD[:3]
            + ("--config", "../../scripts/quality/desktop.config.mjs")
            + BUILD[3:]
        )
        cases = self.app / "tests/e2e/kanbanCases.ts"
        spec = self.app / "tests/e2e/example.spec.ts"
        fixture = self.app / "tests/e2e/sampleFixture.ts"
        nested = self.app / "tests/e2e/helpers/tableCases.ts"
        for file in (cases, fixture, nested):
            put(file, "initial")
        attempt = begin_build(self.root, args, self.env)
        self.emit()
        finish_build(attempt, 0)
        verify(self.root, args, self.env)
        for path in (cases, spec):
            put(path, "changed browser assertion")
            verify(self.root, args, self.env)
            path.unlink()
            self.reject(verify, self.root, args, self.env)
            put(path, "restored")
        new = self.app / "tests/e2e/extraCases.ts"
        put(new, "new case")
        self.reject(verify, self.root, args, self.env)
        new.unlink()
        for path in (
            config,
            fixture,
            nested,
            self.app / "src/index.css",
            self.app / "src/main.tsx",
            self.out / "assets/app.js",
        ):
            with self.subTest(path=path.name):
                original = path.read_bytes()
                put(path, "changed")
                self.reject(verify, self.root, args, self.env)
                path.write_bytes(original)
        verify(self.root, args, self.env)
        self.reject(verify, self.root, BUILD, self.env)
        config.unlink()
        self.reject(begin_build, self.root, args, self.env)

    def test_added_and_missing_files_on_either_side_require_a_rebuild(self):
        self.publish()
        for path in (
            self.app / "tests/new.ts",
            self.app / "public/new.svg",
            self.app / "node_modules/pdfjs-dist/cmaps/new.bcmap",
            self.out / "assets/stale.js",
        ):
            with self.subTest(added=path.name):
                put(path, "p-8")
                self.reject(verify, self.root, BUILD, self.env)
                path.unlink()
        for path in (
            self.app / "public/icon.svg",
            self.out / "index.html",
            self.out / "assets/app.js",
            self.out / "drawing-assets/wasm/a.wasm",
            self.preview,
        ):
            with self.subTest(missing=path.name):
                contents = path.read_bytes()
                path.unlink()
                self.reject(verify, self.root, BUILD, self.env)
                path.write_bytes(contents)
        verify(self.root, BUILD, self.env)

    def test_build_requires_detached_server_config(self):
        self.preview.unlink()
        self.reject(self.begin)

    def test_build_flags_and_vite_environment_are_part_of_the_receipt(self):
        self.publish()
        self.reject(verify, self.root, BUILD + ("--mode", "demo"), self.env)
        for change in (
            {"VITE_DESKTOP_THEME": "green"},
            {"VITE_NEW_FEATURE": "true"},
            {"NODE_ENV": "development"},
            {"NODE_OPTIONS": "--max-old-space-size=768"},
            {"GOMEMLIMIT": "216MiB"},
            {"GOGC": "32"},
            {"GOMAXPROCS": "1"},
            {"UV_THREADPOOL_SIZE": "1"},
        ):
            with self.subTest(change=change):
                self.reject(verify, self.root, BUILD, self.env | change)

    def test_changed_local_scanner_dependency_requires_a_new_desktop_build(self):
        # A developer can have a local, locked scanner package in apps/node_modules.
        # Node resolves it when the frontend package set is shared across worktrees.
        scanner = self.root / "apps/node_modules/jsqr/dist/jsQR.js"
        put(scanner.parent.parent / "package.json", '{"version":"1.4.0"}')
        put(scanner, "export default 1;")
        self.publish()
        put(scanner, "export default 2;")
        self.reject(verify, self.root, BUILD, self.env)
        self.publish()
        scanner.unlink()
        self.reject(verify, self.root, BUILD, self.env)

    def test_tutorial_recordings_are_separate_from_the_built_javascript(self):
        self.publish()
        put(self.out / "companion-guides/course-review.webm", "example recording")
        put(self.out / "companion-guides/course-review.jpg", "poster")
        verify(self.root, BUILD, self.env)
        put(self.out / "companion-guides/other.js", "unrelated")
        self.reject(verify, self.root, BUILD, self.env)

    def test_preview_does_not_credit_an_unrelated_script_for_a_missing_entry_point(
        self,
    ):
        attempt = self.begin()
        self.emit()
        (self.out / "assets/app.js").rename(self.out / "assets/older.js")
        self.reject(finish_build, attempt, 0)
        self.reject(verify, self.root, BUILD, self.env)

    def test_tailwind_visible_native_sources_and_html_styles_are_verified(self):
        self.publish()
        put(self.app / "src-tauri/target/cache/one", "generated")
        verify(self.root, BUILD, self.env)
        put(self.app / "src-tauri/src/example.rs", 'const LABEL: &str = "mt-32";')
        self.reject(verify, self.root, BUILD, self.env)
        attempt = self.begin()
        self.emit()
        with (self.out / "index.html").open("a", encoding="utf-8") as entry:
            entry.write('<link rel="stylesheet" href="/assets/removed.css">')
        self.reject(finish_build, attempt, 0)

    def test_changed_build_runtime_is_not_the_same_compiler(self):
        node = self.root / "tools/node.exe"
        put(node, "first")
        args = (str(node), *BUILD[1:])
        attempt = begin_build(self.root, args, self.env)
        self.emit()
        finish_build(attempt, 0)
        verify(self.root, args, self.env)
        put(node, "later")
        self.reject(verify, self.root, args, self.env)

    def test_sibling_capture_limits_are_desktop_vocabulary_inputs(self):
        self.publish()
        put(self.root / "apps/companion-capture/limits.mjs", "export const max = 1;")
        self.reject(verify, self.root, BUILD, self.env)

    def test_local_node_version_switch_invalidates_a_previous_or_running_build(self):
        one = self.root / "versions/one"
        two = self.root / "versions/two"
        node = self.root / "tools/nodejs"
        node.parent.mkdir()
        for version in (one, two):
            put(version / "node.exe", "same bytes")
        try:
            node.symlink_to(one, target_is_directory=True)
        except OSError as error:
            if getattr(error, "winerror", None) == 1314:
                self.skipTest("Windows symlink permission unavailable")
            raise
        args = (str(node / "node.exe"), *BUILD[1:])
        attempt = begin_build(self.root, args, self.env)
        self.emit()
        finish_build(attempt, 0)
        verify(self.root, args, self.env)
        node.unlink()
        node.symlink_to(two, target_is_directory=True)
        self.reject(verify, self.root, args, self.env)
        attempt = begin_build(self.root, args, self.env)
        self.emit()
        put(two / "node.exe", "changed mid-build")
        self.reject(finish_build, attempt, 0)
        self.reject(verify, self.root, args, self.env)

    def test_missing_corrupt_and_copied_receipts_are_rejected(self):
        self.emit()
        self.reject(verify, self.root, BUILD, self.env)
        self.publish()
        other = self.root.parent / "second-checkout"
        shutil.copytree(self.root, other)
        self.reject(verify, other, BUILD, self.env)
        put(self.receipt, "{")
        self.reject(verify, self.root, BUILD, self.env)

    def test_archive_keeps_recordings_and_stale_files_outside_the_verified_preview(
        self,
    ):
        self.publish()
        extra = {
            "assets/old-version-1.js": "build one",
            "assets/old-version-2.js": "build two",
            "companion-guides/first.webm": "lesson",
            "companion-guides/first.jpg": "poster",
            "developer-notes.txt": "keep me",
        }
        for name, data in extra.items():
            put(self.out / name, data)
        with patch("builtins.print") as messages:
            attempt = begin_build(self.root, BUILD, self.env, archive_previous=True)
        self.assertFalse(self.out.exists())
        self.assertFalse(self.receipt.exists())
        (backup,) = self.out.parent.glob("skills-web-previous-*/previous")
        self.assertIn(backup.parent.name, str(messages.call_args))
        self.assertNotIn(str(self.root), str(messages.call_args))
        self.emit()
        finish_build(attempt, 0)
        verify(self.root, BUILD, self.env)
        for name, data in extra.items():
            self.assertFalse((self.out / name).exists())
            self.assertEqual((backup / name).read_text(encoding="utf-8"), data)
        put(backup / "assets/app.js", "old build remains separate")
        verify(self.root, BUILD, self.env)
        put(self.out / "assets/new.js", "unexpected file in the actual preview")
        self.reject(verify, self.root, BUILD, self.env)

    def test_archive_is_opt_in_and_never_displaces_anything_before_validation(self):
        attempt = begin_build(self.root, BUILD, self.env, archive_previous=True)
        self.emit()
        finish_build(attempt, 0)
        keep = self.out / "assets/keep.js"
        put(keep, "before")
        self.publish()
        self.assertTrue(keep.is_file())
        (self.app / "src/main.tsx").unlink()
        with self.assertRaisesRegex(ValueError, REBUILD):
            begin_build(self.root, BUILD, self.env, archive_previous=True)
        self.assertTrue(keep.is_file())
        self.assertFalse(list(self.out.parent.glob("skills-web-previous-*")))

    def test_archive_restores_previous_files_without_reusing_failed_evidence(self):
        self.publish()
        keep = self.out / "companion-guides/unchanged.webm"
        put(keep, "old lesson")
        for mode in ("launch", "compiler", "incomplete", "publish"):
            with self.subTest(mode=mode):
                attempt = begin_build(self.root, BUILD, self.env, archive_previous=True)
                self.assertFalse(self.out.exists())
                if mode != "launch":
                    put(self.out / "assets/partial.js", mode)
                if mode == "publish":
                    self.emit()
                    with patch("os.replace", side_effect=OSError(SECRET)):
                        self.reject(finish_build, attempt, 0)
                elif mode == "incomplete":
                    self.reject(finish_build, attempt, 0)
                else:
                    finish_build(attempt, None if mode == "launch" else 17)
                self.assertFalse(self.receipt.exists())
                self.assertFalse((self.out / "assets/partial.js").exists())
                self.assertEqual(keep.read_text(encoding="utf-8"), "old lesson")
                self.assertTrue((self.out / "assets/app.js").is_file())
                self.reject(verify, self.root, BUILD, self.env)
        partials = self.out.parent.glob(
            "skills-web-previous-*/incomplete/assets/partial.js"
        )
        self.assertCountEqual(
            [p.read_text(encoding="utf-8") for p in partials],
            ["compiler", "incomplete", "publish"],
        )

    def test_archive_refuses_a_redirected_output_before_dispatch(self):
        self.publish()
        keep = self.out / "assets/app.js"
        unrelated = self.root.parent / "other"
        put(unrelated / "untouched", SECRET)
        link = self.out / "assets/link"
        try:
            link.symlink_to(unrelated, target_is_directory=True)
        except OSError as error:
            if getattr(error, "winerror", None) == 1314:
                self.skipTest("Windows symlink permission unavailable")
            raise
        with self.assertRaisesRegex(ValueError, REBUILD):
            begin_build(self.root, BUILD, self.env, archive_previous=True)
        self.assertTrue(keep.is_file())
        self.assertFalse(list(self.out.parent.glob("skills-web-previous-*")))
        self.assertEqual((unrelated / "untouched").read_text(encoding="utf-8"), SECRET)

    def test_start_invalidates_old_success_even_if_build_fails_or_is_interrupted(self):
        self.publish()
        attempt = self.begin()
        self.assertFalse(self.receipt.exists())
        self.reject(verify, self.root, BUILD, self.env)
        finish_build(attempt, 17)
        self.reject(verify, self.root, BUILD, self.env)

    def test_input_changed_during_build_cannot_be_certified(self):
        attempt = self.begin()
        self.emit()
        put(self.app / "src/main.tsx", "export default 'changed'")
        self.reject(finish_build, attempt, 0)
        self.assertFalse(self.receipt.exists())

    def test_missing_required_input_invalidates_previous_build_before_rebuild(self):
        for name in (
            "index.html",
            "tsconfig.catalog.json",
            "tsconfig.runtime.json",
            "tsconfig.tests.json",
            "package-lock.json",
            "node_modules/.package-lock.json",
        ):
            with self.subTest(name=name):
                self.publish()
                path = self.app / name
                path.unlink()
                self.reject(self.begin)
                self.assertFalse(self.receipt.exists())
                put(path, self.inputs[name])

    def test_only_the_detached_desktop_output_can_be_certified(self):
        put(self.app / "dist/index.html", "unrelated build")
        self.reject(begin_build, self.root, BUILD[:-1] + ("dist",), self.env)
        attempt = self.begin()
        put(self.out / "assets/app.js", "orphan")
        self.reject(finish_build, attempt, 0)
        self.assertFalse(self.receipt.exists())

    def test_interrupted_atomic_publication_leaves_no_usable_receipt(self):
        attempt = self.begin()
        self.emit()

        def interrupt(source, destination):
            self.assertEqual(Path(destination), self.receipt)
            self.assertEqual(Path(source).parent, self.receipt.parent)
            self.assertFalse(self.receipt.exists())
            json.loads(Path(source).read_bytes())
            raise OSError("simulated interrupted publication")

        with patch("os.replace", side_effect=interrupt) as replace:
            self.reject(finish_build, attempt, 0)
            replace.assert_called_once()
        self.assertFalse(self.receipt.exists())
        self.reject(verify, self.root, BUILD, self.env)

    def test_identical_bytes_behind_an_arbitrary_link_are_not_trusted(self):
        self.publish()
        for path in (
            self.app / "src/main.tsx",
            self.out / "assets/app.js",
            self.preview,
        ):
            with self.subTest(file=path.name):
                external = self.root.parent / path.name
                shutil.copyfile(path, external)
                alias = path.with_suffix(".link")
                try:
                    alias.symlink_to(external)
                except OSError as error:
                    if getattr(error, "winerror", None) == 1314:
                        self.skipTest("Windows symlink permission unavailable")
                    raise
                alias.replace(path)
                self.reject(verify, self.root, BUILD, self.env)
                path.unlink()
                external.rename(path)


if __name__ == "__main__":
    unittest.main()
