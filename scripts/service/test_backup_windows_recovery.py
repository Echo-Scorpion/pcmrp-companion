"""Exercise the Windows recovery scenarios with private synthetic packages only."""

import os
from pathlib import Path
import subprocess

import pytest


pytestmark = pytest.mark.skipif(
    os.name != "nt", reason="Requires Windows PowerShell 5.1"
)


def run_fixture(name, expected, tmp_path):
    script = Path(__file__).with_name(name)
    # Each script owns its GUID folder under Windows TEMP. A nested pytest
    # basename can exceed the Windows PowerShell path limit for quarantined WAL.
    powershell = (
        Path(os.environ["SystemRoot"])
        / "System32/WindowsPowerShell/v1.0/powershell.exe"
    )
    result = subprocess.run(
        [powershell, "-NoProfile", "-NonInteractive", "-File", script],
        cwd=tmp_path,
        capture_output=True,
        stdin=subprocess.DEVNULL,
        text=True,
        creationflags=subprocess.CREATE_NO_WINDOW,
        timeout=180,
    )
    assert result.returncode == 0, (result.stdout + result.stderr)[-1800:]
    assert result.stdout.splitlines().count(expected) == 1, result.stdout[-1000:]


def test_published_receipts_and_retry_order_do_not_displace_a_new_nightly_backup(
    tmp_path,
):
    run_fixture(
        "ManagementBackupQueue.Tests.ps1",
        "Verified ordered publication of pending WAL and application receipts, namespace isolation, and base-only selection.",
        tmp_path,
    )


def test_recovery_never_overwrites_an_unrelated_or_conflicting_backup(tmp_path):
    run_fixture(
        "ManagementBackupPublisher.Tests.ps1",
        "Six isolated backup interruption, conflict and scheduled-budget checks passed.",
        tmp_path,
    )
