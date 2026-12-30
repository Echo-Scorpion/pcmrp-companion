"""The checked phone run uses the current build and one complete Node test file."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree as ET

from workflow_run import capture


class PhoneTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.report = self.base / "results.xml"
        self.case = "src/station/station.browser.mjs"

    def test_plain_capture_cannot_register_an_unchecked_phone_build(self):
        with self.assertRaisesRegex(ValueError, "mobile"):
            with capture(self.report, lambda: "unchanged"):
                self.report.write_text(
                    f'<testsuite><testcase name="check" file="{self.case}"/></testsuite>'
                )
        self.assertFalse(self.report.with_suffix(".xml.workflow.json").exists())

    def test_each_prebuilt_site_needs_the_matching_fresh_build(self):
        from workflow_mobile import dependency

        for site, files in {
            "training": ("station/manual", "station/station"),
            "capture": (
                "capture/capture",
                "procedureMobile/mobile",
                "kanbanPhone/phone",
            ),
            "posted": ("posted/posted",),
            "bundle": (
                "service/procedureMediaStudio/extension",
                "service/procedureMediaStudio/sequence",
            ),
        }.items():
            for file in files:
                with self.subTest(file=file):
                    self.assertEqual(dependency(f"src/{file}.browser.mjs"), site)
        for file in ("practice", "longCapture", "pairedReview"):
            self.assertEqual(
                dependency(f"tests/on-device/{file}.browser.mjs"), "native"
            )
        self.assertEqual(
            dependency("tests/on-device/phoneEnglish.browser.mjs"), "bundle"
        )
        for name in (
            "src/a.browser.mjs",
            "src/station/../other.browser.mjs",
            "tests/on-device/future.browser.mjs",
        ):
            with self.assertRaises(ValueError):
                dependency(name)

    def test_all_registered_browser_files_use_the_candidate_source(self):
        from workflow_mobile import dependency

        root = Path(__file__).resolve().parents[2]
        checks = json.loads((root / "docs/quality/public-workflows.json").read_bytes())
        for path in {
            check["test"] for check in checks if check["test"].endswith(".mjs")
        }:
            with self.subTest(path=path):
                self.assertTrue((root / path).is_file())
                self.assertTrue(
                    dependency(path.removeprefix("apps/aerial-book-builder/"))
                )

    def test_recorder_never_uses_external_source_overrides(self):
        from workflow_mobile import collect

        name = "src/service/procedureMediaStudio/extension.browser.mjs"
        source = self.base / "apps/aerial-book-builder" / name
        source.parent.mkdir(parents=True)
        source.write_text("test('first', () => {});")
        overrides = {
            "COMPANION_RECORDER_SAMPLE",
            "SOP_VIDEO_VALIDATOR",
            "COMPANION_TEST_ASSIST_BINARY",
        }
        env = {key: "old-copy" for key in overrides}
        env["COMPANION_RECORDING_BROWSER"] = "browser"
        with patch("workflow_mobile.subprocess.run") as child:
            child.return_value.returncode = 4
            self.assertEqual(collect(name, self.report, self.base, env, None, 0), 4)
        sent = child.call_args.kwargs["env"]
        self.assertEqual(sent["COMPANION_RECORDING_BROWSER"], "browser")
        self.assertFalse(overrides.intersection(sent))

    def test_node_report_needs_every_declared_case_from_this_file(self):
        from workflow_mobile import publish

        source = self.base / self.case
        source.parent.mkdir(parents=True)
        source.write_text(
            "test('first', () => {});\ntest(\n  'second', opts, () => {});"
        )
        raw = self.base / "original.xml"
        first = '<testcase name="first"/>'
        second = '<testcase name="second"/>'
        for wrong in (
            "",
            first,
            first + first,
            first + second + second,
            first + '<testcase name="second" file="other.mjs"/>',
            *(
                first + f'<testcase name="second"><{tag}/></testcase>'
                for tag in ("failure", "error", "skipped")
            ),
        ):
            with self.subTest(wrong=wrong), self.assertRaises(ValueError):
                raw.write_text(f"<testsuite>{wrong}</testsuite>")
                publish(self.base, self.case, raw, self.report)
            self.assertFalse(self.report.exists())
        raw.write_text(f"<testsuite>{first}{second}</testsuite>")
        publish(self.base, self.case, raw, self.report)
        self.assertEqual(
            [
                (case.get("file"), case.get("name"))
                for case in ET.parse(self.report).iter("testcase")
            ],
            [(self.case, "first"), (self.case, "second")],
        )

    def test_failed_fresh_site_build_never_launches_the_phone(self):
        from workflow_mobile import collect

        tmp = self.base / "tmp/training-web"
        tmp.mkdir(parents=True)
        (tmp / "index.html").write_text("old")
        app = self.base / "apps/aerial-book-builder"
        (app / self.case).parent.mkdir(parents=True)
        (app / self.case).write_text("test('first', () => {});")
        with patch("workflow_mobile.subprocess.run") as child:
            child.return_value.returncode = 7
            code = collect(
                self.case,
                self.report,
                self.base,
                {},
                lambda group, _: (app, ["node", group], "compact"),
                0,
            )
        self.assertEqual(code, 7)
        self.assertEqual(
            [call.args[0] for call in child.call_args_list], [["node", "training"]]
        )
        self.assertFalse(self.report.exists())

    def test_only_the_current_cargo_build_can_choose_the_offline_binary(self):
        from workflow_mobile import built_assistant

        crate = self.base / "app"
        tests = self.base / "target/debug/deps"
        tests.mkdir(parents=True)
        crate.mkdir()
        exe = tests / "app_lib-0123456789abcdef.exe"
        exe.write_bytes(b"local fixture")
        event = dict(
            reason="compiler-artifact",
            profile={"test": True},
            manifest_path=str(crate / "Cargo.toml"),
            target=dict(name="app_lib"),
            executable=str(exe),
        )
        self.assertEqual(
            built_assistant(json.dumps(event), crate, self.base / "target"), exe
        )
        for other in (
            {**event, "profile": {"test": False}},
            {**event, "manifest_path": str(self.base / "other/Cargo.toml")},
            {**event, "executable": str(self.base / "other" / exe.name)},
            {**event, "executable": None},
        ):
            with self.assertRaises(ValueError):
                built_assistant(json.dumps(other), crate, self.base / "target")
