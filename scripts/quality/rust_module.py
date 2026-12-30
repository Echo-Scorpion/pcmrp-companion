"""Check one standalone Rust module with stable rustc, without linking the whole app."""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

from defect_properties import declaration_count

ROOT = Path(__file__).resolve().parents[2]


def checked_suite(output, path, source):
    """Accept only a complete libtest run with one unambiguous declaration per case."""
    lines = [line.strip() for line in output.splitlines() if line.strip()]
    size = len(lines) - 2
    if size < 1 or lines[0] != f"running {size} test{'s' if size != 1 else ''}":
        raise ValueError("Missing, empty or incomplete Rust test output")
    summary = (
        f"test result: ok. {size} passed; 0 failed; 0 ignored; "
        "0 measured; 0 filtered out; finished in "
    )
    if not re.fullmatch(re.escape(summary) + r"[0-9]+(?:\.[0-9]+)?s", lines[-1]):
        raise ValueError("Expected an unfiltered all-pass Rust test run")
    suite = ET.Element(
        "testsuite", name=path, tests=str(size), failures="0", errors="0"
    )
    seen = set()
    for line in lines[1:-1]:
        match = re.fullmatch(r"test (?:\w+::)*(\w+) \.\.\. ok", line)
        if not match:
            raise ValueError("Unexpected Rust test result")
        name = match[1]
        if name in seen or declaration_count(Path(path), source, name) != 1:
            raise ValueError(f"Missing or ambiguous test declaration for {name}")
        seen.add(name)
        ET.SubElement(suite, "testcase", file=path, name=name, classname=path)
    return suite


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("module")
    parser.add_argument("--report", type=Path)
    options = parser.parse_args()
    module = (ROOT / options.module).resolve(strict=True)
    if not module.is_relative_to(ROOT) or module.suffix != ".rs":
        parser.error("Expected one Rust source file in this checkout")
    source = module.read_text(encoding="utf-8")
    scratch = ROOT / "tmp"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="rust-test-", dir=scratch) as workspace:
        out = Path(workspace) / ("check.exe" if os.name == "nt" else "check")
        subprocess.run(
            ["rustc", "--edition=2021", "--test", module, "-o", out],
            cwd=workspace,
            check=True,
        )
        run = subprocess.run(
            [out, "--test-threads=1", "--format=pretty", "--color=never"],
            stdout=subprocess.PIPE,
            cwd=workspace,
            encoding="utf-8",
            check=False,
        )
    print(run.stdout, end="")
    run.check_returncode()
    if module.read_text(encoding="utf-8") != source:
        raise ValueError("Rust module changed during the test run")
    suite = checked_suite(run.stdout, module.relative_to(ROOT).as_posix(), source)
    if options.report:
        with options.report.open("xb") as dest:
            ET.ElementTree(suite).write(dest, encoding="utf-8", xml_declaration=True)


if __name__ == "__main__":
    main()
