"""Check the public workflow register before considering the requested trial."""

import argparse
import json
import re
import runpy
import subprocess
from xml.etree.ElementTree import ParseError
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REGISTER = ROOT / "docs/analysis/2026-12-25-gembadocs-parity.md"
CHECKS = ROOT / "docs/quality/public-workflows.json"
CANDIDATE = ROOT / "apps/aerial-book-builder/src-tauri/tauri.companion.conf.json"
SECTIONS = (17, 5, 3, 7, 10, 8, 11, 3, 4, 5, 3, 5, 2, 4, 14, 21, 11, 1)
GUIDE_CHECKS = 43
EXPECTED = [
    f"{section:02}.{item:02}"
    for section, size in enumerate(SECTIONS, start=1)
    for item in range(1, size + 1)
] + [f"X{item:02}" for item in range(1, GUIDE_CHECKS + 1)]


def verify_revisions(revisions: dict[str, str], history: list[str]) -> None:
    """Earlier fixes count if this exact candidate includes them."""
    for step, revision in revisions.items():
        if sum(item.startswith(revision) for item in history) != 1:
            raise ValueError(f"{step} needs a unique revision in this checkout.")


def verify_reports(required, links, reports):
    """Use the same source and test-result rules as the defect register."""
    if not reports:
        raise ValueError(
            "Supply passing results using --junit. The checklist alone cannot approve the trial."
        )
    if not isinstance(links, list):
        raise ValueError("Expected a list of workflow checks.")
    engine = runpy.run_path(str(Path(__file__).with_name("defect_properties.py")))
    tested = set()
    cases = {}
    cache = {}
    for row in links:
        if not isinstance(row, dict) or set(row) - {"variants"} != {
            "steps",
            "test",
            "case",
        }:
            raise ValueError("Each workflow check needs steps, test and case.")
        steps = row["steps"]
        if (
            not isinstance(steps, list)
            or not steps
            or not all(isinstance(step, str) and step in required for step in steps)
            or len(set(steps)) != len(steps)
        ):
            raise ValueError("Expected distinct software workflow IDs.")
        checked = engine["check_case"](
            ROOT, row["test"], row["case"], cache, row.get("variants")
        )
        key = (checked["test"], checked["case"])
        if key in cases:
            raise ValueError(f"List all workflows for {key[1]} together.")
        cases[key] = (steps, checked)
        tested.update(steps)
    if missing := sorted(required - tested):
        raise ValueError(f"Missing test references for {', '.join(missing)}.")
    passed = engine["evidence"](reports, [item[1] for item in cases.values()])
    failures = sorted(
        {
            step
            for key, (steps, _) in cases.items()
            if key not in passed
            for step in steps
        }
    )
    if failures:
        raise ValueError(f"Missing passing results for {', '.join(failures)}.")


def _recorded(text, revisions, reports):
    """A change to a result, a link or the case list needs another review."""

    def git(*args):
        return (
            subprocess.check_output(["git", *args], cwd=ROOT)
            .decode("utf-8")
            .replace("\r\n", "\n")
        )

    verify_revisions(revisions, git("rev-list", "HEAD").splitlines())
    for source, content in (
        (REGISTER, text),
        (CHECKS, CHECKS.read_text(encoding="utf-8")),
    ):
        if git("show", "HEAD:" + source.relative_to(ROOT).as_posix()) != content:
            raise ValueError(
                f"Review and record the current {source.name} before checking readiness."
            )
    proof = runpy.run_path(str(Path(__file__).with_name("workflow_run.py")))
    proof["verify"](reports)
    verify_reports(set(revisions), json.loads(CHECKS.read_bytes()), reports)


def assess(text: str, *, ready: bool = False, reports=()) -> Counter[str]:
    """Report coverage without treating a pointer to test code as a passing test."""
    lines = [
        line
        for line in text.splitlines()
        if line.startswith("| ") and not line.startswith(("| ID ", "| --- "))
    ]
    rows = [[field.strip() for field in line.strip("|").split("|")] for line in lines]
    if [row[0] for row in rows] != EXPECTED:
        raise ValueError("Check for missing, reordered or duplicated entries.")
    states: Counter[str] = Counter()
    version = json.loads(CANDIDATE.read_bytes())["version"] if ready else None
    revisions = {}
    for code, action, state, detail, link in rows:
        if (
            not action
            or not detail
            or state not in {"Verified", "External", "Check", "Partial", "Missing"}
        ):
            raise ValueError(f"{code} has an invalid outcome or no explanation.")
        if (state == "External") != (code == "10.03"):
            raise ValueError(
                f"{code} must distinguish working software from independent assurance."
            )
        if state == "Verified":
            result = re.fullmatch(
                r"Pass (\d+\.\d+\.\d+) · ([a-f0-9]{7,40}) · (.{16,})", detail
            )
            if (
                not result
                or len(set(result[2])) == 1
                or re.match(
                    r"^(?:pending|todo|awaiting|tbd|placeholder|unverified|not (?:run|tested|verified))\b",
                    result[3].strip(),
                    re.I,
                )
            ):
                raise ValueError(
                    f"{code} needs a version, revision and observed result."
                )
            if ready and version != result[1]:
                raise ValueError(f"{code} needs a result for candidate {version}.")
            revisions[code] = result[2]
        match = re.search(r"\[Local\]\(\.\./\.\./([A-Za-z0-9_./-]+)\)", link)
        path = (ROOT / match[1]).resolve() if match else ROOT
        if not path.is_relative_to(ROOT) or not path.is_file():
            raise ValueError(f"{code} needs an existing local reference.")
        if code.startswith("X") and not re.search(
            r"\[Guide\]\(https://(?:support\.)?gembadocs\.com/", link
        ):
            raise ValueError(f"{code} needs a guide or demonstration.")
        states[state] += 1
    remaining = sum(states[key] for key in ("Check", "Partial", "Missing"))
    if ready and remaining:
        raise ValueError(
            f"Hold installation. {remaining} open workflows or repeated checks."
        )
    if ready:
        _recorded(text, revisions, reports)
    return states


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, fromfile_prefix_chars="@")
    parser.add_argument(
        "--ready", action="store_true", help="Fail if any software outcome is open."
    )
    parser.add_argument(
        "--junit",
        type=Path,
        action="append",
        default=[],
        help="Passing report to check. Repeat for multiple runs.",
    )
    args = parser.parse_args()
    try:
        totals = assess(
            REGISTER.read_text(encoding="utf-8"), ready=args.ready, reports=args.junit
        )
    except (ValueError, OSError, ParseError, subprocess.CalledProcessError) as exc:
        print(exc)
        return 1
    print(
        f"Public list {sum(SECTIONS)} | Additional checks {GUIDE_CHECKS} | "
        + " | ".join(f"{k} {v}" for k, v in sorted(totals.items()))
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
