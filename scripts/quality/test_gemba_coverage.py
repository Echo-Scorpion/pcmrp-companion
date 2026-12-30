"""A missing capability, example or evidence link cannot silently disappear from the review."""

import unittest

from check_gemba_coverage import REGISTER, assess


class CoverageTests(unittest.TestCase):
    def setUp(self):
        self.text = REGISTER.read_text(encoding="utf-8")
        self.row = next(
            line for line in self.text.splitlines() if line.startswith("| 01.01 |")
        )

    def test_source_and_demonstration_entries_are_retained(self):
        self.assertEqual(sum(assess(self.text).values()), 177)
        for key in ("01.01", "18.01", "X20", "X38", "X40", "X41", "X42", "X43"):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "entries"):
                assess(self.text.replace("| " + key + " |", "| 01.02 |", 1))

    def test_verification_needs_a_run_result_and_a_link(self):
        _, code, action, _state, _detail, link, _ = self.row.split("|")
        for status, detail, evidence in [
            ("Ready", "assumed", link),
            ("Verified", "implemented", link),
            ("External", "claimed", link),
            ("Check", "run tests", " [Local](../../outside.none) "),
        ]:
            with self.subTest(status=status), self.assertRaises(ValueError):
                assess(
                    self.text.replace(
                        self.row, f"|{code}|{action}| {status} | {detail} |{evidence}|"
                    )
                )

    def test_any_open_behavior_stops_readiness(self):
        open_row = self.row.split("|")
        open_row[3] = " Partial "
        self.assertRaisesRegex(
            ValueError,
            "open workflows",
            assess,
            self.text.replace(self.row, "|".join(open_row)),
            ready=True,
        )

    def test_placeholder_results_never_unlock_a_complete_register(self):
        # Only the observations are changed. All the original source links
        # remain valid, so a check of paths or the status count would pass.
        rows = []
        for line in self.text.splitlines():
            if any(f"| {state} |" in line for state in ("Check", "Partial", "Missing")):
                fields = line.split("|")
                fields[3:5] = [
                    " Verified ",
                    " Pass 0.1.61 · fe551767 · Verified the full isolated practice example. ",
                ]
                line = "|".join(fields)
            rows.append(line)
        complete = "\n".join(rows)
        # Find the row in the completed fixture. The source register may
        # legitimately start with Check when a new release has no reports.
        completed_row = next(line for line in rows if line.startswith("| 01.01 |"))
        self.assertIn("| Verified |", completed_row)
        for outcome in (
            "Pass 0.1.60 · 0000000 · Pending validation on this build",
            "Pass 0.1.60 · fe551767 · Confirmed the operator could reopen the saved result.",
            "Pass 0.1.61 · 00000000 · Confirmed the operator could reopen the saved result.",
            "Pass 0.1.61 · fe551767 · Pending validation on this build",
        ):
            fields = completed_row.split("|")
            fields[4] = f" {outcome} "
            with (
                self.subTest(outcome=outcome),
                self.assertRaisesRegex(ValueError, "01.01"),
            ):
                assess(complete.replace(completed_row, "|".join(fields)), ready=True)

    def test_a_pass_needs_the_exact_declared_test_and_its_result(self):
        import tempfile
        from pathlib import Path
        from check_gemba_coverage import verify_reports

        root = "scripts/quality/test_gemba_coverage.py"
        case = "test_source_and_demonstration_entries_are_retained"
        checks = [{"steps": ["01.01"], "test": root, "case": case}]
        with tempfile.TemporaryDirectory() as home:
            log = Path(home) / "results.xml"
            prefix = f'<testsuite><testcase file="{root}" name="{case}">'
            correct = prefix + "</testcase></testsuite>"
            for result in (
                "<testsuite/>",
                correct.replace(root, "elsewhere/test_gemba_coverage.py"),
                correct.replace(case, "another_case"),
                correct.replace("</testcase>", "<skipped/></testcase>"),
                correct.replace("</testcase>", "<failure/></testcase>"),
            ):
                log.write_text(result, encoding="utf8")
                with (
                    self.subTest(result=result),
                    self.assertRaisesRegex(ValueError, "01.01"),
                ):
                    verify_reports({"01.01"}, checks, [log])
            log.write_text(correct, encoding="utf8")
            verify_reports({"01.01"}, checks, [log])
            for bad in (
                [],
                checks * 2,
                [dict(checks[0], steps=["10.03"])],
                [dict(checks[0], case="missing_case")],
            ):
                with self.assertRaises(ValueError):
                    verify_reports({"01.01"}, bad, [log])
            with self.assertRaises(ValueError):
                verify_reports({"01.01"}, checks, [])
            second = Path(home) / "conflict.xml"
            second.write_text(
                correct.replace("</testcase>", "<failure/></testcase>"), encoding="utf8"
            )
            with self.assertRaisesRegex(ValueError, "01.01"):
                verify_reports({"01.01"}, checks, [log, second])

    def test_prior_success_needs_the_same_software_and_matching_report(self):
        import tempfile
        from pathlib import Path
        from workflow_run import capture, verify

        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            identity = ["a" * 64]

            def snapshot():
                return identity[0]

            reports = []
            for name in ("shop", "cards"):
                report = base / f"{name}.xml"
                with capture(report, snapshot):
                    report.write_text("<testsuite/>", encoding="utf-8")
                reports.append(report)
            verify(reports, snapshot)
            with self.assertRaises(ValueError):
                with capture(reports[0], snapshot):
                    self.fail("An existing result must never become a fresh one")
            identity[0] = "b" * 64
            current = base / "updated.xml"
            with capture(current, snapshot):
                current.write_text("<testsuite/>", encoding="utf-8")
            verify([current], snapshot)
            for selection in (reports, reports + [current]):
                with self.assertRaises(ValueError):
                    verify(selection, snapshot)
            current.write_text("<testsuite tests='40'/>", encoding="utf-8")
            with self.assertRaises(ValueError):
                verify([current], snapshot)
            identity[0] = "a" * 64
            verify(reports, snapshot)
            with self.assertRaises(ValueError):
                verify([reports[0], reports[0]], snapshot)

    def test_a_changed_candidate_or_interrupted_test_has_no_completion_receipt(self):
        import tempfile
        from pathlib import Path
        from workflow_run import capture, verify

        with tempfile.TemporaryDirectory() as temp:
            identity = ["a" * 64]

            def snapshot():
                return identity[0]

            for mode in ("interrupted", "changed", "missing"):
                path = Path(temp) / f"{mode}.xml"
                identity[0] = "a" * 64
                with (
                    self.subTest(mode=mode),
                    self.assertRaises((RuntimeError, ValueError)),
                ):
                    with capture(path, snapshot):
                        if mode != "missing":
                            path.write_text("<testsuite/>", encoding="utf-8")
                        if mode == "interrupted":
                            raise RuntimeError("aborted")
                        if mode == "changed":
                            identity[0] = "b" * 64
                with self.assertRaises(ValueError):
                    verify([path], snapshot)

    def test_doc_only_results_survive_but_dirty_sources_and_new_tests_do_not(self):
        from unittest.mock import patch
        from workflow_run import candidate

        app = b"040000 tree 123\tapps"
        doc = b"040000 tree 123\tdocs"
        output = {"rev-parse": b"123", "diff": b"", "ls-files": b""}

        def git(args, **_kwargs):
            if args[2] == "ls-tree":
                return app + b"\0" + doc + b"\0"
            return output[args[2]]

        with patch("subprocess.check_output", side_effect=git):
            before = candidate()
            doc = b"040000 tree 456\tdocs"
            output["rev-parse"] = b"456"
            self.assertEqual(before, candidate())
            for tool, path in (
                ("diff", b"python/book_builder/service/lean.py"),
                ("ls-files", b"apps/src/test.ts"),
            ):
                output[tool] = path + b"\0"
                with self.subTest(tool=tool), self.assertRaises(ValueError):
                    candidate()
                output[tool] = b""
            app = b"040000 tree 789\tapps"
            self.assertNotEqual(before, candidate())

    def test_only_a_unique_recorded_ancestor_can_support_a_result(self):
        from check_gemba_coverage import verify_revisions

        registrations = {"X43": "abcdef01"}
        commit = "abcdef01" + "0" * 32
        verify_revisions(registrations, [commit])
        for commits in ([], ["abcdef11" + "0" * 32], [commit, "abcdef01" + "1" * 32]):
            with self.assertRaisesRegex(ValueError, "X43"):
                verify_revisions(registrations, commits)


if __name__ == "__main__":
    unittest.main()
