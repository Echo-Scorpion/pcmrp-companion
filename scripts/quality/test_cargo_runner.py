"""Exercise the serial gate and the exact pilot-client test adapter without building."""

import contextlib
import io
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
from subprocess import CompletedProcess
from unittest.mock import patch

import cargo_case
import serial_check
from test_cargo_case import CASE, COMMAND, NAME, OUTPUT, PATH, SOURCE


class PilotCargoEvidenceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.file = self.root / PATH
        self.file.parent.mkdir(parents=True)
        self.file.write_text(SOURCE, encoding="utf-8")
        self.report = self.root / "tmp/checks/sample/results.xml"
        self.enterContext(patch("serial_check.ROOT", self.root))
        self.enterContext(contextlib.redirect_stdout(io.StringIO()))
        self.enterContext(contextlib.redirect_stderr(io.StringIO()))
        self.enterContext(
            patch("serial_check.tempfile.gettempdir", return_value=temp.name)
        )
        self.enterContext(
            patch("serial_check.windows_memory", return_value=(4096, 4096))
        )
        self.enterContext(patch("serial_check.shutil.which", return_value=None))
        self.launch = self.enterContext(patch("subprocess.run"))
        self.launch.return_value = CompletedProcess(COMMAND, 0, stdout=OUTPUT)

    def call(self, *tests):
        with patch.object(sys, "argv", ["gate", "rust", *tests, "--results", "sample"]):
            return serial_check.main()

    def test_only_a_single_complete_rust_name_can_create_a_report_area(self):
        for args in ((), (NAME,), (CASE, CASE), ("a.rs::test",), ("a::1",)):
            with self.subTest(args=args), self.assertRaises(SystemExit):
                self.call(*args)
            self.assertFalse(self.report.parent.exists())
        self.launch.assert_not_called()
        self.assertEqual(self.call(CASE), 0)
        self.assertEqual(
            self.launch.call_args.args[0][1:],
            ["-B", "scripts/quality/cargo_case.py", CASE, "--report", str(self.report)],
        )
        self.assertEqual(self.launch.call_args.kwargs["cwd"], self.root)
        self.assertEqual(
            self.launch.call_args.kwargs["env"]["CARGO_NET_OFFLINE"], "true"
        )
        self.assertTrue(self.report.parent.is_dir())
        with self.assertRaises(SystemExit):
            self.call(CASE)
        self.launch.assert_called_once()

    def test_actual_command_and_fresh_report_only_for_the_exact_test(self):
        self.report.parent.mkdir(parents=True)
        self.assertEqual(cargo_case.run_case(CASE, self.report), 0)
        self.assertEqual(self.launch.call_args.args[0], COMMAND)
        self.assertEqual(
            self.launch.call_args.kwargs["cwd"], self.root / "crates/pilot-client"
        )
        case = ET.parse(self.report).find("testcase")
        self.assertEqual((case.get("file"), case.get("name")), (PATH, NAME))
        with self.assertRaises(FileExistsError):
            cargo_case.run_case(CASE, self.report)
        self.launch.assert_called_once()

    def test_failed_or_mismatched_cargo_result_never_writes(self):
        self.report.parent.mkdir(parents=True)
        self.launch.return_value = CompletedProcess(COMMAND, 101, stdout=OUTPUT)
        self.assertEqual(cargo_case.run_case(CASE, self.report), 101)
        self.assertFalse(self.report.exists())
        self.launch.return_value = CompletedProcess(
            COMMAND, 0, stdout="running 0 tests"
        )
        with self.assertRaises(ValueError):
            cargo_case.run_case(CASE, self.report)
        self.assertFalse(self.report.exists())

    def test_changed_or_unrelated_test_and_wrong_destination_are_rejected(self):
        self.report.parent.mkdir(parents=True)
        with self.assertRaises(ValueError):
            cargo_case.run_case(CASE, self.root / "results.xml")
        with self.assertRaises(ValueError):
            cargo_case.run_case("library::tests::missing", self.report)
        self.launch.assert_not_called()

        def edit(*args, **kwargs):
            self.file.write_text(SOURCE + "// edited", encoding="utf-8")
            return CompletedProcess(COMMAND, 0, stdout=OUTPUT)

        self.launch.side_effect = edit
        with self.assertRaises(ValueError):
            cargo_case.run_case(CASE, self.report)
        self.assertFalse(self.report.exists())
