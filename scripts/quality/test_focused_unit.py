"""One small Vitest group, with the same selection and evidence rules as a normal run."""

import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import serial_check


class FocusedTests(unittest.TestCase):
    def setUp(self):
        # Use the same canonical base as the checkout, even with an 8.3 TEMP alias.
        base = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.app = base / "apps/aerial-book-builder"
        self.cases = [f"src/group/test{n}.test.ts" for n in range(6)]
        self.cases[-1] += "x"
        for name in self.cases:
            file = self.app / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text("export {};", encoding="utf-8")
        self.out = base / "tmp/checks/example"
        self.enterContext(patch("serial_check.ROOT", base))
        self.enterContext(patch("serial_check.FRONTEND", self.app))
        self.enterContext(
            patch("serial_check.tempfile.gettempdir", return_value=str(base))
        )
        self.enterContext(patch("sys.stdout", new_callable=io.StringIO))
        self.err = self.enterContext(patch("sys.stderr", new_callable=io.StringIO))
        self.normal = self.enterContext(patch("serial_check.subprocess.run"))
        self.memory = self.enterContext(
            patch("serial_check.windows_memory", return_value=(448, 1152))
        )
        self.launch = self.enterContext(
            patch("serial_check.run_focused", return_value=17, create=True)
        )

    def invoke(self, *files, preset="unit", extra=(), result=True):
        args = ["run", preset, *files, "--focused", *extra]
        if result:
            args += ["--results", "example"]
        with patch.object(sys, "argv", args):
            return serial_check.main()

    def test_focused_never_weakens_a_normal_gate(self):
        self.assertFalse(serial_check.budget("compact", 448, 1663))
        self.assertFalse(serial_check.budget("standard", 639, 1600))
        self.assertFalse(serial_check.budget("focused", 447, 1152))
        self.assertFalse(serial_check.budget("focused", 448, 1151))
        self.assertTrue(serial_check.budget("focused", 448, 1152))
        env = serial_check.child_environment()
        self.assertEqual(serial_check.compact_job("unit", env), "compact")
        self.assertIn("max-old-space-size=832", env["NODE_OPTIONS"])

    def test_all_six_paths_and_every_result_checker_are_kept(self):
        with patch.dict(os.environ, NODE_OPTIONS="original"):
            self.assertEqual(self.invoke(*self.cases), 17)
            self.assertEqual(os.environ["NODE_OPTIONS"], "original")
        self.normal.assert_not_called()
        self.launch.assert_called_once()
        argv = self.launch.call_args.args[0]
        for name in self.cases:
            self.assertIn(name, argv)
        self.assertIn("--maxWorkers=1", argv)
        self.assertIn("--no-file-parallelism", argv)
        self.assertIn("--reporter=junit", argv)
        self.assertIn(f"--outputFile.junit={self.out / 'vitest.xml'}", argv)
        options = self.launch.call_args.kwargs
        self.assertEqual(options["cwd"], self.app)
        self.assertEqual(
            options["flags"],
            subprocess.BELOW_NORMAL_PRIORITY_CLASS if os.name == "nt" else 0,
        )
        env = options["env"]
        self.assertIn("max-old-space-size=256", env["NODE_OPTIONS"])
        self.assertEqual(env["GOMAXPROCS"], "1")
        self.assertEqual(env["UV_THREADPOOL_SIZE"], "1")
        self.assertFalse((self.out / "results.xml").exists())

    def test_declines_ambiguous_filters_options_and_duplicates_before_reserving_output(
        self,
    ):
        name = self.cases[0]
        for items in [
            [],
            [name, name],
            [name, name.upper()],
            [name, "./" + name],
            ["src//group/test0.test.ts"],
            ["src/./group/test0.test.ts"],
            ["x.test.ts"],
            ["src/group"],
            ["test0"],
            ["src/group/not-real.test.ts"],
            ["../" + name],
            ["src/group/test0.test.ts::different"],
            [*self.cases, "src/group/seven.test.ts"],
        ]:
            with self.subTest(items=items), self.assertRaises(SystemExit):
                self.invoke(*items)
        for extra in [
            ("--compact",),
            ("--reuse",),
            ("--match", "dropdown"),
            ("--low-peak",),
        ]:
            with self.subTest(extra=extra), self.assertRaises(SystemExit):
                self.invoke(name, extra=extra)
        with self.assertRaises(SystemExit):
            self.invoke(name, result=False)
        for preset in ["browser", "build", "rust", "python", "pure"]:
            with self.subTest(preset=preset), self.assertRaises(SystemExit):
                self.invoke(name, preset=preset)
        self.launch.assert_not_called()
        self.normal.assert_not_called()
        self.assertFalse(self.out.exists())

    def test_busy_or_unknown_capacity_never_starts_a_child(self):
        for memory in (None, (447, 3000), (3000, 1151)):
            with self.subTest(memory=memory):
                self.memory.return_value = memory
                self.assertEqual(self.invoke(self.cases[0]), 75)
        self.memory.return_value = (3000, 3000)
        with patch("serial_check.reserve", side_effect=serial_check.Busy("held")):
            self.assertEqual(self.invoke(self.cases[0]), 75)
        self.launch.assert_not_called()
        self.normal.assert_not_called()
        self.assertFalse(self.out.exists())

    def test_hard_link_does_not_enter_the_cheap_selection(self):
        name = self.cases[0]
        (self.app / "copy.test.ts").hardlink_to(self.app / name)
        with self.assertRaises(SystemExit):
            self.invoke(name)
        self.normal.assert_not_called()
        self.launch.assert_not_called()
        self.assertFalse(self.out.exists())

    def test_setup_failure_never_retries_unrestricted_or_publishes_results(self):
        self.launch.side_effect = OSError("job assignment refused")
        with self.assertRaisesRegex(OSError, "assignment refused"):
            self.invoke(self.cases[0])
        self.normal.assert_not_called()
        self.assertFalse((self.out / "results.xml").exists())

    def test_zero_exit_still_requires_evidence_for_only_the_requested_files(self):
        self.launch.return_value = 0
        with self.assertRaises(SystemExit):
            self.invoke(self.cases[0])
        self.launch.assert_called_once()
        self.assertIn("Invalid or incomplete unit test report", self.err.getvalue())
        self.assertFalse((self.out / "results.xml").exists())
        self.normal.assert_not_called()

    def test_valid_report_is_published_only_after_a_successful_child(self):
        name = self.cases[0]

        def write(command, **options):
            self.assertIn(name, command)
            self.assertFalse((self.out / "results.xml").exists())
            (self.out / "vitest.xml").write_text(
                '<testsuites tests="1" errors="0" failures="0">'
                f'<testsuite name="{name}" tests="1" errors="0" failures="0" skipped="0">'
                f'<testcase name="small" classname="{name}"/></testsuite></testsuites>',
                encoding="utf-8",
            )
            return 0

        self.launch.side_effect = write
        self.assertEqual(self.invoke(name), 0)
        self.assertTrue((self.out / "results.xml").is_file())
        self.normal.assert_not_called()


