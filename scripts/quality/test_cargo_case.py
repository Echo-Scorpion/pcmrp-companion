"""One qualified Cargo library result can establish one source declaration."""

import unittest
from subprocess import CalledProcessError, CompletedProcess

from cargo_case import checked_suite
from rust_module import checked_suite as standalone_suite

CRATE = "crates/pilot-client"
PATH = "crates/pilot-client/src/library/tests.rs"
NAME = "original_bytes_survive_multiple_chunks_restart_and_both_handoffs"
CASE = f"library::tests::{NAME}"
SOURCE = f"#[test]\nfn {NAME}() {{}}\n"
CARGO = ["cargo", "test", "--locked", "--offline", "--jobs=1", "--lib"]
HARNESS = ["--test-threads=1", "--exact", "--format=pretty", "--color=never"]
COMMAND = [*CARGO, CASE, "--", *HARNESS]
OUTPUT = (
    f"\nrunning 1 test\ntest {CASE} ... ok\n\n"
    "test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; "
    "137 filtered out; finished in 0.03s\n"
)


def report(
    *,
    command=COMMAND,
    status=0,
    output=OUTPUT,
    crate=CRATE,
    path=PATH,
    source=SOURCE,
    case=CASE,
):
    run = CompletedProcess(command, status, stdout=output)
    return checked_suite(run, crate=crate, path=path, source=source, case=case)


class CargoCaseTests(unittest.TestCase):
    def test_one_exact_pass_maps_to_one_unqualified_junit_claim(self):
        suite = report(
            output=OUTPUT.replace("\n", "\r\n"),
            source=SOURCE + "\n#[test]\nfn unrelated() {}\n",
        )
        self.assertEqual(suite.tag, "testsuite")
        self.assertEqual(suite.get("tests"), "1")
        self.assertEqual(suite.get("failures"), "0")
        self.assertEqual(suite.get("errors"), "0")
        self.assertEqual(suite.get("skipped", "0"), "0")
        (case,) = suite.iter("testcase")
        self.assertEqual((case.get("file"), case.get("name")), (PATH, NAME))
        self.assertEqual(list(case), [])
        with self.assertRaises(ValueError):
            standalone_suite(OUTPUT, PATH, SOURCE)

    def test_passing_text_cannot_override_process_failure_or_a_different_run(self):
        with self.assertRaises((CalledProcessError, ValueError)):
            report(status=101)
        for command in (
            [arg for arg in COMMAND if arg != "--exact"],
            [*CARGO, CASE, "--exact", "--", "--test-threads=1"],
            [arg for arg in COMMAND if arg != "--lib"],
            [arg for arg in COMMAND if arg != CASE],
            [*CARGO, NAME, "--", *HARNESS],
            COMMAND + ["--ignored"],
            COMMAND + ["--skip", "unrelated"],
            COMMAND + ["another::test"],
        ):
            with self.subTest(command=command), self.assertRaises(ValueError):
                report(command=command)

    def test_qualified_name_must_match_the_module_even_if_cargo_agrees(self):
        for requested in (NAME, f"other::tests::{NAME}", f"library::::tests::{NAME}"):
            with self.subTest(requested=requested), self.assertRaises(ValueError):
                report(
                    command=[*CARGO, requested, "--", *HARNESS],
                    output=OUTPUT.replace(CASE, requested),
                    case=requested,
                )

    def test_requires_a_normal_repo_relative_path_inside_the_selected_crate(self):
        for crate, path in (
            ("apps/aerial-book-builder/src-tauri", PATH),
            ("other", "other/src/library/tests.rs"),
            (CRATE, "./" + PATH),
            (CRATE, "C:/" + PATH),
            (CRATE, PATH.replace("/", "\\")),
            (CRATE, PATH.replace("/src/", "/src/../src/")),
            (CRATE, PATH.replace("/src/", "/src//")),
            (CRATE, PATH.replace("library/", "other/")),
            (CRATE, PATH + ".bak"),
        ):
            with self.subTest(crate=crate, path=path), self.assertRaises(ValueError):
                report(crate=crate, path=path)

    def test_requires_one_real_enabled_test_declaration(self):
        for source in (
            SOURCE.replace(NAME, "something_else"),
            SOURCE.replace("#[test]", ""),
            "/*\n" + SOURCE + "*/",
            SOURCE + SOURCE,
            "#[ignore]\n" + SOURCE,
            SOURCE.replace("fn ", "#[ignore]\nfn "),
        ):
            with self.subTest(source=source), self.assertRaises(ValueError):
                report(source=source)

    def test_requires_the_whole_single_case_libtest_transcript(self):
        for output in (
            "",
            OUTPUT.partition("test result:")[0],
            OUTPUT.replace(CASE, f"other::tests::{NAME}"),
            OUTPUT.replace("running 1 test", "running 2 tests"),
            OUTPUT.replace("... ok", "... ignored"),
            OUTPUT.replace("... ok", "... FAILED"),
            OUTPUT.replace("result: ok", "result: FAILED"),
            OUTPUT.replace("1 passed", "0 passed"),
            OUTPUT.replace("0 failed", "1 failed"),
            OUTPUT.replace("0 ignored", "1 ignored"),
            OUTPUT.replace("0 measured", "1 measured"),
            OUTPUT.replace("137 filtered", "-1 filtered"),
            OUTPUT.replace("0.03s", "NaN"),
            "unrelated stdout\n" + OUTPUT,
            OUTPUT + "test other ... ok\n",
            OUTPUT + OUTPUT,
        ):
            with self.subTest(output=output), self.assertRaises(ValueError):
                report(output=output)


