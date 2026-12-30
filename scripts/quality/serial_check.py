"""Run one opted-in Companion validation job per local account across worktrees.

Exit 75 means busy or low memory. No waiting worker, background service or configuration
change. Check the run output before retrying an interrupted command.
"""

from __future__ import annotations

import argparse
import contextlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FRONTEND = ROOT / "apps/aerial-book-builder"
MINIMUM = {
    "small": (256, 768),
    "standard": (640, 1600),
    "compact": (448, 1664),
    "focused": (448, 1152),
    "preview": (1792, 2304),
    "compiler": (512, 2560),
    "large": (1152, 3072),
}
PRESETS = (
    "unit",
    "browser",
    "mobile",
    "capture",
    "training",
    "posted",
    "native",
    "native-fixtures",
    "types",
    "type-slice",
    "helpers",
    "lint",
    "build",
    "python",
    "pilot",
    "pester",
    "pure",
    "writer",
    "checklists",
    "rust",
    "rust-module",
    "solver",
    "coverage",
)


class Busy(RuntimeError):
    """Another validation owns the slot or the host has too little free memory."""


@contextlib.contextmanager
def reserve(path):
    # The OS releases the lock if the process ends. Never unlink the lock path. Otherwise
    # two independent processes could hold valid locks on different file objects.
    with path.open("a+b") as stream:
        stream.seek(0)
        try:
            if os.name == "nt":
                import msvcrt

                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise Busy("Another Companion check owns this session. Finish it before starting a second.") from exc
        yield


def windows_memory():
    if os.name != "nt":
        return None
    import ctypes
    from ctypes import wintypes

    class Status(ctypes.Structure):
        _fields_ = [
            ("size", wintypes.DWORD),
            ("load", wintypes.DWORD),
            ("total", ctypes.c_ulonglong),
            ("available", ctypes.c_ulonglong),
            ("commit_limit", ctypes.c_ulonglong),
            ("commit_available", ctypes.c_ulonglong),
            ("address_space", ctypes.c_ulonglong),
            ("virtual_available", ctypes.c_ulonglong),
            ("reserved", ctypes.c_ulonglong),
        ]

    status = Status()
    status.size = ctypes.sizeof(status)
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
        raise ctypes.WinError()
    return status.available >> 20, status.commit_available >> 20


def budget(size, available, commit):
    required, reserve_mb = MINIMUM[size]
    return available >= required and commit >= reserve_mb


def child_environment():
    env = os.environ.copy()
    for key in (
        "PYTEST_ADDOPTS",
        "PCMRP_PG_TEST_CONNINFO",
        "VITEST_MAX_THREADS",
        "VITEST_MAX_FORKS",
        "COMPANION_DETACHED_RESULTS",
        "COMPANION_DETACHED_LESSON",
        "COMPANION_PRACTICE_TREE_TEST",
        "COMPANION_PRACTICE_EOF_TEST",
    ):
        env.pop(key, None)
    env.update(
        PCMRP_DATA_PATH=str(ROOT / "tmp/no-data"),
        PYTHONDONTWRITEBYTECODE="1",
        PYTHONNOUSERSITE="1",
        CARGO_BUILD_JOBS="1",
        CARGO_NET_OFFLINE="true",
        RAYON_NUM_THREADS="1",
        GOMAXPROCS="2",
        OMP_NUM_THREADS="1",
        OPENBLAS_NUM_THREADS="1",
        UV_THREADPOOL_SIZE="2",
    )
    return env


def compact_job(preset, env, *, low_peak=False):
    """Limit the Node heap for one frontend check. Leave non-Node jobs unchanged."""
    compiler = preset in {"types", "build", "type-slice"}
    if not compiler and preset not in {
        "unit",
        "helpers",
        "lint",
        "browser",
        "mobile",
        "capture",
        "posted",
        "training",
    }:
        raise ValueError("Compact checks are available only for frontend checks")
    if low_peak and preset not in {"build", "browser"}:
        raise ValueError("The low-peak profile is only for the detached desktop")
    heap_mb = 1536 if compiler else 832
    if low_peak and preset == "build":
        heap_mb = 1280
        # Only the desktop build runs esbuild on the entire catalog.
        env.update(GOGC="32", GOMEMLIMIT="184MiB")
    env.update(
        NODE_OPTIONS=f"--max-old-space-size={heap_mb} --max-semi-space-size=4",
        GOMAXPROCS="1",
        UV_THREADPOOL_SIZE="1",
        NO_COLOR="1",
    )
    if low_peak and preset == "build":
        return "preview"
    return "compiler" if compiler else "compact"


