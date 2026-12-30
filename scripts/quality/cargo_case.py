"""Validate exact Cargo libtest results supplied by the serial runner."""

import argparse
import re
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path, PurePosixPath, PureWindowsPath

import serial_check
from defect_properties import declaration_count, source_file

_CRATE = "crates/pilot-client"
_IDENT = r"[A-Za-z_][A-Za-z_0-9]*"
# Only these reviewed modules have a known correspondence between the library
# target, qualified libtest name and source declaration. The legacy individual
# pilot path also handles ordinary tests in their own file.
_DESKTOP = "apps/aerial-book-builder/src-tauri/src"
_MODULES = {
    ("rust", "card_image::tests"): (f"{_CRATE}/src/card_image/tests.rs", None),
    ("rust", "employee::tests"): (f"{_CRATE}/src/employee.rs", "tests"),
    ("rust", "tests"): (f"{_CRATE}/src/lib.rs", "tests"),
    ("rust", "viewer::tests"): (f"{_CRATE}/src/viewer.rs", "tests"),
    ("rust", "windows::tests"): (f"{_CRATE}/src/windows.rs", "tests"),
    ("native", "tests"): (f"{_DESKTOP}/lib.rs", "tests"),
    ("native", "sop_word::tests"): (f"{_DESKTOP}/sop_word.rs", "tests"),
    ("native", "update_activity::tests"): (f"{_DESKTOP}/update_activity.rs", "tests"),
    ("native", "window_placement::tests"): (f"{_DESKTOP}/window_placement.rs", "tests"),
    ("native", "practice::preview_location_tests"): (
        f"{_DESKTOP}/practice.rs",
        "preview_location_tests",
    ),
}
_BASE = ("test", "--locked", "--offline", "--jobs=1", "--lib")
_LIBTEST = ("--test-threads=1", "--exact", "--format=pretty", "--color=never")
_SUMMARY = re.compile(
    r"test result: ok\. ([1-9][0-9]*) passed; 0 failed; 0 ignored; 0 measured; "
    r"(?:0|[1-9][0-9]*) filtered out; finished in [0-9]+(?:\.[0-9]+)?s"
)


def group_paths(preset, cases):
    if (
        not isinstance(cases, (list, tuple))
        or not 1 <= len(cases) <= 16
        or not all(isinstance(case, str) and re.fullmatch(rf"(?:{_IDENT}::)+{_IDENT}", case) for case in cases)
        or len(set(cases)) != len(cases)
    ):
        raise ValueError("Select one to sixteen distinct, fully qualified Rust tests")
    paths = {}
    for case in cases:
        module = case.rsplit("::", 1)[0]
        target = _MODULES.get((preset, module))
        if target is None:
            raise ValueError("Unknown test module for this library")
        paths[case] = target[0]
    return paths


def _check_results(run, expected, cases):
    args = run.args
    if (
        run.returncode != 0
        or not isinstance(args, (tuple, list))
        or not args
        or not isinstance(args[0], str)
        or PureWindowsPath(args[0]).name.lower() not in {"cargo", "cargo.exe"}
        or tuple(args[1:]) != expected
        or not isinstance(run.stdout, str)
    ):
        raise ValueError("Expected a successful exact Cargo library test command")

    # Only libtest stdout is evidence. Cargo progress stays on stderr.
    count = len(cases)
    lines = [line for line in run.stdout.replace("\r\n", "\n").split("\n") if line]
    if (
        len(lines) != count + 2
        or lines[0] != (f"running {count} tests" if count > 1 else "running 1 test")
        or sorted(lines[1:-1]) != sorted(f"test {case} ... ok" for case in cases)
        or not (summary := _SUMMARY.fullmatch(lines[-1]))
        or summary[1] != str(count)
    ):
        raise ValueError("Expected a complete matching set of exact libtest passes")


def _check_run(run, case):
    _check_results(run, (*_BASE, case, "--", *_LIBTEST), [case])


def _group_declarations(preset, cases, sources):
    paths = group_paths(preset, cases)
    if set(sources) != set(paths.values()):
        raise ValueError("Expected only the selected Rust sources")
    for case, path in paths.items():
        module, name = case.rsplit("::", 1)
        _, inline = _MODULES[preset, module]
        source = sources[path]
        if inline is None:
            _declaration(_CRATE, path, source, case)
            continue
        if not isinstance(source, str) or declaration_count(PurePosixPath(path), source, name) != 1:
            raise ValueError("Missing or ambiguous Rust test declaration")
        # Accept only the existing rustfmt layout with a top-level test module.
        code = re.sub(r"/\*.*?\*/|//[^\n]*", "", source.replace("\r\n", "\n"), flags=re.S)
        modules = re.findall(rf"^#\[cfg\(test\)\]\nmod {inline} \{{\n(.*?)^\}}[ \t]*$", code, re.M | re.S)
        if len(modules) != 1:
            raise ValueError("Missing or ambiguous inline test module")
        match = re.search(rf"^    #\[test\][ \t]*\n    fn {name}\(\s*\)", modules[0], re.M)
        if match is None:
            raise ValueError("Expected a plain, directly enclosed Rust test")
        previous = modules[0][: match.start()].rstrip()
        if previous and not previous.endswith((";", "}")):
            raise ValueError("Cannot confirm an unconditional Rust test")
    return paths


