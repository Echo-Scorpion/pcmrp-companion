"""Only complete, matching detached Pester results can cover a later regression."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree as ET

import defect_properties
import pester_results
import serial_check

SCRIPT = "scripts/service/WorkerUpdate.Tests.ps1"
SECOND = "scripts/service/SourceCapacity.Tests.ps1"


def record(name="restores the earlier pair"):
    return {"name": name, "result": "Passed", "passed": True, "parameterized": False}


def batch(path=SCRIPT):
    return {
        "script": path,
        "version": "3.4.0",
        "total": 2,
        "passed": 2,
        "cases": [record(), record("unlinked case")],
    }


class WindowsEvidence(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        for name in (
            SCRIPT,
            SECOND,
            "scripts/service/HostWorkerUpdate.ps1",
            "scripts/quality/pester_results.py",
            "scripts/quality/Invoke-DetachedPester.ps1",
            "apps/aerial-book-builder/src-tauri/src/request-after-exit.ps1",
        ):
            target = self.root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text("# offline", encoding="utf-8")
        replacement = patch.object(defect_properties, "ROOT", self.root)
        replacement.start()
        self.addCleanup(replacement.stop)
        self.output = self.root / "results.xml"
        self.listing = self.root / "scripts/quality/detached-pester.txt"
        self.allow(SCRIPT, SECOND)

    def allow(self, *paths):
        self.listing.write_text("\n".join(paths) + "\n", encoding="ascii")

    def extension(self, name="Snapshot", helper="Read"):
        suite = f"scripts/probes/example/{name}.Tests.ps1"
        implementation = f"scripts/probes/example/{helper}.ps1"
        for filename in (suite, implementation):
            path = self.root / filename
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("# fixture", encoding="ascii")
        return suite, implementation

    def test_review_independent_directory_before_credit_and_check_its_own_helpers(self):
        import os

        self.publish(batch())
        saved = self.output
        original = saved.read_bytes()
        case = record()["name"]
        first, helper = self.extension()
        second, private = self.extension("Another", "Private")
        one = f"{first}|{helper}"
        two = f"{second}|{private}"
        self.allow(SCRIPT, one, two)
        self.assertTrue(self.coverage(case))
        self.assertFalse(self.coverage(case, first))
        self.output = self.root / "first.xml"
        self.publish(batch(first))
        report = self.output
        self.output = self.root / "second.xml"
        self.publish(batch(second))
        changed = self.root / helper
        stamp = changed.stat()
        changed.write_text("# changed", encoding="ascii")
        os.utime(changed, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        self.assertTrue(self.coverage(case, second))
        self.output = report
        with self.assertRaisesRegex(ValueError, "inputs changed"):
            self.coverage(case, first)
        self.output = saved
        self.assertTrue(self.coverage(case))
        self.assertEqual(saved.read_bytes(), original)

    def test_changing_dependencies_is_detected_even_if_the_file_set_is_unchanged(self):
        first, left = self.extension()
        second, right = self.extension("Board", "Shared")
        self.allow(f"{first}|{left}|{right}", f"{second}|{right}")
        self.publish(batch(first), batch(second))
        self.allow(f"{second}|{right}", f"{first}|{right}|{left}")
        self.assertTrue(self.coverage("unlinked case", first))
        self.allow(f"{first}|{left}", f"{second}|{right}")
        with self.assertRaisesRegex(ValueError, "inputs changed"):
            self.coverage("unlinked case", first)
        self.allow(f"{second}|{right}", f"{first}|{left}|{right}")
        (self.root / right).write_text("# edited", encoding="ascii")
        with self.assertRaisesRegex(ValueError, "inputs changed"):
            self.coverage("unlinked case", second)

    def test_only_literal_helper_mappings_can_open_a_new_directory(self):
        first, helper = self.extension()
        self.allow(SCRIPT)
        self.publish(batch())
        for entry in (
            first,
            f"{first}|",
            f"{first}|{helper}|{helper}",
            f"{first}|{helper}|{helper.lower()}",
            f"{first}|{helper}\n{first}|{helper}",
            f"{first}|{helper}\n{first.lower()}|{helper}",
            f"{first}|scripts/probes/example/*.ps1",
            f"{first}|scripts/probes/example/../example/Read.ps1",
            f"{first}|scripts/probes/example/Missing.ps1",
            f"{first}|../{helper}",
            f"{first}|{SCRIPT}",
            f"{first}|{first}",
            f"{first}|{helper} ",
            f"{first}|{helper.replace('/', chr(92))}",
        ):
            with (
                self.subTest(entry=entry),
                patch.object(pester_results, "run_script") as run,
            ):
                self.allow(SCRIPT, entry)
                with self.assertRaises(ValueError):
                    self.coverage("unlinked case")
                with self.assertRaises(ValueError):
                    pester_results.collect(self.root, [first], self.root / "never.xml")
                run.assert_not_called()

    def test_reject_redirected_dependency_at_capture_and_replay(self):
        first, helper = self.extension()
        self.allow(f"{first}|{helper}")
        self.publish(batch(first))
        resolve = Path.resolve

        def redirected(path, *args, **kwargs):
            if path == self.root / helper:
                return self.root / "unverified.ps1"
            return resolve(path, *args, **kwargs)

        with (
            patch.object(Path, "resolve", redirected),
            patch.object(pester_results, "run_script") as run,
        ):
            with self.assertRaises(ValueError):
                self.coverage("unlinked case", first)
            with self.assertRaises(ValueError):
                pester_results.collect(self.root, [first], self.root / "never.xml")
            run.assert_not_called()

    def test_verify_many_reports_reads_shared_sources_once_and_keeps_no_cross_run_cache(
        self,
    ):
        shared = self.root / "scripts/service/HostWorkerUpdate.ps1"
        first = self.output
        self.publish(batch())
        self.output = self.root / "other.xml"
        self.publish(batch(SECOND))
        name = record()["name"]
        claims = [{"test": item, "case": name} for item in (SCRIPT, SECOND)]
        reads = []
        original = Path.read_bytes

        def record_read(path):
            reads.append(path)
            return original(path)

        with patch.object(Path, "read_bytes", record_read):
            self.assertEqual(
                defect_properties.evidence([first, self.output], claims),
                {(SCRIPT, name), (SECOND, name)},
            )
        for path in (shared, self.root / SECOND, self.root / SCRIPT):
            self.assertEqual(reads.count(path), 1)

        def changing_input():
            yield first
            yield self.output
            shared.write_text("# changed", encoding="ascii")

        with self.assertRaisesRegex(ValueError, "inputs changed"):
            defect_properties.evidence(changing_input(), claims)
        with self.assertRaisesRegex(ValueError, "inputs changed"):
            defect_properties.evidence([first, self.output], claims)

    def test_only_the_desktop_identity_fixture_can_bind_both_tauri_configurations(self):
        prefix = "apps/aerial-book-builder/src-tauri/"
        chosen = "scripts/release/companion/CompanionDesktopIdentity.Tests.ps1"
        configs = (prefix + "tauri.conf.json", prefix + "tauri.companion.conf.json")
        path = self.root / chosen
        path.parent.mkdir(parents=True)
        path.write_text("# fixture", encoding="ascii")
        for config in (*configs, prefix + "other.json"):
            (self.root / config).write_text("{}", encoding="ascii")
        for invalid in (
            chosen,
            chosen + "|" + configs[0],
            "|".join((SCRIPT, *configs)),
            "|".join((chosen, *configs, prefix + "other.json")),
        ):
            with self.subTest(entry=invalid), self.assertRaises(ValueError):
                self.allow(invalid)
                pester_results.inputs(
                    self.root, [chosen if invalid.startswith(chosen) else SCRIPT]
                )
        self.allow(SCRIPT, "|".join((chosen, *configs)))
        self.publish(batch())
        old = self.output
        self.output = self.root / "identity.xml"
        self.publish(batch(chosen))
        for config in configs:
            (self.root / config).write_text('{"version":"0.1.0"}', encoding="ascii")
            with self.assertRaisesRegex(ValueError, "inputs changed"):
                self.coverage("unlinked case", chosen)
            (self.root / config).write_text("{}", encoding="ascii")
        self.assertTrue(self.coverage("unlinked case", chosen))
        (self.root / configs[0]).write_text('{"change":true}', encoding="ascii")
        self.output = old
        self.assertTrue(self.coverage("unlinked case"))

    def test_adding_an_independent_suite_cannot_approve_or_erase_another_run(self):
        self.allow(SCRIPT)
        self.assertEqual(self.publish(batch()), 1)
        original = self.output.read_bytes()
        self.allow(SCRIPT, SECOND)
        name = record()["name"]
        with patch.object(pester_results, "run_script") as run:
            self.assertEqual(self.coverage(name), {(SCRIPT, name)})
            self.assertFalse(self.coverage(name, SECOND))
            (self.root / SECOND).write_text("# unrelated edit", encoding="ascii")
            self.assertEqual(self.coverage(name), {(SCRIPT, name)})
            self.assertEqual(self.output.read_bytes(), original)
            self.allow(SECOND)
            with self.assertRaises(ValueError):
                self.coverage(name)
            with self.assertRaises(ValueError):
                pester_results.collect(self.root, [SCRIPT], self.root / "new.xml")
            run.assert_not_called()

    def test_changing_any_selected_or_shared_input_invalidates_its_result(self):
        self.publish(batch())
        for name in (
            SCRIPT,
            "scripts/quality/pester_results.py",
            "scripts/quality/Invoke-DetachedPester.ps1",
            "scripts/service/HostWorkerUpdate.ps1",
            "apps/aerial-book-builder/src-tauri/src/request-after-exit.ps1",
        ):
            path = self.root / name
            before = path.read_bytes()
            with self.subTest(name=name):
                path.write_bytes(b"# changed")
                with self.assertRaisesRegex(ValueError, "inputs changed"):
                    self.coverage(record()["name"])
                path.write_bytes(before)
                self.assertTrue(self.coverage(record()["name"]))

    def test_malformed_review_lists_fail_before_execution_and_on_replay(self):
        self.publish(batch())
        for extra in (
            "",
            SCRIPT,
            SCRIPT.replace("Worker", "worker"),
            SECOND + " ",
            "../" + SECOND,
            "scripts/service/./WorkerUpdate.Tests.ps1",
            "scripts/service/NotHere.Tests.ps1",
            "scripts/service/*.Tests.ps1",
            "scripts/service/HostWorkerUpdate.ps1",
            "scripts/quality/Invoke-DetachedPester.ps1",
            "scripts/other/WorkerUpdate.Tests.ps1",
            SECOND.replace("/", "\\"),
        ):
            with self.subTest(extra=extra):
                self.allow(SCRIPT, extra)
                with self.assertRaises(ValueError):
                    self.coverage(record()["name"])
                with patch.object(pester_results, "run_script") as run:
                    with self.assertRaises(ValueError):
                        pester_results.collect(
                            self.root, [SCRIPT], self.root / "new.xml"
                        )
                    run.assert_not_called()

    def test_a_redirected_registry_or_fixture_cannot_validate_an_old_result(self):
        self.publish(batch())
        resolve = Path.resolve
        for target in (self.listing, self.root / SCRIPT, self.root / SECOND):
            with self.subTest(target=target):

                def redirected(path, *args, **kwargs):
                    if path == target:
                        return self.root / "elsewhere"
                    return resolve(path, *args, **kwargs)

                with patch.object(Path, "resolve", redirected):
                    with self.assertRaises(ValueError):
                        self.coverage(record()["name"])

    def test_removing_a_selected_suite_during_capture_never_publishes_its_result(self):
        def unreview(*_):
            self.allow(SECOND)
            return batch()

        with patch.object(pester_results, "run_script", side_effect=unreview):
            with self.assertRaises(ValueError):
                pester_results.collect(self.root, [SCRIPT], self.output)
        self.assertFalse(self.output.exists())

    def publish(self, *samples):
        with patch.object(
            pester_results, "run_script", side_effect=list(samples)
        ) as run:
            pester_results.collect(
                self.root, [s["script"] for s in samples], self.output
            )
            return run.call_count

    def coverage(self, name, path=SCRIPT):
        return defect_properties.evidence([self.output], [{"test": path, "case": name}])

    def test_all_independent_reports_are_checked_with_one_adapter_per_read(self):
        import runpy

        first = self.output
        second = self.root / "more.xml"
        self.publish(batch())
        self.output = second
        self.publish(batch(SECOND))
        name = record()["name"]
        claims = [{"test": path, "case": name} for path in (SCRIPT, SECOND)]
        with patch.object(runpy, "run_path", wraps=runpy.run_path) as load:
            self.assertEqual(
                defect_properties.evidence([first, second], claims),
                {(SCRIPT, name), (SECOND, name)},
            )
            self.assertEqual(load.call_count, 1)
            tree = ET.parse(second)
            tree.getroot().set("inputs", "stale")
            tree.getroot().attrib.pop("checksum")
            tree.getroot().set("checksum", pester_results.checksum(tree.getroot()))
            tree.write(second, encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "inputs changed"):
                defect_properties.evidence([first, second], claims)
            self.assertEqual(load.call_count, 2)

    def test_one_capture_keeps_individual_cases_for_future_links(self):
        self.assertEqual(self.publish(batch(), batch(SECOND)), 2)
        self.assertEqual(len(ET.parse(self.output).findall(".//testcase")), 4)
        with patch.object(pester_results, "run_script", side_effect=AssertionError):
            for path in (SCRIPT, SECOND):
                for name in ("restores the earlier pair", "unlinked case"):
                    self.assertEqual(self.coverage(name, path), {(path, name)})
            self.assertFalse(self.coverage("unlinked case", "other.Tests.ps1"))
            self.assertFalse(self.coverage("unlinked"))

    def test_brackets_and_parameterized_names_cannot_fill_a_literal_claim(self):
        sample = batch()
        sample["cases"][0] = record("restores the earlier pair[blocked]")
        sample["cases"][1]["parameterized"] = True
        self.publish(sample)
        self.assertFalse(self.coverage("restores the earlier pair"))
        self.assertFalse(self.coverage("unlinked case"))
        self.assertEqual(len(ET.parse(self.output).findall(".//testcase")), 2)

    def test_parameter_rows_must_all_match_their_literal_title_expansions(self):
        title = "restore <member> at step <step> with bridge=<bridge>"
        text = f"""It '{title}' -TestCases @(
        @{{member='driver/exe';step=1;bridge=$false}},
        @{{member='worker';step=2;bridge=$true}}
        ) {{}}"""
        names = defect_properties.pester_titles(Path(SCRIPT), text, title)
        self.assertEqual(
            names,
            [
                "restore driver/exe at step 1 with bridge=False",
                "restore worker at step 2 with bridge=True",
            ],
        )
        claim = {"test": SCRIPT, "case": title, "titles": names, "variants": len(names)}
        sample = batch()
        for changed, expected in (
            (names, True),
            (names[:1] + ["other"], False),
            (list(reversed(names)), True),
        ):
            for is_parameterized in (True, False):
                with self.subTest(names=changed, flag=is_parameterized):
                    self.output.unlink(missing_ok=True)
                    sample["cases"] = [
                        {**record(name), "parameterized": is_parameterized}
                        for name in changed
                    ]
                    self.publish(sample)
                    passed = defect_properties.evidence([self.output], [claim])
                    self.assertEqual(bool(passed), expected and is_parameterized)

    def test_dynamic_inactive_incomplete_and_ambiguous_parameter_grids_are_not_evidence(
        self,
    ):
        title = "restore <pair>"
        source = f"It '{title}' -TestCases @(@{{pair='one'}},@{{pair='two'}}) {{}}"
        first = "@{pair='one'}"
        for item in (
            source.replace(first, "@{pair=$dynamic}"),
            source.replace(first, "@{other='one'}"),
            source.replace(first, "@{pair='one';PAIR='same'}"),
            source.replace(first, "@{pair='two'}"),
            source.replace(first, "@{pair=(Get-Content 'x')}"),
            source.replace(first, "@{pair='a,b'}"),
            source.replace(first, "@{pair=''}"),
            source.replace(first, "@{pair=01}"),
            source.replace(first, first + ","),
            source.replace("-TestCases", "-Skip -TestCases"),
            source.replace(") {", ") -Skip {"),
            source + "\n" + source,
            source + "\nIt 'restore one' {}",
            "<#\n" + source + "\n#>",
            "# " + source,
        ):
            with self.subTest(item=item), self.assertRaises(ValueError):
                defect_properties.pester_titles(Path(SCRIPT), item, title)

    def test_partial_or_ambiguous_runs_never_publish_results(self):
        for key, value in [
            ("total", 1),
            ("total", True),
            ("passed", 1),
            ("version", "5.0.0"),
            ("cases", []),
            ("cases", [record(), record()]),
            ("cases", [record(), record(" ")]),
            ("cases", [record(), record("bad\nname")]),
            ("cases", [record(), {**record("absent"), "passed": False}]),
            ("cases", [record(), {**record("absent"), "passed": "True"}]),
            *[
                ("cases", [record(), {**record("absent"), "result": status}])
                for status in ("Failed", "Skipped", "Pending", "Inconclusive", "NotRun")
            ],
        ]:
            sample = batch(SECOND)
            sample[key] = value
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                self.publish(batch(), sample)
            self.assertFalse(self.output.exists())

    def test_changed_inputs_interrupted_run_and_wrong_script_leave_no_success(self):
        helper = self.root / "scripts/service/HostWorkerUpdate.ps1"

        def changed(*_):
            helper.write_text("# changed", encoding="utf-8")
            return batch()

        for result in (changed, [batch(SECOND)], RuntimeError("stopped")):
            with (
                patch.object(pester_results, "run_script", side_effect=result),
                self.assertRaises((RuntimeError, ValueError)),
            ):
                pester_results.collect(self.root, [SCRIPT], self.output)
            self.assertFalse(self.output.exists())
        self.publish(batch())
        before = self.output.read_bytes()
        with self.assertRaises(FileExistsError):
            self.publish(batch())
        self.assertEqual(before, self.output.read_bytes())
        helper.write_text("# altered", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "changed"):
            self.coverage("unlinked case")

    def test_each_windows_case_belongs_to_the_script_whose_inputs_were_checked(self):
        self.publish(batch())
        before = self.output.read_bytes()
        name = record()["name"]
        for attributes in (("file",), ("classname",), ("file", "classname")):
            with self.subTest(attributes=attributes):
                root = ET.fromstring(before)
                for key in attributes:
                    root[0][0].set(key, SECOND)
                root.attrib.pop("checksum")
                root.set("checksum", pester_results.checksum(root))
                ET.ElementTree(root).write(self.output, encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "script path"):
                    self.coverage(name, SECOND)

    def test_damaged_or_unverified_reports_cannot_claim_passes(self):
        self.publish(batch())
        before = self.output.read_text(encoding="utf-8")
        for message in (
            before.replace("unlinked case", "invented"),
            before.replace('tests="2"', 'tests="1"'),
            '<testsuite><testcase file="' + SCRIPT + '" name="invented"/></testsuite>',
        ):
            with self.subTest(message=message[-88:]):
                self.output.write_text(message, encoding="utf-8")
                with self.assertRaises(ValueError):
                    self.coverage("invented")

    def test_client_launchers_are_unrelated_but_the_selected_gateway_helper_matters(
        self,
    ):
        helper = self.root / "scripts/release/companion/tests/DetachedCapacityHost.ps1"
        helper.parent.mkdir(parents=True)
        helper.write_text("# source", encoding="utf-8")
        self.publish(batch())
        binary = (
            self.root / "scripts/probes/policy-service/client/node_modules/.bin/a.ps1"
        )
        binary.parent.mkdir(parents=True)
        binary.write_text("# irrelevant", encoding="utf-8")
        self.assertTrue(self.coverage("unlinked case"))
        helper.write_text("# edit", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "changed"):
            self.coverage("unlinked case")

    def test_reviewed_offline_probes_bind_the_launcher_template_and_exclude_live_commands(
        self,
    ):
        script = "scripts/probes/policy-service/Desktop.Tests.ps1"
        template = self.root / "scripts/probes/policy-service/Open-Desktop.ps1.template"
        template.parent.mkdir(parents=True, exist_ok=True)
        (self.root / script).write_text("# offline", encoding="utf-8")
        template.write_text("first", encoding="utf-8")
        self.allow(SCRIPT, SECOND, script)
        self.publish(batch(script))
        self.assertTrue(self.coverage("unlinked case", script))
        template.write_text("new", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "inputs changed"):
            self.coverage("unlinked case", script)
        for target in (
            "scripts/probes/policy-service/Set-UpPilotHost.ps1",
            "scripts/probes/policy-service/Unreviewed.Tests.ps1",
            "scripts/service/Unreviewed.Tests.ps1",
            "scripts/probes/source-reader/Restricted.Tests.ps1",
        ):
            with self.subTest(target=target), self.assertRaises(ValueError):
                pester_results.inputs(self.root, [target])

    def test_only_named_detached_files_are_eligible(self):
        for paths in (
            [],
            [SCRIPT, SCRIPT],
            [SCRIPT.lower()],
            ["../" + SCRIPT],
            ["scripts/service/Update-CompanionWorker.ps1"],
            ["*.Tests.ps1"],
        ):
            with (
                self.subTest(paths=paths),
                patch.object(pester_results, "run_script") as run,
            ):
                with self.assertRaises(ValueError):
                    pester_results.collect(self.root, paths, self.output)
                run.assert_not_called()
        cwd, command, size = serial_check.job("pester", [SCRIPT])
        self.assertEqual(cwd, serial_check.ROOT)
        self.assertIn("scripts/quality/pester_results.py", command)
        self.assertEqual(size, "standard")
        with (
            patch("sys.argv", ["check", "pester", SCRIPT]),
            self.assertRaises(SystemExit) as error,
        ):
            serial_check.main()
        self.assertEqual(error.exception.code, 2)