def focused_group(selected, env):
    if not 1 <= len(selected) <= 6 or len({s.casefold() for s in selected}) != len(selected):
        raise ValueError("Use one to six distinct unit test paths with --focused")
    for name in selected:
        if not re.fullmatch(
            r"src/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*[.]test[.]tsx?",
            name,
        ):
            raise ValueError("Use exact src/ paths ending in .test.ts or .test.tsx")
        file = FRONTEND / name
        try:
            canonical = file.resolve(strict=True)
            info = file.lstat()
        except (OSError, RuntimeError) as error:
            raise ValueError("Missing or redirected unit test path") from error
        if (
            str(canonical) != str(file)
            or not file.is_file()
            or info.st_nlink != 1
            or getattr(info, "st_file_attributes", 0) & 0x400
        ):
            raise ValueError("Use an ordinary unit test file inside this checkout")
    compact_job("unit", env)
    env.update(
        NODE_OPTIONS="--max-old-space-size=256 --max-semi-space-size=3",
        GOGC="40",
        GOMEMLIMIT="58MiB",
    )
    return "focused"


def run_focused(command, *, cwd, env, flags):
    import runpy

    helper = runpy.run_path(str(Path(__file__).with_name("focused_unit.py")))
    return helper["run"](command, cwd=cwd, env=env, flags=flags)


