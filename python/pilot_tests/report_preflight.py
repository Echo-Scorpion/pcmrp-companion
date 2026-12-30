"""Check a selected source Report before any database fixtures start."""

import os
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
HOST = ROOT / "scripts/probes/policy-service/report-host/bin/Release/net481/Pcmrp.ReportHost.exe"
WORKER = ROOT / "python/book_builder/pilot/report_worker.py"
_PROBE = """\
from importlib.util import find_spec
from pathlib import Path
import sys

module = find_spec('book_builder.pilot.report_worker')
sys.exit(0 if module and module.origin and Path(module.origin).samefile(sys.argv[1]) else 1)
"""


def check(session, *, windows):
    if not windows or session.config.option.collectonly:
        return
    if not any(item.get_closest_marker("report_source") for item in session.items) or not HOST.is_file():
        return
    # The native helper starts from the attempt folder without the checkout
    # on PYTHONPATH. A successful import in pytest alone proves very little.
    with tempfile.TemporaryDirectory(prefix="report-check-") as folder:
        env = {"TEMP": folder, "TMP": folder}
        if root := os.environ.get("SystemRoot"):
            env.update(SystemRoot=root, windir=root, PATH=str(Path(root) / "System32"))
        if data := os.environ.get("ProgramData"):
            env["ProgramData"] = data
        try:
            result = subprocess.run(
                [sys.executable, "-B", "-c", _PROBE, str(WORKER)],
                cwd=folder,
                env=env,
                timeout=15,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired):
            result = None
    if result is None or result.returncode:
        raise pytest.UsageError(
            "The isolated Windows Report worker could not load this checkout. "
            "Use its editable Python environment. A PYTHONPATH setting only reaches the coordinator."
        )