class ExactGroupTests(unittest.TestCase):
    PILOT = ["employee::tests::refusal", "card_image::tests::exact"]
    NATIVE = ["tests::restart", "practice::preview_location_tests::bound"]

    def sources(self, preset):
        if preset == "native":
            return {
                "apps/aerial-book-builder/src-tauri/src/lib.rs": self.inline("tests", "restart"),
                "apps/aerial-book-builder/src-tauri/src/practice.rs": self.inline("preview_location_tests", "bound"),
            }
        return {
            "crates/pilot-client/src/employee.rs": self.inline("tests", "refusal"),
            "crates/pilot-client/src/card_image/tests.rs": "#[test]\nfn exact() {}\n",
        }

    @staticmethod
    def inline(module, name):
        return f"#[cfg(test)]\nmod {module} {{\n    #[test]\n    fn {name}() {{}}\n}}\n"

    def run_record(self, names, native=False):
        features = ["--features", "companion-service-release"] if native else []
        output = (
            "running 2 tests\n"
            + "".join(f"test {case} ... ok\n" for case in reversed(names))
            + "test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; "
            "4 filtered out; finished in 0.01s\n"
        )
        return CompletedProcess([*CARGO, *features, "--", *HARNESS, *names], 0, stdout=output)

    def test_each_group_matches_two_different_source_modules_without_requiring_output_order(
        self,
    ):
        from cargo_case import checked_group

        for preset, names in (("rust", self.PILOT), ("native", self.NATIVE)):
            files = self.sources(preset)
            run = self.run_record(names, preset == "native")
            suite = checked_group(run, preset, names, files)
            rows = [(e.get("file"), e.get("name")) for e in suite.iter("testcase")]
            self.assertCountEqual(rows, zip(files, [s.split("::")[-1] for s in names], strict=True))

    def test_word_and_updater_evidence_is_bound_to_the_owner_module(self):
        from cargo_case import checked_group

        names = ["sop_word::tests::word_package", "update_activity::tests::process"]
        files = {
            "apps/aerial-book-builder/src-tauri/src/sop_word.rs": self.inline("tests", "word_package"),
            "apps/aerial-book-builder/src-tauri/src/update_activity.rs": self.inline("tests", "process"),
        }
        run = self.run_record(names, native=True)
        suite = checked_group(run, "native", names, files)
        rows = [(e.get("file"), e.get("name")) for e in suite.iter("testcase")]
        self.assertCountEqual(rows, zip(files, ["word_package", "process"], strict=True))
        with self.assertRaises(ValueError):
            checked_group(run, "native", names, dict(zip(files, reversed(files.values()), strict=True)))

    def test_viewer_transport_and_enrollment_results_stay_with_their_library(self):
        from cargo_case import checked_group

        for left, right in (
            ("viewer::tests::path", "windows::tests::duration"),
            ("tests::configured", "viewer::tests::path"),
            ("windows::tests::duration", "tests::configured"),
        ):
            names = [left, right]
            files = {}
            for qualified in names:
                module, case = qualified.rsplit("::", 1)
                owner = {"viewer::tests": "viewer", "windows::tests": "windows", "tests": "lib"}[module]
                files[f"crates/pilot-client/src/{owner}.rs"] = self.inline("tests", case)
            run = self.run_record(names)
            with self.subTest(names=names):
                suite = checked_group(run, "rust", names, files)
                rows = [(r.get("file"), r.get("name")) for r in suite.iter("testcase")]
                self.assertCountEqual(rows, zip(files, [s.split("::")[-1] for s in names], strict=True))
                with self.assertRaises(ValueError):
                    checked_group(run, "rust", names, dict(zip(files, reversed(files.values()), strict=True)))
                with self.assertRaises(ValueError):
                    checked_group(run, "native", names, files)

    def test_one_reviewed_inline_case_uses_the_same_exact_group_as_several(self):
        from pathlib import Path
        from unittest.mock import patch

        import cargo_case

        for case in ("viewer::tests::path", "windows::tests::duration", "tests::configured"):
            with self.subTest(case=case), patch.object(cargo_case, "run_group", return_value=9) as group:
                report = Path("stub.xml")
                self.assertEqual(cargo_case.run_case(case, report), 9)
                group.assert_called_once_with("rust", [case], report)

    def test_no_unexpected_repeated_partial_or_ignored_cases(self):
        from cargo_case import checked_group

        names = self.PILOT
        run = self.run_record(names)
        for output in (
            run.stdout.replace(names[0], names[1]),
            run.stdout.replace(names[0], "other::tests::refusal"),
            run.stdout.replace(" ... ok", " ... ignored", 1),
            run.stdout.replace("2 passed", "1 passed"),
            run.stdout.replace("0 failed", "1 failed"),
            run.stdout.replace("running 2", "running 1"),
            run.stdout.replace("0 ignored", "2 ignored"),
            run.stdout + "test other::tests::late ... ok\n",
            run.stdout.split("test result")[0],
        ):
            changed = CompletedProcess(run.args, 0, output)
            with self.subTest(output=output), self.assertRaises(ValueError):
                checked_group(changed, "rust", names, self.sources("rust"))
        for changed in (
            CompletedProcess(run.args, 1, run.stdout),
            CompletedProcess(run.args[:-1], 0, run.stdout),
            CompletedProcess([arg for arg in run.args if arg != "--exact"], 0, run.stdout),
            CompletedProcess(["echo", *run.args[1:]], 0, run.stdout),
        ):
            with self.assertRaises(ValueError):
                checked_group(changed, "rust", names, self.sources("rust"))

    def test_inline_tests_require_one_real_declaration_inside_the_right_test_module(
        self,
    ):
        from cargo_case import checked_group

        run = self.run_record(self.PILOT)
        files = self.sources("rust")
        path = next(iter(files))
        source = files[path]
        for code in (
            source.replace("mod tests", "mod elsewhere"),
            source.replace("#[test]", "#[ignore]\n    #[test]"),
            source.replace("#[test]", "#[test]\n    #[ignore]"),
            source.replace("#[test]", "// #[test]"),
            source + source,
            source.replace("mod tests {", "mod tests {\n}\nmod other {"),
            source.replace("cfg(test)", "cfg(any())"),
        ):
            with self.subTest(code=code), self.assertRaises(ValueError):
                checked_group(run, "rust", self.PILOT, {**files, path: code})

    def test_group_refuses_duplicates_wrong_crates_and_extra_inputs(self):
        from cargo_case import group_paths

        for preset, cases in (
            ("rust", []),
            ("rust", self.PILOT * 2),
            ("native", self.PILOT),
            ("native", ["practice::preview_location_tests::--ignored"]),
            ("native", ["sample"]),
            ("rust", ["bad::../parent::test"]),
            ("native", [f"tests::case{i}" for i in range(17)]),
            ("other", self.PILOT),
        ):
            with self.subTest(cases=cases), self.assertRaises(ValueError):
                group_paths(preset, cases)

    def test_changed_source_is_rejected_and_no_inherited_child_role_is_used(self):
        import os
        import tempfile
        from pathlib import Path
        from unittest.mock import patch

        import cargo_case

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            output = root / "tmp/checks/fresh/results.xml"
            output.parent.mkdir(parents=True)
            for path, source in self.sources("native").items():
                (root / path).parent.mkdir(parents=True, exist_ok=True)
                (root / path).write_text(source, encoding="utf8")

            def change(command, *, env, **kwargs):
                self.assertNotIn("COMPANION_PRACTICE_TREE_TEST", env)
                self.assertNotIn("COMPANION_PRACTICE_EOF_TEST", env)
                result = self.run_record(self.NATIVE, True)
                self.assertEqual(command[1:], result.args[1:])
                (root / path).write_text("// changed", encoding="utf8")
                return result

            with (
                patch.object(cargo_case.serial_check, "ROOT", root),
                patch.object(
                    cargo_case.serial_check,
                    "FRONTEND",
                    root / "apps/aerial-book-builder",
                ),
                patch.dict(
                    os.environ,
                    COMPANION_PRACTICE_TREE_TEST="nested",
                    COMPANION_PRACTICE_EOF_TEST="1",
                ),
                patch("cargo_case.subprocess.run", side_effect=change),
                self.assertRaisesRegex(ValueError, "changed"),
            ):
                cargo_case.run_group("native", self.NATIVE, output)
            self.assertFalse(output.exists())


if __name__ == "__main__":
    unittest.main()