def job(preset, selected, *, in_memory=False):
    if in_memory:
        examples = {
            "tests/e2e/historical-dashboard.spec.ts",
            "tests/e2e/historical-mrp.spec.ts",
            "tests/e2e/historical-breakdown.spec.ts",
            "tests/e2e/historical-print.spec.ts",
            "tests/e2e/historical-scope.spec.ts",
        }
        if preset != "browser" or not selected or len(set(selected)) != len(selected) or not set(selected) <= examples:
            raise ValueError("Use --in-memory only with the reviewed standalone browser examples")
    for item in selected:
        if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_./-]*(?:::[A-Za-z0-9_]+)*", item) or ".." in item:
            raise ValueError(f"Pass a relative path or a test name, not {item!r}")
    if selected and preset in {
        "types",
        "native-fixtures",
        "helpers",
        "build",
        "solver",
        "writer",
        "checklists",
        "coverage",
        "capture",
        "training",
        "posted",
    }:
        raise ValueError(f"{preset} does not take a test filter")
    node = shutil.which("node") or "node"
    cargo = shutil.which("cargo") or "cargo"
    python = sys.executable
    if preset == "pester":
        if not selected:
            raise ValueError("Select the detached PowerShell test files")
        return (
            ROOT,
            [python, "-IBS", "scripts/quality/pester_results.py", *selected],
            "standard",
        )
    if preset == "unit":
        return (
            FRONTEND,
            [
                node,
                "node_modules/vitest/vitest.mjs",
                "run",
                "--maxWorkers=1",
                "--no-file-parallelism",
                *selected,
            ],
            "standard",
        )
    if preset == "helpers":
        return (
            FRONTEND,
            [
                node,
                "--test",
                "--test-concurrency=1",
                "tests/quality/detached-junit.check.mjs",
                "tests/quality/type-slice.check.mjs",
                "tests/quality/build-metadata.check.mjs",
                "scripts/catalog-startup.test.mjs",
            ],
            "standard",
        )
    if preset == "type-slice":
        match = re.fullmatch(r"([1-9][0-9]?)/([1-9][0-9]?)", selected[0]) if len(selected) == 1 else None
        if not match or not int(match[1]) <= int(match[2]) <= 32:
            raise ValueError("Provide one fraction i/n with 1 <= i <= n <= 32")
        return FRONTEND, [node, "scripts/check-type-slice.mjs", *selected], "large"
    if preset == "types":
        return FRONTEND, [node, "node_modules/typescript/bin/tsc", "-b"], "large"
    if preset == "lint":
        return (
            FRONTEND,
            [node, "node_modules/eslint/bin/eslint.js", *(selected or ["."])],
            "standard" if selected else "large",
        )
    if preset == "build":
        return (
            FRONTEND,
            [
                node,
                "node_modules/vite/bin/vite.js",
                "build",
                "--config",
                "../../scripts/quality/desktop.config.mjs",
                "--configLoader",
                "runner",
                "--outDir",
                "../../tmp/skills-web",
            ],
            "large",
        )
    if preset in {"capture", "posted", "training"}:
        return (
            FRONTEND,
            [
                node,
                "node_modules/vite/bin/vite.js",
                "build",
                "--config",
                f"vite.{preset}.config.ts",
                "--configLoader",
                "runner",
            ],
            "large",
        )
    if preset == "mobile":
        if not selected or any(not item.startswith("src/") or not item.endswith(".browser.mjs") for item in selected):
            raise ValueError("Select detached browser cases under src/")
        return FRONTEND, [node, "--test", "--test-concurrency=1", *selected], "large"
    if preset == "browser":
        if not selected or any(not item.startswith("tests/e2e/") or not item.endswith(".spec.ts") for item in selected):
            raise ValueError("Select a detached browser spec")
        return (
            FRONTEND,
            [
                node,
                "node_modules/playwright/cli.js",
                "test",
                "--config=playwright.historical.config.ts" if in_memory else "--config=playwright.detached.config.ts",
                "--workers=1",
                *selected,
            ],
            "large",
        )
    if preset == "pilot":
        if not selected or any(not name.startswith("pilot_tests/") for name in selected):
            raise ValueError("Select detached pilot_tests files")
        return (
            ROOT / "python",
            [
                python,
                "-B",
                "-m",
                "pytest",
                "-v",
                "--timeout=260",
                "--tb=short",
                "-ra",
                *selected,
            ],
            "standard",
        )
    if preset in {"writer", "checklists"}:
        models = ["scripts/purchase-writer/test_reconciliation_properties.py"]
        if preset == "checklists":
            # Keep native rendering and real child processes out of the laptop model checks.
            models = [
                "-k",
                "not test_actual_owned_job",
                "scripts/probes/word-conversion/test_checklist_acceptance.py",
                "scripts/probes/word-conversion/test_checklist_build.py",
                "scripts/probes/word-conversion/test_checklist_corpus.py",
                "scripts/probes/word-conversion/test_checklist_pdf.py",
                "scripts/probes/word-conversion/test_job_process_ids.py",
                "scripts/probes/word-conversion/test_libreoffice_content_contract.py",
            ]
        return (
            ROOT,
            [
                python,
                "-B",
                "-m",
                "pytest",
                "-q",
                "--rootdir=.",
                "--noconftest",
                "--tb=short",
                *models,
            ],
            "small",
        )
    if preset in {"python", "pure"}:
        if not selected:
            raise ValueError("Select the synthetic test files to run")
        # Pure planner tests do not require database fixtures. Pytest normally
        # creates a temporary PostgreSQL instance even for these isolated files.
        args = ["--noconftest"] if preset == "pure" else []
        return (
            ROOT / "python",
            [python, "-B", "-m", "pytest", "-q", "--tb=short", *args, *selected],
            "small" if args else "standard",
        )
    if preset == "rust-module":
        if len(selected) != 1 or not re.fullmatch(
            r"(?:apps/aerial-book-builder/src-tauri|crates/pilot-client)/src/\w+\.rs",
            selected[0],
        ):
            raise ValueError("Select one standalone Rust source module")
        return (
            ROOT,
            [python, "-B", "scripts/quality/rust_module.py", selected[0]],
            "small",
        )
    if preset in {"rust", "native"}:
        desktop = preset == "native"
        features = ["--features", "companion-service-release"] if desktop else []
        return (
            FRONTEND / "src-tauri" if desktop else ROOT / "crates/pilot-client",
            [
                cargo,
                "test",
                "--locked",
                "--offline",
                "--jobs=1",
                "--lib",
                *features,
                *selected,
                "--",
                "--test-threads=1",
            ],
            "large",
        )
    if preset == "native-fixtures":
        # Preparation only. Never count a successful compile as a test result.
        return (
            ROOT,
            [
                shutil.which("dotnet") or "dotnet",
                "msbuild",
                "scripts/quality/native-fixtures.proj",
                "-restore",
                "-t:Build",
                "-p:Configuration=Release",
                "-p:RestoreLockedMode=true",
                f"-p:RestoreConfigFile={ROOT / 'scripts/quality/native-offline.config'}",
                "-p:UseSharedCompilation=false",
                "-m:1",
                "-nr:false",
            ],
            "standard",
        )
    if preset == "solver":
        return ROOT, [python, "-B", "scripts/quality/prove_stock.py"], "small"
    if preset == "coverage":
        return (
            ROOT,
            [
                python,
                "-IBS",
                "-m",
                "unittest",
                "discover",
                "-s",
                "scripts/quality",
                "-p",
                "test_*.py",
            ],
            "small",
        )
    raise ValueError("Unknown job")


