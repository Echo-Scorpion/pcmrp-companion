"""Only the immediately completed, fully proven run can discard its test cluster."""

from __future__ import annotations

import contextlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from serial_check import main


def identity(path: Path):
    info = path.lstat()
    return [info.st_dev, info.st_ino]


def populate(area: Path):
    cluster = area / "work/owned-pilot-postgres0"
    data = cluster / "data"
    for path in ["base/5", "global", "pg_tblspc", "pg_wal"]:
        (data / path).mkdir(parents=True)
    for path in [
        "PG_VERSION",
        "global/pg_control",
        "base/5/999",
        "pg_wal/000000010000000000000001",
    ]:
        (data / path).write_bytes(b"17\n")
    (area / "work/owned-service-postgres0").mkdir()
    (area / "work/owned-service-postgres0/keep").write_bytes(b"other")
    (cluster / "stopped").touch()
    (cluster / "control.log").write_text("server stopped\n", encoding="ascii")
    (cluster / "postgres.log").write_text("database system is shut down\n", encoding="ascii")
    (area / "results.xml").write_text(
        '<testsuites><testsuite tests="2" failures="0" errors="0" skipped="0">'
        '<testcase classname="a" name="one"/><testcase classname="a" name="two"/>'
        "</testsuite></testsuites>",
        encoding="ascii",
    )
    identifiers = {
        "work": identity(area / "work"),
        "cluster": identity(cluster),
        "data": identity(data),
    }
    proof = {
        "schema": "pilot-cluster-proof-1",
        "run": area.name,
        "basetemp": "work",
        "fixture": "local_postgres",
        "cluster": cluster.name,
        "before": identifiers,
        "after": identifiers,
        "stopped": identity(cluster / "stopped"),
        "owner_exitcode": 0,
        "collected": 2,
        "passed": 2,
        "failed": 0,
        "skipped": 0,
        "busy": 0,
        "exitstatus": 0,
    }
    (area / "cluster-proof.json").write_text(json.dumps(proof), encoding="ascii")
    return data


