"""Collect workflow evidence only from a fresh run of the candidate software."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import runpy
import subprocess
import sys
from contextlib import contextmanager
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[2]
# These roots include sources, tests and configuration. Documentation can be
# committed after the rehearsal to record its results and the tested revision.
SOURCES = ("apps", "contracts", "crates", "python", "scripts")


def candidate(root=ROOT):
    """Return the same identity for a documentation-only commit."""

    def git(*args):
        return subprocess.check_output(
            ["git", "--no-optional-locks", *args],
            cwd=root,
            env={**os.environ, "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0"},
        )

    # HEAD includes the full tree of every tracked directory, including test
    # fixtures, application source, release config, dependencies and tools.
    rev = git("rev-parse", "HEAD").strip().decode("ascii")
    tree = git("ls-tree", "-z", rev)
    paths = [
        row for row in tree.split(b"\0") if row and row.split(b"\t", 1)[1] != b"docs"
    ]
    dirty = git("diff", "--name-only", "-z", rev, "--")
    if any(path and not path.startswith(b"docs/") for path in dirty.split(b"\0")):
        raise ValueError(
            "Commit the candidate software before collecting workflow evidence."
        )
    # A file not in Git may also be imported by the service, tests or app.
    # The detached runner names its Playwright configurations explicitly.
    pending = git("ls-files", "-z", "--others", "--exclude-standard", "--", *SOURCES)
    for path in pending.decode("utf-8").split("\0"):
        if not path:
            continue
        if re.fullmatch(
            r"apps/aerial-book-builder/playwright\.[\w-]+\.config\.ts", path
        ) and (
            Path(path).name
            not in {"playwright.detached.config.ts", "playwright.historical.config.ts"}
        ):
            continue
        raise ValueError(
            f"Review untracked candidate input {path} before collecting evidence."
        )
    if not paths or rev != git("rev-parse", "HEAD").strip().decode("ascii"):
        raise ValueError("Candidate files changed while identifying the source.")
    return hashlib.sha256(b"\0".join(paths)).hexdigest()


def _receipt(report):
    return report.with_name(report.name + ".workflow.json")


def _metadata(report, identity, *, mobile=False):
    if report.is_symlink() or not report.is_file():
        raise ValueError(f"Missing original report {report}.")
    with report.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    # A standalone producer cannot establish which compiled pages it served.
    # Only the integrated mobile run rebuilds them before starting Node.
    uses_mobile = any(
        (case.get("file") or case.get("classname") or "").endswith(".mjs")
        for case in ET.parse(report).iter("testcase")
    )
    if uses_mobile != mobile:
        raise ValueError("Use workflow_run.py mobile for Node browser evidence.")
    return {"source": identity, "report": digest, "mobile": mobile}


@contextmanager
def capture(report, snapshot=candidate, *, mobile=False):
    """Use around a producer that raises on failure. Never certify an existing result."""
    receipt = _receipt(report)
    if (
        report.exists()
        or receipt.exists()
        or report.is_symlink()
        or receipt.is_symlink()
    ):
        raise ValueError("Choose a fresh workflow result path.")
    before = snapshot()
    yield
    if before != snapshot():
        raise ValueError(
            "Candidate software changed during the check. Repeat this run."
        )
    metadata = _metadata(report, before, mobile=mobile)
    with receipt.open("x", encoding="utf-8") as out:
        json.dump(metadata, out)


def verify(reports, snapshot=candidate):
    if not reports or len({path.resolve() for path in reports}) != len(reports):
        raise ValueError("Choose distinct workflow reports for this candidate.")
    identity = snapshot()
    for report in reports:
        receipt = _receipt(report)
        if not receipt.is_file() or receipt.is_symlink():
            raise ValueError(
                f"Collect {report} with workflow_run.py for this candidate."
            )
        recorded = json.loads(receipt.read_bytes())
        if (
            not isinstance(recorded, dict)
            or _metadata(report, identity, mobile=recorded.get("mobile") is True)
            != recorded
        ):
            raise ValueError(
                f"Stale result or changed report {report}. Repeat this run."
            )


def main():
    """Run the ordinary detached checker, passing through its existing arguments."""
    parser = argparse.ArgumentParser(
        description=__doc__, add_help=False, allow_abbrev=False
    )
    parser.add_argument("--results", required=True)
    options, _ = parser.parse_known_args()
    if sys.argv.count("--results") != 1 or not re.fullmatch(
        r"[a-zA-Z0-9_-]+", options.results
    ):
        parser.error("Supply one --results name.")
    report = ROOT / "tmp/checks" / options.results / "results.xml"
    check = runpy.run_path(str(Path(__file__).with_name("serial_check.py")))
    mobile = sys.argv[1] == "mobile"
    with capture(report, mobile=mobile):
        try:
            if mobile:
                producer = runpy.run_path(
                    str(Path(__file__).with_name("workflow_mobile.py"))
                )
                code = producer["run"](check, sys.argv[2:], report)
            else:
                code = check["main"]()
        except check["Busy"] as exc:
            print(exc, file=sys.stderr)
            raise SystemExit(75) from exc
        if code != 0:
            raise SystemExit(code)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, ET.ParseError, subprocess.CalledProcessError) as exc:
        sys.exit(str(exc))