def run_lint_cached(root, app, command, env, flags):
    import runpy

    cache = runpy.run_path(str(Path(__file__).with_name("lint_cache.py")))
    return cache["run"](root, app, command, env, flags)


def desktop_receipt():
    # Resolve the sibling in this checkout even for isolated Python and runpy.
    # Other presets need no dependency walker or import path changes.
    import runpy
    from types import SimpleNamespace

    module = runpy.run_path(str(Path(__file__).with_name("desktop_receipt.py")))
    return SimpleNamespace(
        begin_build=module["begin_build"],
        finish_build=module["finish_build"],
        verify=module["verify"],
    )


def reuse_desktop_build(command, env):
    try:
        desktop_receipt().verify(ROOT, command, env)
    except ValueError:
        print("Preview missing or outdated. A fresh build is required.", flush=True)
        return False
    print("Verified the existing desktop preview. Skipping compilation.", flush=True)
    return True


def run_desktop_build(command, cwd, env, flags, *, archive_previous=False):
    receipt = desktop_receipt()
    attempt = receipt.begin_build(ROOT, command, env, archive_previous=archive_previous)
    code = None
    try:
        code = subprocess.run(command, cwd=cwd, env=env, creationflags=flags, check=False).returncode
        return code
    finally:
        receipt.finish_build(attempt, code)


def check_desktop_preview(compact, low_peak=False):
    # Compare with the compiler's flags. Playwright uses its own smaller heap.
    _, build, _ = job("build", [])
    env = child_environment()
    if compact:
        compact_job("build", env, low_peak=low_peak)
    desktop_receipt().verify(ROOT, build, env)


