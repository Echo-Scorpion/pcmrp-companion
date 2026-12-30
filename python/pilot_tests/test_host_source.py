"""Selected file captures become private generations without publication."""

import ctypes
import hashlib
import json
import os
import subprocess
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.service.host_source import prepare_capture
from pcmrp.source_generation import PreparedSourceGeneration
from pilot_tests.frozen_package import copy_frozen_package
from tests.test_source_generation import INSTANCE, SID, make_plan, receipt, source_files


@pytest.fixture
def selected_capture(tmp_path):
    root = tmp_path / "Companion"
    request, instance, capture = uuid4().hex, str(uuid4()), uuid4().hex
    operation = root / "admin/operations" / request
    operation.mkdir(parents=True)
    (root / "backend").mkdir()
    for directory in (root / "admin", root / "backend"):
        (directory / ("service.id" if directory.name == "admin" else "instance.id")).write_text(instance)
        (directory / "source-instance.id").write_text(INSTANCE)
    (operation / "setup.launch").write_bytes(b"companion-setup-1")
    (operation / "host.name").write_text("SYNTHETIC-HOST")
    reader = tmp_path / "PCMRPSourceReader"
    capture_root = reader / "captures" / capture
    capture_root.parent.mkdir(parents=True)
    data = source_files(capture_root)
    encoded = receipt(data, capture=capture)
    (capture_root / "complete.json").write_bytes(encoded)
    configuration = json.dumps(
        {
            "schema": "pcmrp-source-reader-1",
            "instanceId": INSTANCE,
            "host": "SYNTHETIC-HOST",
            "source": r"\\synthetic-host\share\pcmrp",
            "sid": SID,
        }
    ).encode()
    (reader / "reader.json").write_bytes(configuration)
    selected = {
        "schema": "companion-source-capture-1",
        "instance_id": instance,
        "source_instance_id": INSTANCE,
        "capture_id": capture,
        "reader_configuration_sha256": hashlib.sha256(configuration).hexdigest(),
        "receipt_sha256": hashlib.sha256(encoded).hexdigest(),
    }
    (root / "admin/source-capture.json").write_text(json.dumps(selected))
    return root, request, capture_root, selected


def test_selected_capture_preserves_inputs_and_uses_canonical_quantity_policy(selected_capture):
    root, request, capture, selected = selected_capture
    before = {path.name: path.read_bytes() for path in capture.iterdir()}
    result = prepare_capture(root, request)
    assert result["schema"] == "companion-source-prepared-1"
    assert result["instanceId"] == selected["instance_id"]
    assert result["sourceInstanceId"] == INSTANCE
    assert result["requestId"] == request and result["captureId"] == capture.name
    generation = PreparedSourceGeneration(
        root / "admin/operations" / request / "generation",
        result["generationId"],
        result["snapshotSha256"],
        result["receiptSha256"],
        result["capturedAtUtc"],
    )
    with generation.open_reader() as (reader, supply):
        assert make_plan(reader, supply).inventory().part("COMP")["to_make"] == 7
    assert generation.metadata()["backendPublished"] is False
    assert before == {path.name: path.read_bytes() for path in capture.iterdir()}
    assert not (root / "backend/source-refresh.json").exists()
    assert not (root / "generations").exists()
    with pytest.raises(FileExistsError):
        prepare_capture(root, request)


@pytest.mark.parametrize(
    "fault",
    [
        "service",
        "source",
        "capture-path",
        "reader-digest",
        "receipt-digest",
        "extra-field",
        "duplicate-field",
        "missing-claim",
        "backend",
        "unexpected-file",
        "changed-bytes",
        "reader-host",
        "reader-sid",
        "hardlink",
        "native-host",
        "missing-native-host",
    ],
)
def test_invalid_capture_is_never_completed_or_published(selected_capture, fault, tmp_path):
    root, request, capture, selected = selected_capture
    selection = root / "admin/source-capture.json"
    if fault in ("service", "source"):
        selected["instance_id" if fault == "service" else "source_instance_id"] = str(uuid4())
    elif fault == "capture-path":
        selected["capture_id"] = "../escape"
    elif fault in ("reader-digest", "receipt-digest"):
        selected["reader_configuration_sha256" if fault == "reader-digest" else "receipt_sha256"] = "0" * 64
    elif fault == "extra-field":
        selected["source"] = str(tmp_path)
    elif fault == "missing-claim":
        (root / "admin/operations" / request / "setup.launch").unlink()
    elif fault == "native-host":
        (root / "admin/operations" / request / "host.name").write_text("DIFFERENT-HOST")
    elif fault == "missing-native-host":
        (root / "admin/operations" / request / "host.name").unlink()
    elif fault == "backend":
        (root / "backend/source-instance.id").write_text(str(uuid4()))
    elif fault == "unexpected-file":
        (capture / "OTHER.DBF").write_bytes(b"not an admitted table")
    elif fault == "changed-bytes":
        with (capture / "PARTMAST.DBF").open("ab") as output:
            output.write(b"changed")
    elif fault in ("reader-host", "reader-sid"):
        configuration_path = capture.parents[1] / "reader.json"
        configuration = json.loads(configuration_path.read_bytes())
        configuration["host" if fault == "reader-host" else "sid"] = "different"
        encoded = json.dumps(configuration).encode()
        configuration_path.write_bytes(encoded)
        selected["reader_configuration_sha256"] = hashlib.sha256(encoded).hexdigest()
    elif fault == "hardlink":
        (tmp_path / "part-alias").hardlink_to(capture / "PARTMAST.DBF")
    selection.write_text(json.dumps(selected))
    if fault == "duplicate-field":
        selection.write_text('{"schema":"duplicate",' + selection.read_text()[1:])
    with pytest.raises((ValueError, OSError)):
        prepare_capture(root, request)
    assert not (root / "admin/operations" / request / "generation/generation.json").exists()
    assert not (root / "backend/source-refresh.json").exists()
    assert not (root / "generations").exists()


