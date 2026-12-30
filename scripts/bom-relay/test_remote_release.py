"""Check both peer identities and window revocation using the actual Windows relay."""

import json
import os
import shutil
import socket
import ssl
import struct
import subprocess
from dataclasses import replace
from pathlib import Path
from uuid import uuid4

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.x509.oid import ExtendedKeyUsageOID
from relay_fixture import detached_relay, leaf

from book_builder.service.bom_production_transport import ReleaseUnavailable, SharedReleaseWriter
from book_builder.service.bom_remote_transport import RemoteProductionWriter


@pytest.mark.skipif(os.environ.get("PCMRP_BOM_WRITER_QUALIFICATION") != "1", reason="Detached Windows writer required")
@pytest.mark.timeout(180)
def test_only_the_enrolled_peers_and_current_window_can_release(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "bom-writer/tests"))
    from test_production_existing import enroll

    _, _, manifest, config = enroll()
    manifest.write_text(json.dumps(config), encoding="utf8")
    client = tmp_path / "client"
    writer = RemoteProductionWriter(client, config["instance_id"], config["source_instance_id"])
    parent = config["allowed_parent"]
    with detached_relay(manifest.parent, client, os.environ.get("PCMRP_TEST_RELAY_EXE")):
        session = writer.for_parent(parent)
        assert session.target_id == config["target_id"]
        with pytest.raises(ValueError, match="identity changed"):
            replace(session, peer_digest="0" * 64).run("probe", uuid4(), parent)
        with pytest.raises(ReleaseUnavailable, match="different BOM"):
            writer.for_parent(parent + "X")
        assert session.run("probe", uuid4(), parent)["status"] == "available"
        with pytest.raises(ReleaseUnavailable):
            session.run("create_design", uuid4(), parent)

        # A certificate from a different client cannot even read the one permitted BOM.
        key, other = leaf(ExtendedKeyUsageOID.CLIENT_AUTH)
        (client / "bom-peer/client.pem").write_bytes(other.public_bytes(serialization.Encoding.PEM))
        (client / "bom-peer/client-key.pem").write_bytes(
            key.private_bytes(
                serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
            )
        )
        with pytest.raises(ReleaseUnavailable):
            writer.for_parent(parent)
        # Close the actual data-host manifest during an already-open service session.
        manifest.rename(manifest.with_suffix(".closed"))
        with pytest.raises((OSError, ValueError)):
            session.run("probe", uuid4(), parent)
        (client / "bom-release-remote.json").rename(client / "closed.json")
        with pytest.raises(OSError):
            session.run("apply", uuid4(), parent)
        assert not list((manifest.parent / "bom-writer-journal").glob("*.intent"))


@pytest.fixture
def enrolled_probe(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "bom-writer/tests"))
    from test_production_existing import _enroll_fixture, enroll

    if os.environ.get("PCMRP_EMPTY_RELAY_PROBE") != "1":
        yield enroll()
        return

    # Probe authenticates and pins its target, then replies before a DBF session
    # is opened. Do not resolve, copy or use an existing company here.
    for name in ("PCMRP_TEST_WRITER_EXE", "PCMRP_TEST_RELAY_EXE"):
        monkeypatch.delenv(name, raising=False)
    root = (
        Path(os.environ["LOCALAPPDATA"])
        / "PCMRPCompanion/Rehearsals/engineering-bom-970p/direct-writer-qualification"
    )
    runs = root / "runs"
    assert runs.is_absolute() and runs.is_dir() and runs.resolve(strict=True) == runs
    run = runs / uuid4().hex
    run.mkdir()
    try:
        data = run / "data"
        data.mkdir()
        enrollment = _enroll_fixture(root, data)
        assert not any(data.iterdir())
        yield enrollment
        assert not any(data.iterdir())
        assert not any((run / "backend/bom-writer-journal").iterdir())
    finally:
        # Never remove a redirected directory or anything outside this fresh run.
        if run.resolve(strict=True) != run or run.parent != runs:
            raise RuntimeError("The detached probe folder changed")
        shutil.rmtree(run)


@pytest.mark.skipif(
    os.environ.get("PCMRP_BOM_WRITER_QUALIFICATION") != "1" and os.environ.get("PCMRP_EMPTY_RELAY_PROBE") != "1",
    reason="Detached Windows writer required",
)
@pytest.mark.timeout(180)
def test_shutdown_drains_an_authenticated_request(enrolled_probe, tmp_path):
    _, _, manifest, config = enrolled_probe
    manifest.write_text(json.dumps(config), encoding="utf8")
    client = tmp_path / "client"
    with detached_relay(manifest.parent, client, os.environ.get("PCMRP_TEST_RELAY_EXE")) as process:
        peer = client / "bom-peer"
        binding = json.loads((client / "bom-release-remote.json").read_bytes())
        address = (binding["host"], binding["port"])
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        ctx.verify_flags |= ssl.VERIFY_X509_PARTIAL_CHAIN
        ctx.load_verify_locations(cafile=str(peer / "server.pem"))
        ctx.load_cert_chain(peer / "client.pem", peer / "client-key.pem")
        operation_id = str(uuid4())
        request = json.dumps(
            {
                "operation": "probe",
                "operation_id": operation_id,
                "parent": config["allowed_parent"],
                "enrollment_sha256": binding["window_sha256"],
            }
        ).encode()
        with socket.create_connection(address, timeout=8) as raw, ctx.wrap_socket(raw, server_hostname=address[0]) as tls:
            tls.sendall(struct.pack("!I", len(request)) + request[:-1])
            process.stdin.write(b"\n")
            process.stdin.flush()
            with pytest.raises(subprocess.TimeoutExpired):
                process.wait(timeout=0.25)
            tls.sendall(request[-1:])
            tls.settimeout(95)
            with tls.makefile("rb") as reply:
                size, = struct.unpack("!I", reply.read(4))
                assert 0 < size < 65536
                result = json.loads(reply.read(size))
                assert result["operation_id"] == operation_id
                assert result["status"] == "available"
        assert process.wait(timeout=12) == 0


@pytest.mark.skipif(os.environ.get("PCMRP_BOM_WRITER_QUALIFICATION") != "1", reason="Detached Windows writer required")
@pytest.mark.timeout(180)
def test_remote_master_window_applies_only_an_approved_create(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "bom-writer/tests"))
    from test_production_existing import enroll

    _, _, manifest, config = enroll()
    number = "ECN-REMOTE-LEAF"
    config.update(schema="companion-ecn-release-production-1", allowed_parent=number, release_scope="create_part")
    manifest.write_text(json.dumps(config), encoding="utf8")
    client = tmp_path / "client"
    writer = SharedReleaseWriter(client, config["instance_id"], config["source_instance_id"])
    with detached_relay(manifest.parent, client, os.environ.get("PCMRP_TEST_RELAY_EXE")):
        with pytest.raises(ReleaseUnavailable):
            writer.for_master(number, creating=False)
        session = writer.for_master(number, creating=True)
        desired = {"description": "Remote part", "kind": "P", "location": "", "unit": "EA"}
        operation = uuid4()
        assert session.run("apply_master", operation, number, expected=None, desired=desired)["status"] == "applied"
        assert session.run("recover_master", operation, number, expected=None, desired=desired)["status"] == "already_applied"
        assert session.run("inspect_master", operation, number)["observed"] == desired