def _publish_unit_results(area, selected):
    """Check file participation in one pass over Vitest's fresh JUnit results."""
    from xml.etree import ElementTree

    source = area / "vitest.xml"
    problem = "Invalid or incomplete unit test report"
    try:
        raw = source.read_text(encoding="utf-8-sig")
        if re.search(r"<!\s*(?:DOCTYPE|ENTITY)\b", raw, re.I):
            raise ValueError(problem)
        root = ElementTree.fromstring(raw)
    except (OSError, UnicodeError, ElementTree.ParseError) as exc:
        raise ValueError(problem) from exc

    def clean(element, total):
        return element.get("tests") == str(total) and element.get("errors") == "0" and element.get("failures") == "0"

    def relative(name):
        return name.replace("\\", "/").removeprefix("./").removeprefix("apps/aerial-book-builder/")

    requested = [relative(item) for item in selected if item.endswith((".test.ts", ".test.tsx")) and "/" in item]
    found = set()
    passed = set()
    total = 0
    for suite in root.findall("testsuite"):
        name = relative(suite.get("name", ""))
        cases = suite.findall("testcase")
        if not name or name in found or not clean(suite, len(cases)):
            raise ValueError(problem)
        found.add(name)
        total += len(cases)
        skipped = 0
        for case in cases:
            if (
                not case.get("name")
                or relative(case.get("classname", "")) != name
                or relative(case.get("file", name)) != name
                or case.find("failure") is not None
                or case.find("error") is not None
            ):
                raise ValueError(problem)
            if case.find("skipped") is not None:
                skipped += 1
            else:
                passed.add(name)
        if suite.get("skipped") != str(skipped):
            raise ValueError(problem)
    if root.tag != "testsuites" or not clean(root, total) or not passed:
        raise ValueError(problem)
    missing = set(requested) - passed
    if missing:
        raise ValueError("No passing unit test in " + ", ".join(sorted(missing)))
    if requested and len(requested) == len(selected) and found != set(requested):
        raise ValueError("Unexpected unit test files in the report")
    source.rename(area / "results.xml")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("preset", choices=PRESETS)
    parser.add_argument("selected", nargs="*")
    parser.add_argument(
        "--in-memory",
        action="store_true",
        help="Run standalone historical browser examples without a desktop preview",
    )
    parser.add_argument(
        "--results",
        help="Create fresh JUnit evidence for Python, Pester, unit, Rust or browser tests",
    )
    parser.add_argument("--match", help="Select a group of detached browser checks by title")
    parser.add_argument("--compact", action="store_true", help="Use a capped Node heap for this check")
    parser.add_argument(
        "--lint-cache",
        action="store_true",
        help="Opt in to local content caching for a complete compact lint check.",
    )
    parser.add_argument(
        "--retire-passed",
        action="store_true",
        help="Retire completed local pilot databases between cases. Requires --results.",
    )
    parser.add_argument(
        "--retire-cluster-data",
        action="store_true",
        help="Retire only this successful Windows pilot test cluster. Requires --retire-passed and --results.",
    )
    parser.add_argument(
        "--reuse",
        action="store_true",
        help="Reuse the detached desktop only when its inputs and outputs still match.",
    )
    parser.add_argument(
        "--low-peak",
        action="store_true",
        help="Use the smaller compiler heap for a compact desktop preview and its browser checks.",
    )
    parser.add_argument(
        "--archive-previous",
        action="store_true",
        help="Before compiling, keep the previous preview and lessons outside the served tree.",
    )
    parser.add_argument(
        "--focused",
        action="store_true",
        help="Windows only. Check one to six exact unit files in a bounded job with --results.",
    )
    options = parser.parse_args()
    if options.focused and (options.preset != "unit" or not options.results or options.compact):
        parser.error("Use --focused only with unit, --results and no --compact")
    if options.archive_previous and (options.preset != "build" or options.results):
        parser.error("Use --archive-previous only with a desktop build and no --results")
    if options.low_peak and (not options.compact or options.in_memory or options.preset not in {"build", "browser"}):
        parser.error("Use --low-peak with --compact and a detached desktop build or browser check")
    if options.preset == "pester" and not options.results:
        parser.error("Use --results with detached Pester scripts")
    if options.lint_cache and (options.preset != "lint" or not options.compact or options.selected or options.results):
        parser.error("Use --lint-cache only with lint --compact and no file selection or results")
    if options.reuse and (options.preset != "build" or options.results):
        parser.error("Use --reuse only with a desktop build and no --results")
    try:
        cwd, command, size = job(options.preset, options.selected, in_memory=options.in_memory)
        cargo_group = []
        if options.preset in {"rust", "native"} and options.results:
            cases = options.selected
            if options.preset == "native" or len(cases) != 1 or cases[0].startswith("employee::tests::"):
                from cargo_case import group_paths

                group_paths(options.preset, cases)
                cargo_group = ["--group", options.preset]
            elif not re.fullmatch(r"(?:[A-Za-z_][A-Za-z_0-9]*::)+[A-Za-z_][A-Za-z_0-9]*", cases[0]):
                raise ValueError("Use --results with fully qualified Rust library tests")
        if options.retire_passed:
            if options.preset != "pilot" or not options.results:
                raise ValueError("Use --retire-passed only with pilot and a fresh --results name")
            command.extend(["-p", "pilot_tests.finished_policy", "--retire-passed"])
        if options.retire_cluster_data:
            if not options.retire_passed or os.name != "nt":
                raise ValueError("Use --retire-cluster-data only on Windows with pilot --retire-passed --results")
            command.append("--retire-cluster-data")
        env = child_environment()
        if options.preset == "native-fixtures":
            env.update(
                DOTNET_CLI_TELEMETRY_OPTOUT="1",
                DOTNET_NOLOGO="1",
                DOTNET_GENERATE_ASPNET_CERTIFICATE="false",
                DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE="true",
                MSBUILDDISABLENODEREUSE="1",
                NUGET_CERT_REVOCATION_MODE="offline",
            )
        if options.preset == "native":
            # Select the service application just as the desktop build does.
            # Its unit tests need neither a legacy sidecar nor signing inputs.
            env["TAURI_CONFIG"] = (cwd / "tauri.companion.conf.json").read_text(encoding="utf-8")
            env.pop("COMPANION_VAULT_READER_SHA256", None)
            env.pop("COMPANION_TRANSLATION_MANIFEST_SHA256", None)
        if options.compact:
            size = compact_job(options.preset, env, low_peak=options.low_peak)
        if options.focused:
            size = focused_group(options.selected, env)
        if options.match is not None:
            if options.preset != "browser" or not options.match.strip():
                raise ValueError("Use --match with a nonempty browser test filter")
            command.append(f"--grep={options.match}")
        slot = Path(tempfile.gettempdir()) / "pcmrp-companion-validation-v1.lock"
        with reserve(slot):
            memory = windows_memory()
            if options.focused and memory is None:
                raise Busy("Cannot confirm Windows memory for focused unit tests")
            if options.reuse and (memory is None or budget("small", *memory)):
                if reuse_desktop_build(command, env):
                    return 0
                # Full verification can take a while on a cold disk. Recheck the
                # selected compiler's budget before invalidating any receipt.
                memory = windows_memory()
            if memory and not budget(size, *memory):
                raise Busy(
                    f"Low memory for {options.preset}. Available RAM {memory[0]} MiB, unused commit {memory[1]} MiB."
                )
            if memory:
                print(
                    f"Starting {options.preset} with {memory[0]} MiB available, {memory[1]} MiB unused commit.",
                    flush=True,
                )
            if options.preset == "browser" and not options.in_memory:
                check_desktop_preview(options.compact, options.low_peak)
            pilot_run = None
            if options.results:
                if options.preset not in {
                    "pure",
                    "python",
                    "pilot",
                    "pester",
                    "unit",
                    "writer",
                    "checklists",
                    "browser",
                    "rust",
                    "native",
                    "rust-module",
                }:
                    raise ValueError("JUnit output requires unit, Python, Pester, Rust or browser checks")
                if not re.fullmatch(r"[A-Za-z0-9_-]{1,60}", options.results):
                    raise ValueError("Use a short name for this run")
                area = ROOT / "tmp" / "checks" / options.results
                area.mkdir(parents=True, exist_ok=False)
                if options.retire_cluster_data:
                    import runpy

                    tools = runpy.run_path(str(Path(__file__).with_name("cluster_retirement.py")))
                    pilot_run = tools["PilotRun"].capture(ROOT, area)
                report = str(area / "results.xml")
                if options.preset == "browser":
                    env["COMPANION_DETACHED_RESULTS"] = options.results
                elif options.preset in {"rust", "native"}:
                    cwd = ROOT
                    command = [
                        sys.executable,
                        "-B",
                        "scripts/quality/cargo_case.py",
                        *cargo_group,
                        *options.selected,
                        "--report",
                        report,
                    ]
                elif options.preset in {"rust-module", "pester"}:
                    command.extend(["--report", report])
                elif options.preset == "unit":
                    command.extend(
                        [
                            "--reporter=default",
                            "--reporter=junit",
                            f"--outputFile.junit={area / 'vitest.xml'}",
                        ]
                    )
                else:
                    command.extend(["--junitxml", report, "--basetemp", str(area / "work")])
            flags = subprocess.BELOW_NORMAL_PRIORITY_CLASS if os.name == "nt" else 0
            if options.lint_cache:
                return run_lint_cached(ROOT, cwd, command, env, flags)
            if options.preset == "build":
                return run_desktop_build(command, cwd, env, flags, archive_previous=options.archive_previous)
            if options.focused:
                code = run_focused(command, cwd=cwd, env=env, flags=flags)
            else:
                code = subprocess.run(
                    command,
                    cwd=cwd,
                    env=env,
                    creationflags=flags,
                    check=False,
                ).returncode
            if code == 0 and options.preset == "unit" and options.results:
                _publish_unit_results(area, options.selected)
            if code == 0 and pilot_run:
                return pilot_run.finish()
            return code
    except Busy as exc:
        print(exc, file=sys.stderr)
        return 75
    except FileExistsError:
        parser.error("Choose a fresh result name to preserve earlier evidence")
    except ValueError as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    sys.exit(main())
