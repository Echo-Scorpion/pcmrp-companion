"""A passing neighbor cannot hide a file omitted from a targeted Vitest run."""

import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from xml.etree.ElementTree import Element, SubElement, tostring

from serial_check import main


PLAIN = "src/stock.test.ts"
VIEW = "src/desk/Review.test.tsx"


def fixture(*selections):
    suites = Element("testsuites", tests=str(len(selections)), failures="0", errors="0")
    for name, state in selections:
        suite = SubElement(
            suites,
            "testsuite",
            name=name,
            tests="1",
            failures="0",
            errors="0",
            skipped=str(int(state == "skipped")),
        )
        case = SubElement(suite, "testcase", classname=name, name="review")
        if state:
            SubElement(case, state)
    return tostring(suites, encoding="unicode")


class TestUnitSelection(unittest.TestCase):
    def invoke(self, report, selected=(PLAIN, VIEW), rc=0, expect_error=False):
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch("serial_check.ROOT", Path(tmp)),
            patch("serial_check.tempfile.gettempdir", return_value=tmp),
            patch("serial_check.windows_memory", return_value=(4096, 4096)),
            patch("serial_check.subprocess.run") as child,
            patch.object(
                sys,
                "argv",
                ["check", "unit", *selected, "--compact", "--results", "group"],
            ),
            patch("sys.stdout"),
            patch("sys.stderr", new_callable=io.StringIO) as error,
        ):
            area = Path(tmp) / "tmp/checks/group"

            def simulate(command, **kwargs):
                self.assertIn("--maxWorkers=1", command)
                self.assertIn("--no-file-parallelism", command)
                paths = [
                    arg.split("=", 1)[1]
                    for arg in command
                    if arg.startswith("--outputFile.junit=")
                ]
                self.assertEqual(len(paths), 1)
                self.assertEqual(Path(paths[0]).parent, area)
                if report is not None:
                    Path(paths[0]).write_text(report, encoding="utf-8")
                return subprocess.CompletedProcess(command, rc)

            child.side_effect = simulate
            if expect_error:
                with self.assertRaises(SystemExit) as exc:
                    main()
                self.assertEqual(exc.exception.code, 2)
                self.assertNotIn("private-label", error.getvalue())
                self.assertIn("unit", error.getvalue().lower())
            else:
                self.assertEqual(main(), rc)
            child.assert_called_once()
            published = area / "results.xml"
            if expect_error or rc:
                self.assertFalse(published.exists())
            else:
                self.assertEqual(published.read_text(encoding="utf-8"), report)

    def test_accepts_each_requested_file_once_and_preserves_partial_filters(self):
        self.invoke(fixture((VIEW, ""), (PLAIN, "")))
        self.invoke(
            fixture((VIEW.replace("/", "\\"), ""), (PLAIN, "")), (VIEW, "stock")
        )
        self.invoke(fixture((PLAIN, "")), ("stock",))
        self.invoke(fixture((PLAIN, "")), ())

    def test_never_credits_an_omitted_or_unexecuted_file(self):
        complete = fixture((PLAIN, ""), (VIEW, ""))
        for label, report in {
            "missing": fixture((PLAIN, "")),
            "wrong folder": fixture((PLAIN, ""), ("src/other/Review.test.tsx", "")),
            "wrong class": complete.replace(
                'classname="' + VIEW, 'classname="' + PLAIN
            ),
            "unrequested file": fixture(
                (PLAIN, ""), (VIEW, ""), ("src/extra.test.ts", "")
            ),
            "inconsistent total": complete.replace('tests="2"', 'tests="3"'),
            "declared errors": complete.replace('errors="0"', 'errors="1"', 1),
            "contains doctype": "<!DOCTYPE testsuites>" + complete,
            "duplicate": fixture((PLAIN, ""), (VIEW, ""), (VIEW, "")),
            "skipped": fixture((PLAIN, ""), (VIEW, "skipped")),
            "failed": fixture((PLAIN, ""), (VIEW, "failure")),
            "error": fixture((PLAIN, ""), (VIEW, "error")),
            "partial": complete.replace('tests="1"', 'tests="2"'),
            "empty": complete.replace(
                '<testcase classname="' + VIEW + '" name="review" />', ""
            ),
            "malformed": "<testsuites>private-label",
            "missing report": None,
        }.items():
            with self.subTest(label=label):
                self.invoke(report, expect_error=True)

    def test_a_mixed_filter_still_needs_each_exact_path(self):
        self.invoke(fixture((PLAIN, "")), ("stock", VIEW), expect_error=True)

    def test_a_failed_child_keeps_its_exit_code_and_cannot_publish_results(self):
        self.invoke(fixture((PLAIN, ""), (VIEW, "")), rc=23)


if __name__ == "__main__":
    unittest.main()
