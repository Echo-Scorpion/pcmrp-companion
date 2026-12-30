"""Run one isolated Windows Pester process per selected fixture and retain every result."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FORMAT = "companion-pester-1"
BRIDGE = "scripts/quality/Invoke-DetachedPester.ps1"
# Only reviewed fixtures with private test data. Never accept a glob or a setup script.
MANIFEST = "scripts/quality/detached-pester.txt"
# Include helpers copied, parsed or dot-sourced during execution. Broad invalidation
# within these areas is intentional. Property-only edits do not affect the inputs.
SCRIPT_ROOTS = (
    "scripts/release/companion",
    "scripts/release/companion/tests",
    "scripts/service",
    "scripts/probes/policy-service",
    "scripts/probes/policy-service/update",
)
EXTRA = (
    "scripts/quality/pester_results.py",
    BRIDGE,
    "apps/aerial-book-builder/src-tauri/src/request-after-exit.ps1",
)


DESKTOP_CHECK = "scripts/release/companion/CompanionDesktopIdentity.Tests.ps1"
TAURI_CONFIGS = {
    "apps/aerial-book-builder/src-tauri/tauri.conf.json",
    "apps/aerial-book-builder/src-tauri/tauri.companion.conf.json",
}


def _reviewed_file(root, name):
    file = root / name
    if not file.is_file() or str(file.resolve()) != str(file):
        raise ValueError("Missing or redirected reviewed Pester input")


def reviewed_scripts(root):
    # Bare entries keep the original broad dependency set. A fixture in a new
    # area must name its additional helpers, including transitive dependencies.
    manifest = root / MANIFEST
    if manifest.resolve() != manifest or not manifest.is_file():
        raise ValueError("Missing or redirected Pester review list")
    reviewed = {}
    seen = set()
    for line in manifest.read_text(encoding="ascii").removesuffix("\n").split("\n"):
        name, *helpers = line.split("|")
        folder, _, filename = name.rpartition("/")
        if name.casefold() in seen:
            raise ValueError("Duplicate Pester review entry")
        seen.add(name.casefold())
        if not re.fullmatch(r"[A-Za-z0-9-]+\.Tests\.ps1", filename):
            raise ValueError("Expected an exact Pester test path")
        if folder not in SCRIPT_ROOTS and not (
            helpers and re.fullmatch(r"scripts/(?:tests|probes/[a-z0-9-]+)", folder)
        ):
            raise ValueError("Declare the reviewed helpers for the selected area")
        _reviewed_file(root, name)
        if len({p.casefold() for p in helpers}) != len(helpers):
            raise ValueError("Duplicate Pester dependency")
        if name == DESKTOP_CHECK and set(helpers) != TAURI_CONFIGS:
            raise ValueError("Expected both desktop configuration files")
        for helper in helpers:
            if name != DESKTOP_CHECK and not re.fullmatch(
                r"scripts/(?:[A-Za-z0-9-]+/)*[A-Za-z0-9-]+\.(?:ps1|psm1|psd1|template)",
                helper,
            ):
                raise ValueError("Expected an exact Pester helper path")
            _reviewed_file(root, helper)
        reviewed[name] = tuple(sorted(helpers))
    return reviewed


def _input_digests(root, selections):
    # A review of many reports observes one set of files. Do not reuse bytes
    # across reviews or across the before/after boundary of a test run.
    reviewed = reviewed_scripts(root)
    shared = set(EXTRA)
    for folder in SCRIPT_ROOTS:
        for file in (root / folder).glob("*"):
            if file.suffix.lower() in {
                ".ps1",
                ".psd1",
                ".psm1",
                ".template",
            } and not file.name.lower().endswith(".tests.ps1"):
                shared.add(file.relative_to(root).as_posix())
    fingerprints = {}
    for paths in selections:
        if not paths or len(set(paths)) != len(paths) or set(paths) - reviewed.keys():
            raise ValueError(
                "Select distinct reviewed Pester scripts by exact repository path"
            )
        names = shared.union(paths)
        digest = hashlib.sha256()
        for name in sorted(paths):
            # Moving a helper between two selected suites must invalidate an
            # earlier report, even when the same set of files is involved.
            helpers = reviewed[name]
            names.update(helpers)
            digest.update("|".join((name, *helpers)).encode("ascii") + b"\0")
        for name in sorted(names):
            if name not in fingerprints:
                _reviewed_file(root, name)
                fingerprints[name] = hashlib.sha256((root / name).read_bytes()).digest()
            digest.update(name.encode("utf8") + b"\0")
            digest.update(fingerprints[name])
        yield digest.hexdigest()


def inputs(root, paths):
    return next(_input_digests(root, [paths]))


def run_script(root, path):
    if os.name != "nt":
        raise ValueError("Use Windows PowerShell 5.1 with Pester 3.4.0")
    executable = (
        Path(os.environ["SystemRoot"])
        / "System32/WindowsPowerShell/v1.0/powershell.exe"
    )
    env = os.environ.copy()
    # Without PATHEXT Windows PowerShell can treat even icacls.exe as a document.
    env.setdefault("PATHEXT", ".COM;.EXE;.BAT;.CMD")
    env["COMPANION_TEST_SCRIPT"] = path
    run = subprocess.run(
        [
            executable,
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-File",
            root / BRIDGE,
        ],
        cwd=root,
        env=env,
        check=True,
        stdout=subprocess.PIPE,
        creationflags=subprocess.CREATE_NO_WINDOW
        | subprocess.BELOW_NORMAL_PRIORITY_CLASS,
    )
    prefix = b"COMPANION_RESULTS "
    messages = [
        line[len(prefix) :]
        for line in run.stdout.splitlines()
        if line.startswith(prefix)
    ]
    if len(messages) != 1:
        raise ValueError("Missing or duplicate Windows test summary")
    return json.loads(messages[0].decode("utf-8"))


def add_cases(report, path, result):
    cases = result.get("cases")
    if (
        result.get("script") != path
        or result.get("version") != "3.4.0"
        or not isinstance(cases, list)
        or not cases
        or any(
            type(result.get(key)) is not int or result[key] != len(cases)
            for key in ("total", "passed")
        )
    ):
        raise ValueError(f"Incomplete or unexpected results for {path}")
    suite = ET.SubElement(
        report,
        "testsuite",
        name=path,
        tests=str(len(cases)),
        failures="0",
        errors="0",
        skipped="0",
    )
    titles = set()
    for case in cases:
        name = case.get("name")
        if (
            not isinstance(name, str)
            or not name.strip()
            or name in titles
            or re.search(r"[\x00-\x1f]", name)
            or case.get("passed") is not True
            or case.get("result") != "Passed"
            or type(case.get("parameterized")) is not bool
        ):
            raise ValueError(f"Unconfirmed or ambiguous case in {path}")
        titles.add(name)
        ET.SubElement(
            suite,
            "testcase",
            file=path,
            classname=path,
            name=name,
            status="passed",
            parameterized="yes" if case["parameterized"] else "no",
        )


def checksum(report):
    return hashlib.sha256(ET.tostring(report, encoding="utf-8")).hexdigest()


def verify_batch(root, reports):
    # Detect stale inputs and accidental damage. Local results are not signed.
    groups = []
    for report in reports:
        if (
            report.get("format") != FORMAT
            or report.tag != "testsuites"
            or not len(report)
        ):
            raise ValueError("Expected a complete detached Pester result")
        supplied = report.attrib.pop("checksum", None)
        if supplied != checksum(report):
            raise ValueError("Detached Pester result changed")
        report.set("checksum", supplied)
        groups.append([node.get("name") for node in report])
    for report, digest in zip(reports, _input_digests(root, groups), strict=True):
        if report.get("inputs") != digest:
            raise ValueError("Detached Pester inputs changed. Run these scripts again.")


def verify(root, report):
    verify_batch(root, [report])


def collect(root, paths, output):
    if output.exists():
        raise FileExistsError(output)
    before = inputs(root, paths)
    report = ET.Element("testsuites", format=FORMAT, version="3.4.0", inputs=before)
    for path in paths:
        print("Running", path, flush=True)
        add_cases(report, path, run_script(root, path))
        print(report[-1].get("tests"), "passed", flush=True)
    report.set("checksum", checksum(report))
    verify(root, report)
    # Do not expose an interrupted capture as completed evidence.
    staging = output.with_suffix(".pending")
    with staging.open("xb") as stream:
        ET.ElementTree(report).write(stream, encoding="utf-8", xml_declaration=True)
    os.link(staging, output)
    staging.unlink()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("scripts", nargs="+")
    parser.add_argument("--report", required=True, type=Path)
    args = parser.parse_args()
    collect(ROOT, args.scripts, args.report)
