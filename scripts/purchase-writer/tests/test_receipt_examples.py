"""Per-rule results from the synthetic Windows order and receipt program.

One compilation per test module. Only the in-memory store is linked.
"""

import os
from pathlib import Path
import re
import subprocess
import sys

import pytest


def read_counts(output):
    counts = {}
    total = None
    for line in output.splitlines():
        if line.startswith("Checked "):
            match = re.fullmatch(r"Checked (Check[A-Za-z]+) ([1-9][0-9]*)", line)
            if not match or match[1] in counts or total is not None:
                raise ValueError("Invalid or repeated group")
            counts[match[1]] = int(match[2])
        elif line.startswith("Passed "):
            match = re.fullmatch(
                r"Passed ([1-9][0-9]*) synthetic order and receipt checks\.", line
            )
            if not match or total is not None:
                raise ValueError("Invalid or repeated total")
            total = int(match[1])
    if not counts or sum(counts.values()) != total:
        raise ValueError("Missing or inconsistent results")
    return counts


def test_each_native_assertion_is_counted_once():
    group = "Checked CheckReceiptFields 3\n"
    final = "Passed 3 synthetic order and receipt checks.\n"
    assert read_counts(group + final) == {"CheckReceiptFields": 3}
    for bad in (
        "",
        group,
        final,
        group * 2 + final,
        group + final * 2,
        final + group,
        group.replace("3", "0") + final,
        group.replace("3", "2") + final,
    ):
        with pytest.raises(ValueError):
            read_counts(bad)


def framework_environment():
    # Some noninteractive runners omit this variable. Resolve the Windows
    # known folder for the compiler child only and stay on the pinned SDK.
    env = os.environ.copy()
    # PowerShell otherwise treats the explicit csc.exe path as a document.
    if not env.get("PATHEXT"):
        env["PATHEXT"] = ".EXE"
    if not env.get("ProgramFiles(x86)"):
        import ctypes

        folder = ctypes.create_unicode_buffer(260)
        if ctypes.windll.shell32.SHGetFolderPathW(None, 0x2A, None, 0, folder):
            raise RuntimeError("Could not locate the x86 Program Files folder")
        env["ProgramFiles(x86)"] = folder.value
    refs = (
        Path(env["ProgramFiles(x86)"])
        / "Reference Assemblies/Microsoft/Framework/.NETFramework/v4.5.1"
    )
    cache = Path(env.get("NUGET_PACKAGES") or Path.home() / ".nuget/packages")
    package = "microsoft.netframework.referenceassemblies.net451"
    archive = cache / package / "1.0.3" / f"{package}.1.0.3.nupkg"
    if not (refs / "mscorlib.dll").is_file() and not archive.is_file():
        pytest.skip(
            "Install the pinned .NET 4.5.1 reference assemblies before this offline test"
        )
    return env


@pytest.fixture(scope="module")
def checked():
    if sys.platform != "win32":
        pytest.skip(
            "Windows .NET Framework is required for the in-memory purchase checks"
        )
    script = Path(__file__).with_name("Test-ReceiptChecks.ps1").resolve(strict=True)
    shell = (
        Path(os.environ["SystemRoot"])
        / "System32/WindowsPowerShell/v1.0/powershell.exe"
    )
    result = subprocess.run(
        [str(shell), "-NoProfile", "-NonInteractive", "-File", str(script)],
        cwd=script.parent,
        env=framework_environment(),
        capture_output=True,
        text=True,
        timeout=90,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert result.returncode == 0, result.stderr + result.stdout
    return read_counts(result.stdout)


def test_order_identity_supplier_and_terms(checked):
    assert checked["CheckOrderIdentity"]
    assert checked["CheckSupplierLink"]
    assert checked["CheckNewOrderTerms"]
    assert checked["CheckNativeOrderEffects"]


def test_restored_numbers_cannot_be_reused(checked):
    assert checked["CheckRestoredNumbers"]


def test_rollback_cannot_ignore_reserved_records(checked):
    assert checked["CheckRollbackEvidence"]


def test_quantity_and_pack_requirements(checked):
    assert checked["CheckPackedReceipt"]
    assert checked["CheckIndivisiblePack"]


def test_authorized_holds_between_orders_use_the_latest_checked_part(checked):
    assert checked["CheckSharedInspection"]


def test_inspection_counts_and_posting_dates(checked):
    assert checked["CheckHoldConflicts"]
    assert checked["CheckTimingAndTerms"]


def test_terms_and_stock_costs_across_partial_deliveries(checked):
    assert checked["CheckReceiptFields"]
    assert checked["CheckNativePartial"]


def test_receipt_freight_and_other_lines(checked):
    assert checked["CheckShipmentCharges"]
    assert checked["CheckOtherLineFreight"]
    assert checked["CheckAllocatedFreight"]
    assert checked["CheckAdditionalFreight"]