class WorkerTests(unittest.TestCase):
    def test_native_console_preserves_diagnostics_even_when_the_check_mark_is_unavailable(
        self,
    ):
        from focused_unit import _line

        for encoding, expected in [("utf-8", "✓"), ("cp1252", r"\u2713")]:
            stream = io.BytesIO()
            with (
                io.TextIOWrapper(stream, encoding=encoding) as output,
                patch("sys.stdout", output),
            ):
                _line("✓ 21 assertions\n")
                self.assertEqual(
                    stream.getvalue().decode(encoding).strip(),
                    f"{expected} 21 assertions",
                )

    def test_refused_assignment_never_reaches_command(self):
        import focused_unit

        with (
            patch("focused_unit._read"),
            patch("focused_unit._close") as close,
            patch("focused_unit._function") as api,
            patch("focused_unit.subprocess.call") as call,
        ):
            api.return_value.side_effect = OSError("assignment denied")
            with self.assertRaisesRegex(OSError, "assignment denied"):
                focused_unit._worker(4, ["node"])
            close.assert_called_once_with(4)
            call.assert_not_called()

    @unittest.skipUnless(os.name == "nt", "Windows aggregate memory cap")
    def test_real_worker_contains_the_test_process_and_reports_its_peak(self):
        import focused_unit

        # This isolated process has no copy of the job handle. Windows must
        # still enforce the memory cap on it and account for its allocation.
        snippet = (
            "import sys, ctypes as c; from ctypes import wintypes as w;"
            "active=w.BOOL();"
            "k=c.windll.kernel32;"
            "here=k.GetCurrentProcess;here.restype=w.HANDLE;"
            "ok=k.IsProcessInJob(w.HANDLE(here()),None,c.byref(active));"
            "data=bytearray(8*1024*1024);"
            "print('Synthetic worker output');"
            "sys.exit(0 if ok and active else 3)"
        )
        with (
            tempfile.TemporaryDirectory() as temp,
            patch("sys.stdout", new_callable=io.StringIO) as output,
        ):
            code = focused_unit.run(
                [sys.executable, "-I", "-S", "-B", "-c", snippet],
                cwd=Path(temp),
                env=serial_check.child_environment(),
                flags=subprocess.BELOW_NORMAL_PRIORITY_CLASS,
            )
        self.assertEqual(code, 0)
        self.assertIn("Synthetic worker output", output.getvalue())
        self.assertIn("MiB of 576 MiB", output.getvalue())
