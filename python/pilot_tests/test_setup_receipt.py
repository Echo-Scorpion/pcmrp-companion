"""Native preparation receipts corroborate the child result's exact instance."""

import json
import os
import subprocess
from pathlib import Path
from uuid import uuid4

import pytest


@pytest.mark.parametrize("fault", [None, "instance", "schema", "synthetic"])
def test_native_enrollment_corroborates_child_receipt(tmp_path, fault):
    native = (
        Path(__file__).resolve().parents[2]
        / "scripts/probes/policy-service/setup-host/bin/Release/net481/Pcmrp.PilotSetup.exe"
    )
    compiler = Path(os.environ.get("WINDIR", "missing-windows")) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    if not native.is_file() or not compiler.is_file():
        pytest.skip("Built preparation host and Framework compiler are required")
    root = tmp_path / "inert enrollment receipt"
    (root / "admin/temp").mkdir(parents=True)
    (root / "enrollment").mkdir()
    instance = str(uuid4())
    (root / "admin/cluster.id").write_text(instance)
    receipt = {"schema": "pilot-backend-enrolled-1", "synthetic": True, "instance_id": instance}
    if fault == "instance":
        receipt["instance_id"] = str(uuid4())
    elif fault == "schema":
        receipt["schema"] = "another-kind"
    elif fault == "synthetic":
        receipt["synthetic"] = False
    source = root / "inert.cs"
    source.write_text(
        "using System.IO; class Inert { static int Main(string[] args) { "
        'File.WriteAllText(Path.Combine(args[3], "admin", "backend.complete.json"), '
        + json.dumps(json.dumps(receipt))
        + "); return 0; } }",
        encoding="utf-8",
    )
    subprocess.run(
        [
            str(compiler),
            "/nologo",
            "/target:exe",
            f"/out:{root / 'enrollment/PilotBackendEnrollment.exe'}",
            str(source),
        ],
        capture_output=True,
        check=True,
        timeout=20,
    )
    command = [str(native), "--root", str(root), "--operation", "Enroll"]
    outcome = subprocess.run(command, capture_output=True, timeout=10)
    assert outcome.returncode == (0 if fault is None else 1)
    assert (root / "admin/enroll.launch").read_text() == instance
    result = root / "admin/enroll.result.json"
    assert result.exists() == (fault is None)
    if fault is None:
        evidence = json.loads(result.read_text())
        assert evidence["instanceId"] == instance and evidence["jobEmpty"] is True
        assert evidence["exitCode"] == 0 and evidence["forcedStop"] is False
    # Inert fixture creates no database or Windows service. It tests only the
    # helper/child receipt boundary, not genuine bootstrap acceptance.
    assert subprocess.run(command, capture_output=True, timeout=10).returncode == 1
