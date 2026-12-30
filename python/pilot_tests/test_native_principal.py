"""Native principal request/result binding with an inert child, no host changes."""

import hashlib
import json
import os
import subprocess
from pathlib import Path
from uuid import uuid4

import pytest
from pilot_tests.test_native_commands import NATIVE

SID = "S-1-5-21-1-2-3-1001"


@pytest.fixture
def native_principal(tmp_path):
    compiler = Path(os.environ.get("WINDIR", "missing")) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    if not NATIVE.is_file() or not compiler.is_file():
        pytest.skip("Built native owner and Framework compiler required")
    root = tmp_path / "principal native"
    for name in ("admin/temp", "admin/operations", "enrollment"):
        (root / name).mkdir(parents=True)
    instance = str(uuid4())
    (root / "admin/cluster.id").write_text(instance)
    (root / "admin/bootstrap.json").write_text(
        json.dumps(
            {
                "schema": "pilot-bootstrap-1",
                "synthetic": True,
                "instance_id": instance,
                "administrator_sid": SID,
                "owner_conninfo": "unused inert child",
                "bootstrap_token": str(uuid4()),
            }
        )
    )

    def run(operation="ChangePrincipal", fault=None, arguments=None, revision=1):
        request = uuid4().hex
        directory = root / "admin/operations" / request
        change = operation == "ChangePrincipal"
        result = {
            "schema": "pilot-principal-change-1" if change else "pilot-principal-state-1",
            "synthetic": True,
            "instanceId": instance,
            "sid": SID,
            "role": "Operator",
            "enabled": False,
            "revision": revision + 1,
        }
        if change:
            result["expectedRevision"] = revision
        faults = {
            "schema": ("schema", "other"),
            "instance": ("instanceId", str(uuid4())),
            "sid": ("sid", SID + "1"),
            "synthetic": ("synthetic", 1),
            "role": ("role", "Administrator" if change else "Unknown"),
            "enabled": ("enabled", True if change else "false"),
            "revision": ("revision", revision),
            "revision_bool": ("revision", True),
            "revision_fraction": ("revision", 2.5),
            "expected": ("expectedRevision", revision + 1),
            "extra": ("extra", True),
        }
        if fault in faults:
            key, value = faults[fault]
            result[key] = value
        source = root / "inert.cs"
        source.write_text(
            "using System.IO; class Inert { static int Main() { File.WriteAllText("
            + json.dumps(str(directory / "operation.json"))
            + ","
            + json.dumps(json.dumps(result))
            + "); return 0; } }"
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
        command += (
            arguments
            if arguments is not None
            else (["--expected-revision", str(revision), "--role", "Operator", "--enabled", "false"] if change else [])
        )
        completed = subprocess.run(command, capture_output=True, timeout=15)
        return completed, directory, command

    return run


@pytest.mark.parametrize("operation", ["ReadPrincipal", "ChangePrincipal"])
def test_native_records_exact_principal_intent_and_result(native_principal, operation):
    completed, directory, command = native_principal(operation, revision=2**32)
    assert completed.returncode == 0
    intent = json.loads((directory / "principal.intent.json").read_text())
    assert intent["operation"] == operation and intent["sid"] == SID
    if operation == "ChangePrincipal":
        assert intent["expectedRevision"] == 2**32 and intent["enabled"] is False
    receipt = json.loads((directory / "setup.result.json").read_text())
    assert receipt["operation"] == operation and receipt["exitCode"] == 0
    assert receipt["jobEmpty"] is True and receipt["forcedStop"] is False
    assert receipt["operationSha256"] == hashlib.sha256((directory / "operation.json").read_bytes()).hexdigest().upper()
    assert subprocess.run(command, capture_output=True, timeout=10).returncode == 1


@pytest.mark.parametrize(
    "operation,fault",
    [
        ("ChangePrincipal", value)
        for value in (
            "schema",
            "instance",
            "sid",
            "synthetic",
            "role",
            "enabled",
            "revision",
            "revision_bool",
            "revision_fraction",
            "expected",
            "extra",
        )
    ]
    + [("ReadPrincipal", value) for value in ("role", "enabled", "revision_bool", "extra")],
)
def test_native_does_not_accept_a_child_result_for_another_change(native_principal, operation, fault):
    completed, directory, _ = native_principal(operation, fault)
    assert completed.returncode == 1
    assert (directory / "principal.intent.json").exists()
    assert (directory / "operation.json").exists()
    assert not (directory / "setup.result.json").exists()


@pytest.mark.parametrize(
    "arguments",
    [
        [],
        ["--allowed-sid", SID],
        ["--expected-revision", "01", "--role", "Operator", "--enabled", "true"],
        ["--expected-revision", "9223372036854775807", "--role", "Operator", "--enabled", "true"],
        ["--expected-revision", "1", "--role", "Administrator", "--enabled", "True"],
    ],
)
def test_native_invalid_change_arguments_leave_no_request_or_child(native_principal, arguments):
    completed, directory, _ = native_principal(arguments=arguments)
    assert completed.returncode != 0
    assert not directory.exists()