def checked_group(run, preset, cases, sources):
    """Require the exact successful libtest set, independent of execution order."""
    paths = _group_declarations(preset, cases, sources)
    features = ("--features", "companion-service-release") if preset == "native" else ()
    _check_results(run, (*_BASE, *features, "--", *_LIBTEST, *cases), cases)
    report = ET.Element("testsuites")
    for path in dict.fromkeys(paths.values()):
        tests = [case for case, src in paths.items() if src == path]
        suite = ET.SubElement(
            report,
            "testsuite",
            name=path,
            tests=str(len(tests)),
            failures="0",
            errors="0",
            skipped="0",
        )
        for case in tests:
            ET.SubElement(
                suite,
                "testcase",
                file=path,
                name=case.rsplit("::", 1)[1],
                classname=path,
            )
    return report


def run_group(preset, cases, report):
    """Run one bounded group against a single offline library."""
    root = _check_destination(report)
    files = set(group_paths(preset, cases).values())

    def snapshot():
        return {path: source_file(root, path).read_bytes() for path in files}

    before = snapshot()
    sources = {path: raw.decode("utf-8") for path, raw in before.items()}
    _group_declarations(preset, cases, sources)
    cwd, command, _ = serial_check.job(preset, [])
    command.extend([*_LIBTEST[1:], *cases])
    run = subprocess.run(
        command,
        cwd=cwd,
        env=serial_check.child_environment(),
        stdout=subprocess.PIPE,
        encoding="utf-8",
        check=False,
    )
    print(run.stdout, end="")
    if run.returncode:
        return run.returncode
    if snapshot() != before:
        raise ValueError("Rust module changed during the test run")
    result = checked_group(run, preset, cases, sources)
    with report.open("xb") as dest:
        ET.ElementTree(result).write(dest, encoding="utf-8", xml_declaration=True)
    return 0


def _declaration(crate, path, source, case):
    if crate != _CRATE or not isinstance(case, str) or not re.fullmatch(rf"(?:{_IDENT}::)+{_IDENT}", case):
        raise ValueError("Expected a fully qualified pilot-client test")
    module, name = case.rsplit("::", 1)
    if path != f"{_CRATE}/src/{module.replace('::', '/')}.rs":
        raise ValueError("The pilot source path does not match the requested module")
    if not isinstance(source, str) or declaration_count(PurePosixPath(path), source, name) != 1:
        raise ValueError("Missing or ambiguous Rust test declaration")

    # Limit this adapter to ordinary file-level tests. In particular, an #[ignore]
    # before #[test] still counts as a declaration in the shared reader.
    code = re.sub(r"/\*.*?\*/|//[^\n]*", "", source, flags=re.S)
    test = re.search(rf"^#\[test\][ \t]*(?:\r?\n)?fn\s+{name}\s*\(\s*\)", code, re.M)
    if not test:
        raise ValueError("Expected a plain file-level Rust test")
    previous = code[: test.start()].rstrip()
    if previous and not previous.endswith((";", "}")):
        raise ValueError("Cannot confirm an unconditional Rust test")
    return name


def checked_suite(run, *, crate, path, source, case):
    """Return one JUnit claim. The caller owns cwd and the unchanged source snapshot."""
    name = _declaration(crate, path, source, case)
    _check_run(run, case)
    suite = ET.Element("testsuite", name=path, tests="1", failures="0", errors="0", skipped="0")
    ET.SubElement(suite, "testcase", file=path, name=name, classname=path)
    return suite


def _check_destination(report):
    root = serial_check.ROOT
    area = root / "tmp" / "checks"
    if (
        report.parent.parent != area
        or not re.fullmatch(r"[A-Za-z0-9_-]{1,60}", report.parent.name)
        or report.name != "results.xml"
        or report.parent.resolve(strict=True) != root.resolve() / report.parent.relative_to(root)
        or any(p.is_symlink() or p.is_junction() for p in (area.parent, area, report.parent))
    ):
        raise ValueError("Expected a local serial-check results directory")
    if report.exists() or report.is_symlink():
        raise FileExistsError("Use a fresh result name")
    return root


def run_case(case, report):
    """Use the reviewed owner for inline tests and the original filter for standalone tests."""
    if isinstance(case, str) and "::" in case:
        owner = _MODULES.get(("rust", case.rsplit("::", 1)[0]))
        if owner and owner[1] is not None:
            return run_group("rust", [case], report)
    root = _check_destination(report)
    if not re.fullmatch(rf"(?:{_IDENT}::)+{_IDENT}", case):
        raise ValueError("Expected a fully qualified pilot-client test")
    module = case.rsplit("::", 1)[0].replace("::", "/")
    path = f"{_CRATE}/src/{module}.rs"
    source = source_file(root, path).read_bytes()
    text = source.decode("utf-8")
    _declaration(_CRATE, path, text, case)
    cwd, command, _ = serial_check.job("rust", [case])
    command.extend(["--exact", "--format=pretty", "--color=never"])
    run = subprocess.run(command, cwd=cwd, stdout=subprocess.PIPE, encoding="utf-8", check=False)
    print(run.stdout, end="")
    if run.returncode:
        return run.returncode
    if source_file(root, path).read_bytes() != source:
        raise ValueError("Rust module changed during the test run")
    suite = checked_suite(run, crate=_CRATE, path=path, source=text, case=case)
    with report.open("xb") as dest:
        ET.ElementTree(suite).write(dest, encoding="utf-8", xml_declaration=True)
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--group", choices=("rust", "native"))
    parser.add_argument("cases", nargs="+")
    parser.add_argument("--report", type=Path, required=True)
    options = parser.parse_args()
    if options.group:
        raise SystemExit(run_group(options.group, options.cases, options.report))
    if len(options.cases) != 1:
        parser.error("Select a library group for multiple tests")
    raise SystemExit(run_case(options.cases[0], options.report))