class RetireOnlyOwnedData(unittest.TestCase):
    def make_run(self):
        from cluster_retirement import PilotRun

        holder = tempfile.TemporaryDirectory()
        self.addCleanup(holder.cleanup)
        root = Path(holder.name).resolve()
        area = root / "tmp/checks/run01"
        area.mkdir(parents=True)
        run = PilotRun.capture(root, area)
        return run, area, populate(area)

    def test_preserves_neighboring_clusters_logs_and_results_and_refuses_a_second_attempt(
        self,
    ):
        run, area, data = self.make_run()
        before = {p: p.read_bytes() for p in area.rglob("*") if p.is_file() and data not in p.parents}
        self.assertEqual(run.retire(), 12)
        self.assertFalse(data.exists())
        for path, contents in before.items():
            self.assertEqual(path.read_bytes(), contents)
        with self.assertRaises((OSError, ValueError)):
            run.retire()

    def test_binds_ownership_completion_and_exact_integer_values(self):
        run, area, data = self.make_run()
        path = area / "cluster-proof.json"
        original = json.loads(path.read_text(encoding="ascii"))
        # A restart fixture could have allocated another genuine sibling.
        other = data.parent.with_name("owned-pilot-postgres1")
        shutil.copytree(data.parent, other)
        for key, values in {
            "run": ["other", "../run01"],
            "schema": ["wrong"],
            "fixture": ["standalone"],
            "cluster": [
                "owned-service-postgres0",
                "../owned-pilot-postgres0",
                "owned-pilot-postgres1",
            ],
            "basetemp": ["../work"],
            "collected": [0, 3, True, 2.0],
            "passed": [1, "2", 2.0],
            "failed": [1],
            "skipped": [1],
            "busy": [1, False],
            "exitstatus": [2],
            "owner_exitcode": [1, False],
            "stopped": [[0, 0]],
            "unexpected": [1],
            "before": [{}],
            "after": [{**original["after"], "data": [0, 0]}],
        }.items():
            for value in values:
                with self.subTest(key=key, value=value):
                    path.write_text(json.dumps({**original, key: value}), encoding="ascii")
                    with self.assertRaises(ValueError):
                        run.retire()
                    self.assertTrue((data / "global/pg_control").is_file())
                    self.assertTrue((other / "data/global/pg_control").is_file())
        path.unlink()
        with self.assertRaises((ValueError, OSError)):
            run.retire()

    def test_rejects_incomplete_or_mismatched_xml_even_after_a_clean_exit(self):
        run, area, data = self.make_run()
        report = area / "results.xml"
        xml = report.read_text(encoding="ascii")
        for bad in [
            "",
            xml[:-6],
            xml.replace('tests="2"', 'tests="3"'),
            xml.replace('name="two"', 'name="one"'),
            xml.replace('name="two"/>', 'name="two"><skipped/></testcase>'),
            xml.replace('name="two"/>', 'name="two"><failure/></testcase>'),
            xml.replace('errors="0"', 'errors="1"'),
            xml.replace('skipped="0"', 'skipped="1"'),
            xml.replace('<testcase classname="a" name="one"/>', ""),
        ]:
            with self.subTest(bad=bad):
                report.write_text(bad, encoding="ascii")
                with self.assertRaises(ValueError):
                    run.retire()
                self.assertTrue(data.is_dir())

    def test_holds_changed_busy_and_unexpected_trees(self):
        for relative in [
            "postmaster.pid",
            "standby.signal",
            "pg_tblspc/1234",
            "base/5/notes.txt",
            "other",
        ]:
            with self.subTest(relative=relative):
                run, area, data = self.make_run()
                (data / relative).touch()
                with self.assertRaises(ValueError):
                    run.retire()
                self.assertTrue((data / relative).exists())
        for part in ["stopped", "data", "cluster", "work", "run"]:
            with self.subTest(part=part):
                run, area, data = self.make_run()
                target = {
                    "stopped": data.parent / "stopped",
                    "data": data,
                    "cluster": data.parent,
                    "work": area / "work",
                    "run": area,
                }[part]
                saved = target.with_name("saved")
                target.rename(saved)
                if saved.is_file():
                    target.touch()
                else:
                    target.mkdir()
                with self.assertRaises((ValueError, OSError)):
                    run.retire()
                self.assertTrue(saved.exists())
                self.assertTrue(target.exists())

    def test_unknown_entries_are_rejected_even_with_postgres_names(self):
        for name in ("1234", "base/5/pg_control", "global/PG_VERSION", "pg_wal/1234"):
            with self.subTest(name=name):
                run, _, data = self.make_run()
                (data / name).touch()
                with self.assertRaises(ValueError):
                    run.retire()
                self.assertTrue((data / name).exists())
                self.assertTrue((data / "global/pg_control").exists())

    def test_never_removes_a_late_arrival_or_its_replacement(self):
        for replace in (False, True):
            run, area, data = self.make_run()
            expected = data / "base/5/999"
            late = expected if replace else data / "base/5/111"
            original = run._confirmed_data
            confirmed = 0

            def after_inspection(original=original, replace=replace, expected=expected, area=area, late=late):
                nonlocal confirmed
                result = original()
                confirmed += 1
                if confirmed == 2:
                    if replace:
                        expected.rename(area / "old")
                    late.write_bytes(b"late")
                return result

            with (
                self.subTest(replace=replace),
                patch.object(run, "_confirmed_data", side_effect=after_inspection),
                self.assertRaises((OSError, ValueError)),
            ):
                run.retire()
            self.assertEqual(late.read_bytes(), b"late")
            self.assertTrue((area / "results.xml").is_file())

    def test_midway_interruption_keeps_the_rest_and_warns_against_reuse(self):
        run, area, data = self.make_run()
        seen = []
        unlink = os.unlink

        def fail_second(path, *args, **kwargs):
            seen.append(Path(path))
            if len(seen) == 2:
                raise PermissionError("held")
            return unlink(path, *args, **kwargs)

        output = io.StringIO()
        with (
            patch("os.unlink", side_effect=fail_second),
            contextlib.redirect_stdout(output),
        ):
            self.assertEqual(run.finish(), 1)
        self.assertEqual(len(seen), 2)
        self.assertFalse(seen[0].exists())
        self.assertTrue(seen[1].is_file())
        self.assertIn("do not reuse", output.getvalue().lower())
        self.assertTrue((area / "cluster-proof.json").is_file())
        self.assertTrue((area / "results.xml").is_file())
        self.assertTrue(data.exists())

    def test_rejects_redirect_even_on_filesystems_without_link_creation_rights(self):
        import stat

        from cluster_retirement import read_identity

        with patch("pathlib.Path.lstat") as inspect:
            inspect.return_value.st_mode = stat.S_IFDIR
            inspect.return_value.st_file_attributes = stat.FILE_ATTRIBUTE_REPARSE_POINT
            with self.assertRaises(ValueError):
                read_identity(Path.cwd())

    def test_refuses_preexisting_results_and_other_roots(self):
        from cluster_retirement import PilotRun

        _, area, data = self.make_run()
        root = area.parents[2]
        other = root / "tmp/unrelated"
        other.mkdir()
        for target in (area, other, root, Path("tmp/checks/run01")):
            with self.subTest(target=target), self.assertRaises(ValueError):
                PilotRun.capture(root, target)
        self.assertTrue(data.exists())

    def test_rejects_invalid_options_before_starting_a_worker(self):
        for args in [
            ["pilot", "pilot_tests/a.py"],
            ["pilot", "pilot_tests/a.py", "--retire-passed"],
            ["pilot", "pilot_tests/a.py", "--results", "noRetire"],
            ["python", "tests/a.py", "--retire-passed", "--results", "unrelated"],
        ]:
            with (
                self.subTest(args=args),
                patch.object(sys, "argv", ["check", *args, "--retire-cluster-data"]),
                patch("serial_check.subprocess.run") as child,
                contextlib.redirect_stderr(io.StringIO()),
                self.assertRaises(SystemExit),
            ):
                main()
            child.assert_not_called()

    @unittest.skipUnless(os.name == "nt", "This test owner only runs on Windows")
    def test_explicit_cleanup_keeps_exit_code_and_reports_incomplete_removal(self):
        import subprocess

        for mode, result in [
            ("ok", 0),
            ("failed", 8),
            ("incomplete", 0),
            ("locked", 1),
            ("off", 0),
        ]:
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as temp:
                root = Path(temp).resolve()
                area = root / "tmp/checks/trial"

                def simulate(command, *, mode=mode, area=area, **kwargs):
                    self.assertEqual("--retire-cluster-data" in command, mode != "off")
                    populate(area)
                    if mode == "incomplete":
                        (area / "cluster-proof.json").unlink()
                    return subprocess.CompletedProcess(command, 8 if mode == "failed" else 0)

                args = [
                    "check",
                    "pilot",
                    "pilot_tests/a.py",
                    "--results",
                    "trial",
                    "--retire-passed",
                ]
                if mode != "off":
                    args.append("--retire-cluster-data")
                output = io.StringIO()
                with (
                    patch("serial_check.ROOT", root),
                    patch("serial_check.tempfile.gettempdir", return_value=str(root)),
                    patch("serial_check.windows_memory", return_value=(8000, 8000)),
                    patch("serial_check.subprocess.run", side_effect=simulate),
                    patch.object(sys, "argv", args),
                    contextlib.redirect_stderr(output),
                    contextlib.redirect_stdout(output),
                    contextlib.ExitStack() as stack,
                ):
                    if mode == "locked":
                        stack.enter_context(
                            patch(
                                "os.unlink",
                                side_effect=PermissionError("held"),
                            )
                        )
                    self.assertEqual(main(), result)
                self.assertEqual((area / "work/owned-pilot-postgres0/data").exists(), mode != "ok")
                self.assertTrue((area / "results.xml").is_file())
                if mode == "locked":
                    self.assertIn("cleanup failed", output.getvalue().lower())
