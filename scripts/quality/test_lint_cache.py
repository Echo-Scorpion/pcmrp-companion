"""The fast local lint path may reuse file results, never a previous exit code."""

import hashlib
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import lint_cache
import serial_check

APP = Path(__file__).resolve().parents[2] / "apps/aerial-book-builder"


class LocalLintTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.app = self.root / "apps/aerial-book-builder"
        modules = self.app / "node_modules"
        plugin = modules / "eslint-plugin-react-hooks"
        plugin.mkdir(parents=True)
        (self.app / "src").mkdir()
        self.plugin = plugin / "index.js"
        self.config = self.app / "eslint.config.js"
        self.node = self.root / "node.exe"
        self.node.write_bytes(b"test-node")
        self.file = self.app / "src/main.tsx"
        self.file.write_text("const label = 1;")
        self.config.write_bytes((APP / "eslint.config.js").read_bytes())
        self.plugin.write_text("module.exports = 1;")
        for path in (
            "package-lock.json",
            "package.json",
            "node_modules/.package-lock.json",
        ):
            (self.app / path).write_text("{}")
        self.scratch = self.root / "tmp/lint-cache"
        self.command = [str(self.node), "node_modules/eslint/bin/eslint.js", "."]
        self.env = {"NODE_ENV": "development"}
        self.calls = []
        self.write = b"initial"
        self.exit_code = 0
        self.during = lambda: None

    def invoke(self, args, **kwargs):
        self.assertEqual(Path(kwargs["cwd"]), self.app)
        self.assertEqual(args[:3], self.command)
        if args == self.command:
            self.calls.append(None)
        else:
            self.assertIn("--cache", args)
            self.assertEqual(args[args.index("--cache-strategy") + 1], "content")
            path = Path(args[args.index("--cache-location") + 1])
            self.assertEqual(path.parent.resolve(), self.scratch.resolve())
            self.calls.append(path.read_bytes() if path.exists() else b"")
            path.write_bytes(self.write)
        self.during()
        return subprocess.CompletedProcess(args, self.exit_code)

    def check(self):
        with patch("subprocess.run", side_effect=self.invoke):
            return serial_check.run_lint_cached(
                self.root, self.app, self.command, self.env, 0
            )

    def test_default_is_unchanged_and_cache_requires_the_full_local_compact_job(self):
        with (
            patch.object(serial_check, "ROOT", self.root),
            patch.object(serial_check, "FRONTEND", self.app),
            patch.object(
                serial_check.tempfile, "gettempdir", return_value=str(self.root)
            ),
            patch.object(
                serial_check, "windows_memory", return_value=(4000, 6000)
            ) as free,
            patch("shutil.which", return_value=str(self.node)),
            patch("subprocess.run", side_effect=self.invoke),
            patch.dict(os.environ, {}, clear=True),
            patch("sys.stdout"),
            patch("sys.stderr"),
        ):
            with patch.object(sys, "argv", ["run", "lint", "--compact"]):
                self.assertEqual(serial_check.main(), 0)
                self.assertEqual(self.calls, [None])
            for flags in (
                ["build", "--compact"],
                ["lint"],
                ["lint", "src", "--compact"],
            ):
                with (
                    self.subTest(flags=flags),
                    patch.object(sys, "argv", ["run", *flags, "--lint-cache"]),
                ):
                    with self.assertRaises(SystemExit):
                        serial_check.main()
            with patch.object(
                sys, "argv", ["run", "lint", "--compact", "--lint-cache"]
            ):
                free.return_value = (100, 900)
                self.assertEqual(serial_check.main(), 75)
                self.assertFalse(self.scratch.exists())
                free.return_value = (4000, 6000)
                self.assertEqual(serial_check.main(), 0)
                self.assertEqual(self.calls, [None, b""])

    def test_reuses_content_cache_but_always_asks_eslint_to_lint_the_entire_selection(
        self,
    ):
        self.assertEqual(self.check(), 0)
        stamp = self.file.stat()
        self.file.write_text("const label = 2;")
        os.utime(self.file, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        extra = self.file.with_name("other.ts")
        extra.write_text("export const other = 3;")
        self.assertEqual(self.check(), 0)
        extra.unlink()
        self.assertEqual(self.check(), 0)
        self.assertEqual(self.calls, [b"", b"initial", b"initial"])

    def test_same_path_changed_tools_cannot_seed_reuse(self):
        self.check()
        for path in (
            self.plugin,
            self.node,
            self.app / "package.json",
            self.app / "package-lock.json",
            self.app / "node_modules/.package-lock.json",
        ):
            stamp = path.stat()
            data = path.read_bytes()
            path.write_bytes(data[:-1] + b" ")
            os.utime(path, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
            with self.subTest(path=path):
                self.assertEqual(self.check(), 0)
                self.assertEqual(self.calls[-1], b"")
        self.env["NODE_ENV"] = "test"
        self.check()
        self.assertEqual(self.calls[-1], b"")

    def test_file_inventory_matches_serial_content_including_partial_batches(self):
        data = self.root / "inputs"
        data.mkdir()
        for count in (0, 1, 15, 16, 17, 34):
            with self.subTest(count=count):
                expected = hashlib.sha256()
                for number in range(count):
                    name = f"{number:03}.ts"
                    content = f"export const item = {number};".encode()
                    (data / name).write_bytes(content)
                    expected.update(
                        name.encode() + b"\0" + hashlib.sha256(content).digest()
                    )
                check = hashlib.sha256()
                lint_cache._inventory(data, check)
                self.assertEqual(check.digest(), expected.digest())

    def test_unreviewed_rules_ci_and_unsafe_locations_use_regular_lint(self):
        original = self.config.read_bytes()
        self.config.write_bytes(original + b"// new plugin")
        self.assertEqual(self.check(), 0)
        self.config.write_bytes(original)
        self.env["CI"] = "true"
        self.assertEqual(self.check(), 0)
        del self.env["CI"]
        self.assertFalse(self.scratch.exists())
        self.scratch.parent.mkdir()
        self.scratch.write_bytes(b"keep")
        self.assertEqual(self.check(), 0)
        self.assertEqual(self.scratch.read_bytes(), b"keep")
        self.assertEqual(self.calls, [None, None, None])

    def test_dependency_links_do_not_expand_input_discovery(self):
        normal = self.app / "node_modules"
        moved = self.root / "unexpected-tools"
        normal.rename(moved)
        try:
            normal.symlink_to(moved, target_is_directory=True)
        except OSError:
            self.skipTest("This account cannot create a directory link")
        self.assertEqual(self.check(), 0)
        self.assertEqual(self.calls, [None])
        self.assertFalse(self.scratch.exists())

    def test_same_size_transitive_tool_and_nested_package_changes_invalidate_reuse(
        self,
    ):
        path = self.plugin.parent / "node_modules/parser/lib"
        path.mkdir(parents=True)
        dep = path / "helper.cjs"
        dep.write_bytes(b"first")
        self.check()
        stamp = dep.stat()
        dep.write_bytes(b"other")
        os.utime(dep, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        self.check()
        self.check()
        dep.unlink()
        self.check()
        self.assertEqual(self.calls, [b"", b"", b"initial", b""])

    def test_redirected_parent_is_never_used(self):
        outside = self.root / "elsewhere"
        outside.mkdir()
        try:
            self.scratch.parent.symlink_to(outside, target_is_directory=True)
        except OSError:
            self.skipTest("This account cannot create a directory link")
        self.assertEqual(self.check(), 0)
        self.assertEqual(self.calls, [None])
        self.assertEqual(list(outside.iterdir()), [])

    def test_external_module_search_path_requires_ordinary_lint(self):
        self.env["NODE_PATH"] = str(self.root / "other-tools")
        self.assertEqual(self.check(), 0)
        self.assertEqual(self.calls, [None])
        self.assertFalse(self.scratch.exists())

    def test_cleanup_failure_preserves_error_status_and_interruption(self):
        self.check()
        self.exit_code = 1
        with (
            patch.object(Path, "unlink", side_effect=PermissionError("in use")),
            patch("sys.stderr") as error,
        ):
            self.assertEqual(self.check(), 1)

            def interrupt():
                raise KeyboardInterrupt

            self.during = interrupt
            with self.assertRaises(KeyboardInterrupt):
                self.check()
            self.assertIn("temporary", str(error.write.call_args_list).lower())
        self.assertEqual(self.calls, [b"", b"initial", b"initial"])

    def test_failures_and_interruptions_keep_the_previous_good_result(self):
        self.check()
        self.write = b"do not keep"
        for code in (1, 2, 75):
            self.exit_code = code
            self.assertEqual(self.check(), code)
        self.exit_code = 0

        def stop():
            raise KeyboardInterrupt

        self.during = stop
        with self.assertRaises(KeyboardInterrupt):
            self.check()
        self.during = lambda: None
        self.assertEqual(self.check(), 0)
        self.assertEqual(self.calls[1:], [b"initial"] * 5)
        self.assertEqual(len(list(self.scratch.iterdir())), 1)

    def test_edits_during_a_successful_run_are_never_published(self):
        self.check()
        self.write = b"racing result"
        for target in (self.file, self.plugin):
            self.during = lambda: target.write_text("changed during lint")
            self.assertEqual(self.check(), 75)
        self.during = lambda: None
        self.assertEqual(self.check(), 0)
        self.assertNotIn(b"racing result", self.calls)

    def test_corrupt_cache_is_never_passed_to_the_linter(self):
        self.check()
        (cache,) = self.scratch.iterdir()
        cache.write_bytes(cache.read_bytes()[:-1] + b"!")
        self.assertEqual(self.check(), 0)
        self.assertEqual(self.calls, [b"", b""])
