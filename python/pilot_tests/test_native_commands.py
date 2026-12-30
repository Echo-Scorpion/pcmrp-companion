"""Owned native installer invocation and exact per-request child receipts."""

import hashlib
import json
import os
import subprocess
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.pilot.bootstrap_enrollment import preparation_claim
from pilot_tests.frozen_package import copy_frozen_package
from pilot_tests.test_boot_history import stopped_host  # noqa: F401

BASE = Path(__file__).resolve().parents[2]
NATIVE = BASE / "scripts/probes/policy-service/setup-host/bin/Release/net481/Pcmrp.PilotSetup.exe"


@pytest.mark.parametrize(
    "operation,fault",
    [
        (operation, fault)
        for operation in ("Prepare", "PrepareAppBoot", "PrepareDatabaseBoot", "RecoverReport")
        for fault in (None, "instance", "schema")
    ]
    + [
        ("PrepareAppBoot", "profile"),
        ("PrepareDatabaseBoot", "boot"),
        ("RecoverReport", "boot"),
        ("RecoverReport", "status"),
        ("Prepare", "synthetic"),
        ("PrepareAppBoot", "synthetic"),
    ],
)
def test_native_request_corroborates_fixed_child_operation(tmp_path, operation, fault):
    _assert_native_request(tmp_path, operation, fault)


@pytest.mark.parametrize("fault", [None, "swap", "missing", "binding", "claim"])
def test_native_prepare_binds_both_people_to_the_child_receipt(tmp_path, fault):
    _assert_native_request(tmp_path, "Prepare", fault, paired=True)