def test_decode_failure_retains_private_attempt_without_adopting_it(selected_capture, monkeypatch):
    from pcmrp.snapshot import SnapshotManager

    root, request, _, _ = selected_capture
    original = SnapshotManager.full_load

    def fail(*_):
        raise RuntimeError("Synthetic interrupted decoding")

    monkeypatch.setattr(SnapshotManager, "full_load", fail)
    with pytest.raises(RuntimeError, match="interrupted"):
        prepare_capture(root, request)
    destination = root / "admin/operations" / request / "generation"
    assert (destination / "capture.json").is_file()
    assert not (destination / "generation.json").exists()
    monkeypatch.setattr(SnapshotManager, "full_load", original)
    with pytest.raises(FileExistsError):
        prepare_capture(root, request)


@pytest.mark.parametrize("changed_capture", [False, True])
@pytest.mark.timeout(90, func_only=True)
def test_actual_native_frozen_preparation_retains_receipt_and_empty_job(selected_capture, changed_capture):
    entry = os.environ.get("PCMRP_COMPANION_ENROLLMENT_FROZEN")
    setup = (
        Path(__file__).resolve().parents[2] / "scripts/service/setup-host/bin/Release/net481/Pcmrp.CompanionSetup.exe"
    )
    if not entry or not setup.is_file():
        pytest.skip("Rebuilt Companion enrollment and native setup owner required")
    root, _, capture, selected = selected_capture
    # Reader enrollment uses the Windows NetBIOS name, not Python's DNS name.
    host_name = ctypes.create_unicode_buffer(256)
    size = ctypes.c_uint32(len(host_name))
    assert ctypes.windll.kernel32.GetComputerNameW(host_name, ctypes.byref(size))
    configuration_path = capture.parents[1] / "reader.json"
    configuration = json.loads(configuration_path.read_bytes())
    configuration["host"] = host_name.value
    encoded_configuration = json.dumps(configuration).encode()
    configuration_path.write_bytes(encoded_configuration)
    selected["reader_configuration_sha256"] = hashlib.sha256(encoded_configuration).hexdigest()
    (root / "admin/source-capture.json").write_text(json.dumps(selected))
    cluster = str(uuid4())
    (root / "database").mkdir()
    (root / "admin/cluster.id").write_text(cluster)
    (root / "database/instance.id").write_text(cluster)
    copy_frozen_package(entry, root / "enrollment", expected="CompanionEnrollment.exe")
    if changed_capture:
        with (capture / "PARTMAST.DBF").open("ab") as output:
            output.write(b"changed")
    request = uuid4().hex
    completed = subprocess.run(
        [str(setup), "--root", str(root), "--operation", "PrepareSource", "--request", request],
        capture_output=True,
        timeout=80,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert completed.returncode == int(changed_capture), completed.stderr.decode()
    operation = root / "admin/operations" / request
    evidence = json.loads((operation / "setup.result.json").read_bytes())
    assert evidence["jobEmpty"] is True and evidence["forcedStop"] is False
    assert evidence["operationVerified"] is not changed_capture
    if not changed_capture:
        encoded = (operation / "operation.json").read_bytes()
        assert evidence["operationSha256"] == hashlib.sha256(encoded).hexdigest().upper()
        result = json.loads(encoded)
        assert result["instanceId"] == selected["instance_id"]
        assert result["captureId"] == capture.name and result["requestId"] == request
        assert (operation / "generation/generation.json").is_file()
    else:
        assert not (operation / "operation.json").exists()
        assert not (operation / "generation/generation.json").exists()
    assert not (root / "backend/source-refresh.json").exists()
    assert not (root / "database/data").exists()
