"""Check the voluntary workstation gate from independent local processes."""

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from serial_check import budget, child_environment, job, reserve


class SingleCheckTests(unittest.TestCase):
    def test_archive_only_happens_on_an_admitted_desktop_rebuild(self):
        from serial_check import main

        with (
            tempfile.TemporaryDirectory() as temp,
            patch("serial_check.ROOT", Path(temp)),
            patch("serial_check.tempfile.gettempdir", return_value=temp),
            patch("serial_check.windows_memory", return_value=(700, 1800)) as free,
            patch("serial_check.subprocess.run") as child,
            patch("serial_check.desktop_receipt") as loader,
            patch("sys.stdout"),
            patch("sys.stderr"),
        ):
            receipt = loader.return_value
            args = ["run", "build", "--reuse", "--compact", "--archive-previous"]
            with patch.object(sys, "argv", args):
                self.assertEqual(main(), 0)
                receipt.verify.side_effect = ValueError("missing preview")
                self.assertEqual(main(), 75)
                child.assert_not_called()
                receipt.begin_build.assert_not_called()
                free.return_value = (5000, 6000)
                child.side_effect = OSError("compiler missing")
                with self.assertRaises(OSError):
                    main()
                self.assertTrue(receipt.begin_build.call_args.kwargs["archive_previous"])
                receipt.finish_build.assert_called_once_with(receipt.begin_build.return_value, None)
                self.assertEqual(child.call_args.args[0], job("build", [])[1])
            child.reset_mock()
            receipt.reset_mock()
            for other in (
                ["browser"],
                ["unit"],
                ["types"],
                ["build", "--results", "bad"],
            ):
                with (
                    patch.object(sys, "argv", ["run", *other, "--archive-previous"]),
                    self.assertRaises(SystemExit),
                ):
                    main()
            child.assert_not_called()
            receipt.begin_build.assert_not_called()

    def test_low_peak_build_and_browser_compare_the_same_receipt_without_sharing_heaps(
        self,
    ):
        from serial_check import main

        with (
            tempfile.TemporaryDirectory() as temp,
            patch("serial_check.ROOT", Path(temp)),
            patch("serial_check.tempfile.gettempdir", return_value=temp),
            patch("serial_check.windows_memory", return_value=(2000, 2350)) as free,
            patch("serial_check.subprocess.run") as child,
            patch("serial_check.desktop_receipt") as loader,
            patch("sys.stdout"),
            patch("sys.stderr"),
        ):
            receipt = loader.return_value
            child.return_value.returncode = 0
            build = ["run", "build", "--compact"]
            small = [*build, "--low-peak"]
            browser = [
                "run",
                "browser",
                "tests/e2e/service-inventory.spec.ts",
                "--compact",
            ]
            with patch.object(sys, "argv", build):
                self.assertEqual(main(), 75)
            child.assert_not_called()
            with patch.object(sys, "argv", small):
                self.assertEqual(main(), 0)
            root, compiler, env = receipt.begin_build.call_args.args
            self.assertEqual(compiler, job("build", [])[1])
            self.assertEqual(child.call_args.kwargs["env"], env)
            self.assertIn("--max-old-space-size=1280", env["NODE_OPTIONS"])
            self.assertEqual(env["GOMAXPROCS"], "1")
            self.assertEqual(env["GOMEMLIMIT"], "184MiB")
            self.assertEqual(env["GOGC"], "32")
            self.assertEqual(env["UV_THREADPOOL_SIZE"], "1")
            receipt.finish_build.assert_called_once_with(receipt.begin_build.return_value, 0)
            child.reset_mock()
            for command in ([*small, "--reuse"], [*browser, "--low-peak"]):
                with patch.object(sys, "argv", command):
                    self.assertEqual(main(), 0)
                receipt.verify.assert_called_once_with(root, compiler, env)
                receipt.verify.reset_mock()
            child.assert_called_once()
            self.assertIn(
                "--max-old-space-size=832",
                child.call_args.kwargs["env"]["NODE_OPTIONS"],
            )
            browser_env = child.call_args.kwargs["env"]
            for name in ("GOGC", "GOMEMLIMIT"):
                self.assertEqual(browser_env.get(name), os.environ.get(name))
            child.reset_mock()
            receipt.verify.side_effect = ValueError("wrong profile")
            with patch.object(sys, "argv", browser), self.assertRaises(SystemExit):
                main()
            self.assertIn(
                "--max-old-space-size=1536",
                receipt.verify.call_args.args[2]["NODE_OPTIONS"],
            )
            child.assert_not_called()
            receipt.reset_mock()
            for capacity in ((1791, 4000), (3000, 2303)):
                free.return_value = capacity
                with patch.object(sys, "argv", small):
                    self.assertEqual(main(), 75)
            receipt.verify.assert_not_called()
            child.assert_not_called()

    def test_low_peak_cannot_change_a_release_or_an_unrelated_job(self):
        from serial_check import main

        with patch("serial_check.subprocess.run") as child, patch("sys.stderr"):
            for command in (
                ["build"],
                ["browser", "tests/e2e/service-inventory.spec.ts"],
                [
                    "browser",
                    "tests/e2e/historical-mrp.spec.ts",
                    "--compact",
                    "--in-memory",
                ],
                ["types", "--compact"],
                ["type-slice", "1/8", "--compact"],
                ["training", "--compact"],
                ["capture", "--compact"],
                ["unit", "--compact"],
                ["native"],
            ):
                with (
                    patch.object(sys, "argv", ["run", *command, "--low-peak"]),
                    self.assertRaises(SystemExit),
                ):
                    main()
            child.assert_not_called()

    def test_reuse_checks_the_preview_separately_from_compiler_admission(self):
        from serial_check import main

        with (
            tempfile.TemporaryDirectory() as temp,
            patch("serial_check.ROOT", Path(temp)),
            patch("serial_check.tempfile.gettempdir", return_value=temp),
            patch("serial_check.windows_memory") as memory,
            patch("serial_check.subprocess.run") as child,
            patch("serial_check.desktop_receipt") as loader,
            patch("sys.stdout"),
            patch("sys.stderr"),
        ):
            receipt = loader.return_value
            for profile in ([], ["--compact"], ["--compact", "--low-peak"]):
                for available in ((256, 768), (900, 1750)):
                    with self.subTest(profile=profile, available=available):
                        memory.side_effect = None
                        memory.return_value = available
                        build = ["run", "build", *profile]
                        receipt.verify.side_effect = None
                        receipt.reset_mock()
                        with patch.object(sys, "argv", build):
                            self.assertEqual(main(), 75)
                        receipt.verify.assert_not_called()
                        with patch.object(sys, "argv", [*build, "--reuse"]):
                            self.assertEqual(main(), 0)
                        receipt.verify.assert_called_once()
                        receipt.verify.side_effect = ValueError("different profile")
                        receipt.verify.reset_mock()
                        with patch.object(sys, "argv", [*build, "--reuse"]):
                            self.assertEqual(main(), 75)
                        receipt.verify.assert_called_once()
                        receipt.begin_build.assert_not_called()
                        receipt.finish_build.assert_not_called()
                        child.assert_not_called()
            receipt.verify.side_effect = ValueError("changed source")
            # A slow check may consume the memory that was free at the start.
            memory.side_effect = [(4096, 4096), (500, 990)]
            with patch.object(sys, "argv", ["run", "build", "--reuse"]):
                self.assertEqual(main(), 75)
            receipt.begin_build.assert_not_called()
            child.assert_not_called()

    def test_verified_preview_reuses_only_a_matching_compiler_and_a_fresh_output(self):
        from serial_check import main

        with (
            tempfile.TemporaryDirectory() as temp,
            patch("serial_check.ROOT", Path(temp)),
            patch("serial_check.tempfile.gettempdir", return_value=temp),
            patch("serial_check.windows_memory", return_value=(4096, 4096)),
            patch("serial_check.subprocess.run") as child,
            patch("serial_check.desktop_receipt", create=True) as loader,
            patch("sys.stdout"),
            patch("sys.stderr"),
        ):
            check = loader.return_value
            child.return_value.returncode = 13
            build = ["run", "build", "--compact"]
            reuse = [*build, "--reuse"]
            browser = [
                "run",
                "browser",
                "tests/e2e/service-inventory.spec.ts",
                "--compact",
            ]

            # An ordinary build always compiles. An unsuccessful compiler must
            # invalidate previous evidence and propagate its actual status.
            with patch.object(sys, "argv", build):
                self.assertEqual(main(), 13)
            check.begin_build.assert_called_once()
            check.finish_build.assert_called_once_with(check.begin_build.return_value, 13)
            check.verify.assert_not_called()
            root, args, env = check.begin_build.call_args.args
            self.assertEqual(root, Path(temp))
            self.assertEqual(args, child.call_args.args[0])
            self.assertEqual(env, child.call_args.kwargs["env"])
            self.assertIn("--max-old-space-size=1536", env["NODE_OPTIONS"])
            child.reset_mock()
            check.reset_mock()
            with patch.object(sys, "argv", reuse):
                self.assertEqual(main(), 0)
            check.verify.assert_called_once_with(root, args, env)
            check.begin_build.assert_not_called()
            child.assert_not_called()

            check.reset_mock()
            check.verify.side_effect = ValueError("stale desktop")
            with patch.object(sys, "argv", [*browser, "--results", "stale"]):
                with self.assertRaises(SystemExit) as stopped:
                    main()
                self.assertEqual(stopped.exception.code, 2)
            check.verify.assert_called_once_with(root, args, env)
            self.assertFalse((root / "tmp/checks/stale").exists())
            child.assert_not_called()
            with patch.object(sys, "argv", reuse):
                child.return_value.returncode = 0
                self.assertEqual(main(), 0)
            check.begin_build.assert_called_once_with(root, args, env, archive_previous=False)
            check.finish_build.assert_called_once_with(check.begin_build.return_value, 0)
            child.assert_called_once()

            check.reset_mock()
            check.verify.side_effect = None
            child.reset_mock()
            with patch.object(sys, "argv", browser):
                self.assertEqual(main(), 0)
            check.verify.assert_called_once_with(root, args, env)
            self.assertIn(
                "--max-old-space-size=832",
                child.call_args.kwargs["env"]["NODE_OPTIONS"],
            )
            child.assert_called_once()

    def test_preview_never_changes_standalone_checks_or_bypasses_resource_limits(self):
        from serial_check import main

        with (
            tempfile.TemporaryDirectory() as temp,
            patch("serial_check.ROOT", Path(temp)),
            patch("serial_check.tempfile.gettempdir", return_value=temp),
            patch("serial_check.windows_memory", return_value=(4096, 4096)) as memory,
            patch("serial_check.subprocess.run") as child,
            patch("serial_check.desktop_receipt", create=True) as loader,
            patch("sys.stdout"),
            patch("sys.stderr"),
        ):
            args = ["run", "browser", "tests/e2e/historical-mrp.spec.ts", "--in-memory"]
            child.return_value.returncode = 0
            with patch.object(sys, "argv", args):
                self.assertEqual(main(), 0)
            child.assert_called_once()
            for disallowed in (
                [*args, "--reuse"],
                ["run", "build", "--reuse", "--results", "bad"],
            ):
                with patch.object(sys, "argv", disallowed), self.assertRaises(SystemExit):
                    main()
            memory.return_value = (50, 80)
            with patch.object(sys, "argv", ["run", "build", "--compact", "--reuse"]):
                self.assertEqual(main(), 75)
            loader.assert_not_called()
            child.assert_called_once()

    def test_disposable_pilot_checks_require_explicit_results_and_never_change_other_runs(
        self,
    ):
        import contextlib
        import io

        from serial_check import main

        plugin = "pilot_tests.finished_policy"
        selection = "pilot_tests/example.py"
        with (
            tempfile.TemporaryDirectory() as temp,
            patch("serial_check.tempfile.gettempdir", return_value=temp),
            patch("serial_check.ROOT", Path(temp)),
            patch("serial_check.windows_memory", return_value=(8000, 8000)),
            patch("serial_check.subprocess.run") as child,
            patch.dict(os.environ, {"PYTEST_PLUGINS": plugin}),
        ):
            child.return_value.returncode = 19
            for args in (
                ["pilot", selection],
                ["python", "tests/example.py", "--results", "normal"],
                ["pilot", selection, "--results", "../old"],
                ["pilot", selection, "--results", "a" * 90],
            ):
                with (
                    patch.object(sys, "argv", ["check", *args, "--retire-passed"]),
                    contextlib.redirect_stderr(io.StringIO()),
                    self.assertRaises(SystemExit),
                ):
                    main()
                child.assert_not_called()

            for enabled, label in (
                (False, "keep"),
                (True, "release"),
                (False, "again"),
            ):
                extra = ["--retire-passed"] if enabled else []
                argv = ["check", "pilot", selection, "--results", label, *extra]
                with patch.object(sys, "argv", argv):
                    self.assertEqual(main(), 19)
                command = child.call_args.args[0]
                self.assertIn(selection, command)
                self.assertEqual(command.count(plugin), int(enabled))
                self.assertEqual(command.count("--retire-passed"), int(enabled))
                if enabled:
                    self.assertEqual(command[command.index(plugin) - 1], "-p")
                self.assertIn("--timeout=260", command)
                self.assertIn("--junitxml", command)
                work = Path(temp) / "tmp" / "checks" / label / "work"
                self.assertEqual(command[command.index("--basetemp") + 1], str(work))
                self.assertEqual(os.environ["PYTEST_PLUGINS"], plugin)
            self.assertEqual(child.call_count, 3)
            with (
                patch.object(sys, "argv", argv + ["--retire-passed"]),
                contextlib.redirect_stderr(io.StringIO()),
                self.assertRaises(SystemExit),
            ):
                main()
            self.assertEqual(child.call_count, 3)

    def test_native_fixtures_share_one_locked_restore_and_cannot_be_filtered(self):
        import xml.etree.ElementTree as ET

        from serial_check import ROOT

        cwd, command, size = job("native-fixtures", [])
        self.assertEqual((cwd, size), (ROOT, "standard"))
        self.assertEqual(command[1:3], ["msbuild", "scripts/quality/native-fixtures.proj"])
        self.assertIn("-restore", command)
        for switch in (
            "-p:RestoreLockedMode=true",
            "-p:Configuration=Release",
            "-p:UseSharedCompilation=false",
            "-nr:false",
            "-t:Build",
            "-m:1",
        ):
            self.assertIn(switch, command)
        cfg = ROOT / "scripts/quality/native-offline.config"
        self.assertIn(f"-p:RestoreConfigFile={cfg}", command)
        self.assertEqual([e.tag for e in ET.parse(cfg).findall("./packageSources/*")], ["clear"])
        with self.assertRaises(ValueError):
            job("native-fixtures", ["scripts/service/setup-host/SetupHost.csproj"])

    def test_fixture_compile_respects_busy_exit_and_propagates_failed_build(self):
        from serial_check import main

        with (
            tempfile.TemporaryDirectory() as temp,
            patch("serial_check.tempfile.gettempdir", return_value=temp),
            patch.object(sys, "argv", ["serial_check.py", "native-fixtures"]),
            patch("serial_check.windows_memory", return_value=(650, 4000)) as available,
            patch("serial_check.subprocess.run") as run,
        ):
            run.return_value.returncode = 17
            self.assertEqual(main(), 17)
            run.assert_called_once()
            env = run.call_args.kwargs["env"]
            self.assertEqual(env["MSBUILDDISABLENODEREUSE"], "1")
            self.assertEqual(env["DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE"], "true")
            self.assertEqual(env["NUGET_CERT_REVOCATION_MODE"], "offline")
            run.reset_mock()
            available.return_value = (635, 4000)
            self.assertEqual(main(), 75)
            run.assert_not_called()

    def test_native_uses_companion_configuration_independently_of_packaging(self):
        import json

        from serial_check import FRONTEND, main

        config = json.loads((FRONTEND / "src-tauri/tauri.companion.conf.json").read_text(encoding="utf-8"))
        self.assertIsNone(config["bundle"]["resources"])
        with (
            tempfile.TemporaryDirectory() as temp,
            patch("serial_check.tempfile.gettempdir", return_value=temp),
            patch("serial_check.windows_memory", return_value=(8000, 8000)),
            patch("serial_check.subprocess.run") as child,
            patch.dict(os.environ, {}, clear=False),
        ):
            child.return_value.returncode = 13
            for name in (
                "TAURI_CONFIG",
                "COMPANION_VAULT_READER_SHA256",
                "COMPANION_TRANSLATION_MANIFEST_SHA256",
            ):
                os.environ.pop(name, None)
            for inherited in (
                {},
                {
                    "TAURI_CONFIG": '{"bundle":{"resources":["other-app.exe"]}}',
                    "COMPANION_VAULT_READER_SHA256": "1" * 64,
                    "COMPANION_TRANSLATION_MANIFEST_SHA256": "2" * 64,
                },
            ):
                with (
                    patch.dict(os.environ, inherited),
                    patch.object(sys, "argv", ["check", "native", "sample"]),
                ):
                    self.assertEqual(main(), 13)
                    options = child.call_args.kwargs
                    args = child.call_args.args[0]
                    self.assertEqual(options["cwd"], FRONTEND / "src-tauri")
                    self.assertEqual(json.loads(options["env"]["TAURI_CONFIG"]), config)
                    self.assertNotIn("COMPANION_VAULT_READER_SHA256", options["env"])
                    self.assertNotIn("COMPANION_TRANSLATION_MANIFEST_SHA256", options["env"])
                    for value in (
                        "--lib",
                        "--offline",
                        "--locked",
                        "--jobs=1",
                        "companion-service-release",
                        "sample",
                        "--test-threads=1",
                    ):
                        self.assertIn(value, args)
                    self.assertEqual(os.environ.get("TAURI_CONFIG"), inherited.get("TAURI_CONFIG"))
            with patch.object(sys, "argv", ["check", "rust", "sample"]):
                self.assertEqual(main(), 13)
                self.assertNotIn("TAURI_CONFIG", child.call_args.kwargs["env"])
                self.assertNotIn("companion-service-release", child.call_args.args[0])

    def test_cargo_result_groups_select_one_library_with_clean_child_roles(self):
        from serial_check import FRONTEND, main

        with (
            tempfile.TemporaryDirectory() as temp,
            patch("serial_check.ROOT", Path(temp)),
            patch("serial_check.tempfile.gettempdir", return_value=temp),
            patch("serial_check.windows_memory", return_value=(8000, 8000)),
            patch("serial_check.subprocess.run") as child,
            patch.dict(
                os.environ,
                COMPANION_PRACTICE_TREE_TEST="child",
                COMPANION_PRACTICE_EOF_TEST="1",
            ),
        ):
            child.return_value.returncode = 7
            for tag, kind, names in (
                ("native-one", "native", ["tests::one"]),
                (
                    "native-many",
                    "native",
                    ["tests::one", "practice::preview_location_tests::two"],
                ),
                (
                    "pilot-many",
                    "rust",
                    ["card_image::tests::item", "employee::tests::two"],
                ),
                ("employee", "rust", ["employee::tests::two"]),
                ("previous", "rust", ["library::tests::item"]),
            ):
                with patch.object(sys, "argv", ["check", kind, *names, "--results", tag]):
                    self.assertEqual(main(), 7)
                options = child.call_args.kwargs
                args = child.call_args.args[0]
                group = [] if tag == "previous" else ["--group", kind]
                self.assertEqual(args[2:-2], ["scripts/quality/cargo_case.py", *group, *names])
                self.assertEqual(options["cwd"], Path(temp))
                self.assertNotIn("COMPANION_PRACTICE_TREE_TEST", options["env"])
                self.assertNotIn("COMPANION_PRACTICE_EOF_TEST", options["env"])
                if kind == "native":
                    self.assertEqual(
                        options["env"]["TAURI_CONFIG"],
                        (FRONTEND / "src-tauri/tauri.companion.conf.json").read_text(encoding="utf-8"),
                    )
            child.reset_mock()
            for names in (
                [],
                ["tests::one"] * 2,
                ["tests::a", "not_valid"],
                ["employee::tests::two"],
            ):
                with (
                    patch.object(sys, "argv", ["check", "native", *names, "--results", "bad"]),
                    self.assertRaises(SystemExit),
                ):
                    main()
            child.assert_not_called()
            self.assertFalse((Path(temp) / "tmp/checks/bad").exists())

    def test_standalone_rust_check_compiles_the_selected_module_only(self):
        source = "apps/aerial-book-builder/src-tauri/src/webview_visibility.rs"
        cwd, command, size = job("rust-module", [source])
        self.assertTrue((cwd / source).is_file())
        self.assertEqual(command[-1], source)
        self.assertNotIn("cargo", command)
        self.assertIn("scripts/quality/rust_module.py", command)
        self.assertEqual(size, "small")
        for bad in ([], ["lib.rs"], ["../m.rs"], [source, source], [source + ".exe"]):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                job("rust-module", bad)

    def test_rust_results_require_an_exact_unique_pass_in_the_compiled_file(self):
        from rust_module import checked_suite

        path = "apps/aerial-book-builder/src-tauri/src/webview_visibility.rs"
        source = "#[test]\nfn safe() {}\n#[test]\nfn other() {}"
        output = (
            "\nrunning 2 tests\ntest tests::other ... ok\ntest tests::safe ... ok\n\n"
            "test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; "
            "0 filtered out; finished in 0.10s\n"
        )
        suite = checked_suite(output, path, source)
        self.assertEqual(
            [(item.get("name"), item.get("file")) for item in suite.findall("testcase")],
            [("other", path), ("safe", path)],
        )
        for bad in (
            "",
            output.partition("test result:")[0],
            output.replace("test tests::other ... ok", ""),
            output.replace("other ... ok", "other ... ignored"),
            output.replace("2 passed", "1 passed"),
            output.replace("other ... ok", "other ... FAILED"),
            output.replace("other ... ok", "safe ... ok"),
            output.replace("other ... ok", "foreign ... ok"),
            output.replace("0 filtered out", "1 filtered out"),
            output.replace("running 2 tests", "running 1 test"),
        ):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                checked_suite(bad, path, source)
        with self.assertRaises(ValueError):
            checked_suite(output, path, source + "\n#[test]\nfn safe() {}")

    def test_another_process_cannot_join_a_busy_session_even_from_a_different_worktree(
        self,
    ):
        code = (
            "from pathlib import Path\n"
            "import sys\n"
            "sys.path.insert(0, sys.argv[1])\n"
            "from serial_check import reserve, Busy\n"
            "try:\n"
            "    with reserve(Path(sys.argv[2])):\n"
            "        pass\n"
            "except Busy:\n"
            "    raise SystemExit(75)\n"
        )
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "run.lock"

            def check():
                return subprocess.run(
                    [
                        sys.executable,
                        "-IBS",
                        "-c",
                        code,
                        str(Path(__file__).resolve().parent),
                        str(path),
                    ],
                    check=False,
                    cwd=root,
                    timeout=15,
                ).returncode

            for fail in (False, True):
                try:
                    with reserve(path):
                        self.assertEqual(check(), 75)
                        if fail:
                            raise InterruptedError()
                except InterruptedError:
                    pass
                self.assertEqual(check(), 0)

    def test_worker_limits_apply_to_the_child_only_and_use_an_empty_source(self):
        with patch.dict(
            os.environ,
            {
                "CARGO_BUILD_JOBS": "32",
                "PCMRP_DATA_PATH": "sensitive",
                "PYTEST_ADDOPTS": "-n 8",
            },
        ):
            settings = child_environment()
            self.assertEqual(settings["CARGO_BUILD_JOBS"], "1")
            self.assertEqual(settings["RAYON_NUM_THREADS"], "1")
            self.assertNotIn("PYTEST_ADDOPTS", settings)
            self.assertEqual(Path(settings["PCMRP_DATA_PATH"]).name, "no-data")
            self.assertEqual(os.environ["CARGO_BUILD_JOBS"], "32")
            self.assertEqual(os.environ["PCMRP_DATA_PATH"], "sensitive")

    def test_compact_build_caps_the_child_heap_and_preserves_the_test_or_build(self):
        from serial_check import compact_job

        for kind in (
            "unit",
            "types",
            "helpers",
            "lint",
            "build",
            "browser",
            "mobile",
            "posted",
            "training",
            "capture",
        ):
            file = {
                "browser": "tests/e2e/a.spec.ts",
                "mobile": "src/station/station.browser.mjs",
            }.get(kind)
            folder, command, size = job(kind, [file] if file else [])
            original = (folder, list(command), size)
            env = {"NODE_OPTIONS": "--max-old-space-size=6000"}
            compiler = kind in {"types", "build"}
            self.assertEqual(compact_job(kind, env), "compiler" if compiler else "compact")
            self.assertIn(f"--max-old-space-size={1536 if compiler else 832}", env["NODE_OPTIONS"])
            self.assertIn("--max-semi-space-size=4", env["NODE_OPTIONS"])
            self.assertNotIn("6000", env["NODE_OPTIONS"])
            self.assertEqual(original, job(kind, [file] if file else []))
        self.assertFalse(budget("compact", 256, 5000))
        self.assertFalse(budget("compact", 1900, 1200))
        self.assertTrue(budget("compact", 640, 2000))
        self.assertFalse(budget("compiler", 500, 5000))
        self.assertFalse(budget("compiler", 720, 2500))
        self.assertTrue(budget("compiler", 720, 2700))
        for kind in ("pilot", "python", "rust", "native", "other"):
            with self.assertRaises(ValueError):
                compact_job(kind, {})

    def test_narrower_memory_budget_never_admits_an_extra_job(self):
        for kind in ("small", "standard", "compact", "compiler", "large"):
            for available in (0, 190, 385, 800, 1200, 1650, 3200):
                for commit in (0, 640, 1600, 3000, 6000):
                    if budget(kind, available, commit):
                        self.assertTrue(budget(kind, available + 1, commit + 1))
                        self.assertTrue(budget("small", available, commit))
                    else:
                        self.assertFalse(budget("large", available, commit))
            self.assertFalse(budget(kind, 0, 6000))
            self.assertFalse(budget(kind, 1500, 0))
            self.assertTrue(budget(kind, 8192, 8192))

    def test_isolated_browser_job_cannot_reuse_an_unrelated_server(self):
        args = job("browser", ["tests/e2e/service-inventory.spec.ts"])[1]
        self.assertIn("--config=playwright.detached.config.ts", args)
        self.assertIn("--workers=1", args)
        with self.assertRaises(ValueError):
            job("browser", [])
        for preset in ("capture", "posted", "training"):
            args = job(preset, [])[1]
            self.assertIn(f"vite.{preset}.config.ts", args)
        with self.assertRaises(ValueError):
            job("mobile", ["src/capture/helper.mjs"])
        args = job("mobile", ["src/capture/capture.browser.mjs"])[1]
        self.assertIn("--test-concurrency=1", args)
        self.assertIn("--test-threads=1", job("native", [])[1])
        self.assertIn("--offline", job("native", [])[1])
        self.assertIn("--jobs=1", job("native", [])[1])

    def test_only_reviewed_standalone_examples_can_skip_the_preview(self):
        dashboard = "tests/e2e/historical-dashboard.spec.ts"
        mrp = "tests/e2e/historical-mrp.spec.ts"
        service = "tests/e2e/service-inventory.spec.ts"
        standalone = [
            dashboard,
            mrp,
            "tests/e2e/historical-breakdown.spec.ts",
            "tests/e2e/historical-print.spec.ts",
            "tests/e2e/historical-scope.spec.ts",
        ]
        for selected in [[name] for name in standalone] + [
            standalone,
            list(reversed(standalone)),
        ]:
            with self.subTest(selected=selected):
                _, args, size = job("browser", selected, in_memory=True)
                self.assertIn("--config=playwright.historical.config.ts", args)
                self.assertIn("--workers=1", args)
                self.assertEqual(args[-len(selected) :], selected)
                self.assertEqual(size, "large")
                self.assertIn(
                    "--config=playwright.detached.config.ts",
                    job("browser", selected)[1],
                )
        for selected in (
            [],
            [dashboard, dashboard],
            [dashboard, service],
            [*standalone, service],
            [service],
            ["tests/e2e/historical-extra.spec.ts"],
            [mrp + ".spec.ts"],
        ):
            with self.subTest(selected=selected), self.assertRaises(ValueError):
                job("browser", selected, in_memory=True)
        with self.assertRaises(ValueError):
            job("unit", [], in_memory=True)

    def test_no_preview_keeps_the_single_job_memory_and_evidence_guards(self):
        from serial_check import main

        spec = "tests/e2e/historical-dashboard.spec.ts"
        with (
            tempfile.TemporaryDirectory() as temp,
            patch("serial_check.ROOT", Path(temp)),
            patch("serial_check.tempfile.gettempdir", return_value=temp),
            patch("serial_check.windows_memory", return_value=(400, 4000)) as ram,
            patch("serial_check.subprocess.run") as child,
            patch("sys.stderr"),
        ):
            args = [
                "run",
                "browser",
                spec,
                "--compact",
                "--in-memory",
                "--results",
                "test-only",
            ]
            with (
                patch.object(
                    sys,
                    "argv",
                    [*args[:3], "tests/e2e/service-inventory.spec.ts", *args[3:]],
                ),
                self.assertRaises(SystemExit),
            ):
                main()
            ram.assert_not_called()
            with patch.object(sys, "argv", args):
                self.assertEqual(main(), 75)
                self.assertFalse((Path(temp) / "tmp").exists())
                child.assert_not_called()
                ram.return_value = (1024, 4000)
                with reserve(Path(temp) / "pcmrp-companion-validation-v1.lock"):
                    self.assertEqual(main(), 75)
                child.assert_not_called()
                child.return_value.returncode = 0
                self.assertEqual(main(), 0)
                self.assertIn("--config=playwright.historical.config.ts", child.call_args.args[0])
                env = child.call_args.kwargs["env"]
                self.assertEqual(env["COMPANION_DETACHED_RESULTS"], "test-only")
                self.assertIn("--max-old-space-size=", env["NODE_OPTIONS"])
                with self.assertRaises(SystemExit):
                    main()
                child.assert_called_once()

    def test_browser_results_go_only_to_the_reserved_local_directory(self):
        from serial_check import main

        spec = "tests/e2e/service-inventory.spec.ts"
        key = "COMPANION_DETACHED_RESULTS"
        with (
            tempfile.TemporaryDirectory() as temp,
            patch("serial_check.ROOT", Path(temp)),
            patch("serial_check.tempfile.gettempdir", return_value=temp),
            patch("serial_check.windows_memory", return_value=(4096, 4096)),
            patch.dict(
                os.environ,
                {key: "unrelated-folder", "COMPANION_DETACHED_LESSON": "other"},
            ),
            patch("serial_check.desktop_receipt", create=True),
            patch("serial_check.subprocess.run") as child,
            patch.object(sys, "argv", ["run", "browser", spec, "--results", "checked"]),
        ):
            self.assertFalse(key in child_environment())
            self.assertNotIn("COMPANION_DETACHED_LESSON", child_environment())
            child.return_value.returncode = 0
            self.assertEqual(main(), 0)
            self.assertTrue((Path(temp) / "tmp/checks/checked").is_dir())
            self.assertEqual(child.call_args.kwargs["env"][key], "checked")
            self.assertIn("--workers=1", child.call_args.args[0])
            with patch("sys.stderr"), self.assertRaises(SystemExit):
                main()
            child.assert_called_once()

    def test_a_skipped_check_cannot_create_evidence_or_start_a_child(self):
        from serial_check import main

        with (
            tempfile.TemporaryDirectory() as temp,
            patch("serial_check.ROOT", Path(temp)),
            patch("serial_check.tempfile.gettempdir", return_value=temp),
            patch("serial_check.windows_memory", return_value=(120, 8000)),
            patch("serial_check.subprocess.run") as child,
            patch.object(sys, "argv", ["run", "unit", "--results", "unstarted"]),
            patch("sys.stderr"),
        ):
            self.assertEqual(main(), 75)
            self.assertFalse((Path(temp) / "tmp").exists())
            child.assert_not_called()

    def test_partitioned_types_requires_one_finite_fraction_and_no_paths(self):
        for value in ("", "0/4", "2/1", "1/33", "1/0", "abc", "1/2/3", "../script"):
            with self.assertRaises(ValueError):
                job("type-slice", [value])
        with self.assertRaises(ValueError):
            job("type-slice", [])
        with self.assertRaises(ValueError):
            job("type-slice", ["1/3", "2/3"])
        self.assertEqual(job("type-slice", ["2/3"])[1][1:], ["scripts/check-type-slice.mjs", "2/3"])
        self.assertIn("tests/quality/type-slice.check.mjs", job("helpers", [])[1])
        with self.assertRaises(ValueError):
            job("helpers", ["my-file.mjs"])

    def test_checklist_models_use_synthetic_documents_without_a_live_renderer(self):
        root, args, size = job("checklists", [])
        self.assertEqual(root, Path(__file__).resolve().parents[2])
        self.assertEqual(size, "small")
        self.assertIn("--noconftest", args)
        self.assertIn("--rootdir=.", args)
        prefix = "scripts/probes/word-conversion/"
        self.assertEqual(
            {arg[len(prefix) :] for arg in args if arg.startswith(prefix)},
            {
                "test_checklist_acceptance.py",
                "test_checklist_build.py",
                "test_checklist_corpus.py",
                "test_checklist_pdf.py",
                "test_job_process_ids.py",
                "test_libreoffice_content_contract.py",
            },
        )
        self.assertIn("not test_actual_owned_job", args)
        with self.assertRaises(ValueError):
            job("checklists", [prefix + "test_libreoffice_live.py"])

    def test_writer_check_is_confined_to_synthetic_table_models(self):
        folder, args, _ = job("writer", [])
        self.assertEqual(folder, Path(__file__).resolve().parents[2])
        self.assertIn("--noconftest", args)
        self.assertIn("--rootdir=.", args)
        self.assertIn("scripts/purchase-writer/test_reconciliation_properties.py", args)
        with self.assertRaises(ValueError):
            job("writer", ["scripts/purchase-writer/main.py"])

    def test_helpers_cover_build_inputs_and_type_metadata_serially(self):
        _, command, _ = job("helpers", [])
        self.assertIn("--test-concurrency=1", command)
        cases = [path for path in command if path.endswith(".mjs")]
        self.assertCountEqual(
            cases,
            (
                "tests/quality/detached-junit.check.mjs",
                "tests/quality/type-slice.check.mjs",
                "tests/quality/build-metadata.check.mjs",
                "scripts/catalog-startup.test.mjs",
            ),
        )

    def test_named_presets_are_single_worker_and_reject_parallel_overrides(self):
        args = job("unit", ["src/service/work.test.ts"])[1]
        self.assertIn("--maxWorkers=1", args)
        self.assertIn("--no-file-parallelism", args)
        self.assertIn("--workers=1", job("browser", ["tests/e2e/a.spec.ts"])[1])
        self.assertIn("--jobs=1", job("rust", [])[1])
        with self.assertRaises(ValueError):
            job("pilot", ["tests/different.py"])
        self.assertNotIn("--noconftest", job("pilot", ["pilot_tests/test_synthetic.py"])[1])
        for preset in ("unit", "browser", "python", "pilot", "rust", "types"):
            for option in (
                "--workers=9",
                "--maxWorkers=8",
                "--watch",
                "-n",
                "-j99",
                "../unrelated",
                "C:/tests",
                "\\\\host\\x",
            ):
                with (
                    self.subTest(preset=preset, option=option),
                    self.assertRaises(ValueError),
                ):
                    job(preset, [option])