def _assert_native_request(tmp_path, operation, fault, *, paired=False):
    compiler = Path(os.environ.get("WINDIR", "missing-windows")) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    if not NATIVE.is_file() or not compiler.is_file():
        pytest.skip("Built native setup host and Framework compiler are required")
    root = tmp_path / "inert operation"
    for name in ("admin/temp", "admin/operations", "enrollment", "runtime", "database-runtime"):
        (root / name).mkdir(parents=True, exist_ok=True)
    instance, request, boot = str(uuid4()), uuid4().hex, uuid4().hex
    if operation != "Prepare":
        (root / "admin/cluster.id").write_text(instance)
    profile = "database" if operation == "PrepareDatabaseBoot" else "app"
    result = {
        "schema": "pilot-boot-prepared-1",
        "synthetic": True,
        "instanceId": instance,
        "profile": profile,
        "bootToken": boot,
        "previousBoot": None,
        "files": [],
    }
    if operation == "Prepare":
        result = {"schema": "pilot-cluster-prepared-1", "synthetic": True, "instance_id": instance, "port": 18447}
    elif operation == "RecoverReport":
        result = {
            "schema": "pilot-service-recovery-1",
            "instanceId": instance,
            "bootToken": boot,
            "status": "no-change",
        }
    if fault == "instance":
        result["instance_id" if operation == "Prepare" else "instanceId"] = str(uuid4())
    elif fault == "schema":
        result["schema"] = "unrelated-command"
    elif fault == "profile":
        result["profile"] = "database"
    elif fault == "boot":
        result["bootToken"] = uuid4().hex
    elif fault == "status":
        result["status"] = "cleanup-required"
    elif fault == "synthetic":
        result["synthetic"] = 1
    source = root / "inert.cs"
    writes = {
        "admin/operations/" + request + "/operation.json": json.dumps(result),
        "database-runtime/boot.id" if profile == "database" else "runtime/boot.id": boot,
    }
    if operation == "Prepare":
        writes["admin/cluster.id"] = instance
        writes["admin/cluster.complete.json"] = json.dumps(
            {"schema": "pilot-cluster-prepared-1", "synthetic": True, "instance_id": instance}
        )
    guard = ""
    administrator = "S-1-5-21-1-2-3-1001"
    stockroom = "S-1-5-21-1-2-3-1002"
    if paired:
        guard = (
            'if (args.Length != 10 || args[6] != "--allowed-sid" || args[7] != "'
            + administrator
            + '" || args[8] != "--stockroom-sid" || args[9] != "'
            + stockroom
            + '") return 1;'
        )
        bootstrap = {
            "schema": "pilot-bootstrap-2",
            "synthetic": True,
            "instance_id": instance,
            "administrator_sid": stockroom if fault == "swap" else administrator,
            "stockroom_sid": administrator if fault == "swap" else stockroom,
            "owner_conninfo": "inert",
            "bootstrap_token": str(uuid4()),
        }
        if fault == "missing":
            del bootstrap["stockroom_sid"]
        writes["admin/bootstrap.json"] = json.dumps(bootstrap)
        digest = hashlib.sha256(writes["admin/bootstrap.json"].encode()).hexdigest().upper()
        result["bootstrapSha256"] = "A" * 64 if fault == "binding" else digest
        claim = preparation_claim(administrator, stockroom)
        writes["admin/prepare.launch"] = claim.decode("ascii")
        result["claimSha256"] = "A" * 64 if fault == "claim" else hashlib.sha256(claim).hexdigest().upper()
        writes["admin/cluster.complete.json"] = json.dumps(result)
        writes["admin/operations/" + request + "/operation.json"] = json.dumps(result)
    statements = "".join(
        "File.WriteAllText(" + json.dumps(str(root / name)) + "," + json.dumps(value) + ");"
        for name, value in writes.items()
    )
    source.write_text(
        "using System.IO; class Inert { static int Main(string[] args) {" + guard + statements + "return 0; } }"
    )
    subprocess.run(
        [
            str(compiler),
            "/nologo",
            "/target:exe",
            f"/out:{root / 'enrollment/PilotBackendEnrollment.exe'}",
            str(source),
        ],
        check=True,
        capture_output=True,
        timeout=20,
    )
    command = [str(NATIVE), "--root", str(root), "--operation", operation, "--request", request]
    if operation == "Prepare":
        command += ["--allowed-sid", administrator]
        if paired:
            command += ["--stockroom-sid", stockroom]
    completed = subprocess.run(command, capture_output=True, timeout=15)
    assert completed.returncode == (0 if fault is None else 1)
    retained = root / "admin/operations" / request
    assert (retained / "setup.launch").is_file()
    assert (retained / "setup.result.json").exists() == (fault is None)
    if fault is None:
        receipt = json.loads((retained / "setup.result.json").read_text())
        assert receipt["instanceId"] == instance and receipt["operation"] == operation
        assert receipt["requestId"] == request and receipt["jobEmpty"] is True
        assert receipt["exitCode"] == 0 and receipt["forcedStop"] is False
        assert (
            receipt["operationSha256"] == hashlib.sha256((retained / "operation.json").read_bytes()).hexdigest().upper()
        )
    assert subprocess.run(command, capture_output=True, timeout=10).returncode == 1


@pytest.mark.parametrize("profile", ["app", "database"])
def test_frozen_boot_preparation_uses_native_owner(stopped_host, profile):  # noqa: F811
    frozen = os.environ.get("PCMRP_PILOT_ENROLLMENT_FROZEN")
    if not frozen or not NATIVE.is_file():
        pytest.skip("Rebuilt frozen enrollment entry and native owner required")
    root, instance, prior = stopped_host
    copy_frozen_package(frozen, root / "enrollment", expected="PilotBackendEnrollment.exe")
    for name in ("admin/temp", "admin/operations"):
        (root / name).mkdir()
    request = uuid4().hex
    command = [
        str(NATIVE),
        "--root",
        str(root),
        "--operation",
        "PrepareAppBoot" if profile == "app" else "PrepareDatabaseBoot",
        "--request",
        request,
    ]
    subprocess.run(command, capture_output=True, timeout=15, check=True)
    directory = root / "admin/operations" / request
    result = json.loads((directory / "operation.json").read_text())
    assert result["previousBoot"] == (prior.hex if profile == "app" else None)
    assert result["instanceId"] == str(instance) and result["profile"] == profile
    receipt = json.loads((directory / "setup.result.json").read_text())
    assert receipt["jobEmpty"] is True and receipt["forcedStop"] is False and receipt["exitCode"] == 0
    assert subprocess.run(command, capture_output=True, timeout=10).returncode == 1
