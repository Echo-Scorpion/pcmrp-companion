"""Certify the detached employee endpoint with a credential-free request."""

import hashlib
import json
import socket
import ssl
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import pkcs12
from employee_gateway_backend import tls
from shared_capacity_gateway import (
    IIS_LAUNCHER,
    IisRehearsalDeferred,
    iis_gateway,
    require_standalone_iis,
    verified_iis_limits,
    wait_for_test_certificate,
)


@pytest.mark.parametrize(
    "arguments, expected", [({}, "16-10"), ({"profile": "48-10"}, "48-10"), ({"profile": "48-32"}, "48-32")]
)
def test_owned_pfx_and_profile_reach_both_iis_calls(tmp_path, monkeypatch, arguments, expected):
    tls(tmp_path)
    (tmp_path / "backend.pem").rename(tmp_path / "tls.pem")
    (tmp_path / "backend.key").rename(tmp_path / "tls-key.pem")
    instance = uuid4()
    signer = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setattr("shared_capacity_gateway.subprocess.CREATE_NO_WINDOW", 0, raising=False)
    commands = []

    def launched(cmd, **kwargs):
        commands.append(cmd)
        if cmd[-1] != "-Stop":
            (tmp_path / "owned-iis.json").write_text("{}")

    monkeypatch.setattr("shared_capacity_gateway.subprocess.run", launched)
    monkeypatch.setattr("shared_capacity_gateway.wait_for_test_certificate", lambda *args: None)
    with iis_gateway(tmp_path, tmp_path, instance, signer, 54001, **arguments):
        password = (tmp_path / "gateway.password").read_bytes()
        for purpose in ("sign", "tls"):
            pfx = pkcs12.load_pkcs12((tmp_path / f"gateway-{purpose}.pfx").read_bytes(), password)
            assert pfx.cert.friendly_name == f"Companion-Capacity-{instance.hex}".encode("ascii")
    assert len(commands) == 2 and commands[-1][-1] == "-Stop"
    assert [command[command.index("-IisProfile") + 1] for command in commands] == [expected, expected]


def test_deferral_at_setup_never_attempts_unowned_cleanup(tmp_path, monkeypatch):
    tls(tmp_path)
    (tmp_path / "backend.pem").rename(tmp_path / "tls.pem")
    (tmp_path / "backend.key").rename(tmp_path / "tls-key.pem")
    commands = []

    def defer(cmd, **kwargs):
        commands.append(cmd)
        raise subprocess.CalledProcessError(75, cmd)

    monkeypatch.setattr(subprocess, "CREATE_NO_WINDOW", 0, raising=False)
    monkeypatch.setattr(subprocess, "run", defer)
    with pytest.raises(IisRehearsalDeferred, match="before IIS setup"):
        with iis_gateway(tmp_path, tmp_path, uuid4(), rsa.generate_private_key(65537, 2048), 54001):
            pytest.fail("A deferred setup must never run an IIS workload")
    assert len(commands) == 1 and "-Stop" not in commands[0]


@pytest.mark.parametrize(
    "returncode, receipt, allowed",
    [
        (0, b'{"status":"standalone","reason":"standalone-host"}', True),
        (75, b'{"status":"deferred","reason":"companion-source-task"}', False),
        (0, b'{"status":"deferred","reason":"companion-source-task"}', False),
        (75, b'{"status":"standalone","reason":"standalone-host"}', False),
        (0, b'{"status":"standalone","reason":"standalone-host","unexpected":1}', False),
        (1, b"private diagnostic", False),
    ],
)
def test_iis_preflight_requires_a_positive_host_receipt(monkeypatch, returncode, receipt, allowed):
    def probe(cmd, **kwargs):
        assert cmd[-3:] == ["-File", str(IIS_LAUNCHER), "-Preflight"]
        return subprocess.CompletedProcess(cmd, returncode, stdout=receipt, stderr=b"private diagnostic")

    monkeypatch.setattr(subprocess, "CREATE_NO_WINDOW", 0, raising=False)
    monkeypatch.setattr(subprocess, "run", probe)
    if allowed:
        require_standalone_iis()
    else:
        with pytest.raises(IisRehearsalDeferred, match="Full IIS rehearsal deferred") as error:
            require_standalone_iis()
        assert "private diagnostic" not in str(error.value)
        if returncode == 75 and b"companion-source-task" in receipt:
            assert "refresh task" in str(error.value)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows capacity CLI")
@pytest.mark.parametrize("full_iis", [True, False])
def test_host_gate_runs_before_fixture_creation_and_only_for_iis(tmp_path, monkeypatch, full_iis):
    import measure_shared_capacity as driver

    output = tmp_path / "results.json"
    argv = [
        "measure",
        "--employees",
        "10",
        "--events",
        "poll",
        "--payload",
        ".",
        "--payload-version",
        "test",
        "--output",
        str(output),
    ]
    if full_iis:
        argv += ["--iis", "--gateway-bin", "."]
    monkeypatch.setattr(sys, "argv", argv)

    def preflight():
        assert full_iis
        raise IisRehearsalDeferred("Full IIS rehearsal deferred")

    class BackendFixtureReached(Exception):
        pass

    def fixture():
        assert not full_iis
        raise BackendFixtureReached

    monkeypatch.setattr(driver, "require_standalone_iis", preflight)
    monkeypatch.setattr(driver, "private_directory", fixture)
    if full_iis:
        with pytest.raises(SystemExit) as error:
            driver.main()
        assert error.value.code == 75
    else:
        with pytest.raises(BackendFixtureReached):
            driver.main()
    assert not output.exists()


@pytest.mark.parametrize(
    "change", [{}, {"queue_length": 10}, {"instance": "foreign"}, {"port": 54002}, {"max_processes": True}]
)
def test_verified_limits_require_exact_profile_and_fixture(tmp_path, change):
    instance = uuid4()
    limits = {"max_connections": 48, "queue_length": 32, "max_processes": 1, "connection_timeout_seconds": 40}
    receipt = {"instance": instance.hex, "port": 54001, **limits, **change}
    (tmp_path / "effective-limits.json").write_text(json.dumps(receipt))
    if change:
        with pytest.raises(ValueError):
            verified_iis_limits(tmp_path, instance, 54001, "48-32")
    else:
        assert verified_iis_limits(tmp_path, instance, 54001, "48-32") == limits


@pytest.mark.parametrize(
    "options", [["--iis-profile", "48-32"], ["--iis", "--gateway-bin", ".", "--iis-profile", "48-99"]]
)
def test_cli_rejects_profile_without_iis_or_unknown_limits(monkeypatch, options):
    from measure_shared_capacity import main

    argv = ["measure", "--employees", "10", "--events", "poll", "--payload", ".", "--payload-version", "test"]
    argv.extend(["--output", "test.json"])
    monkeypatch.setattr(sys, "argv", argv + options)
    with pytest.raises(SystemExit) as error:
        main()
    assert error.value.code == 2


@pytest.mark.parametrize("wrong_pin, status", [(False, 401), (False, 500), (True, 401)])
def test_requires_certified_employee_handler(tmp_path, wrong_pin, status):
    tls(tmp_path)
    leaf = tmp_path / "backend.pem"
    certificate = x509.load_pem_x509_certificate(leaf.read_bytes())
    digest = hashlib.sha256(certificate.public_bytes(serialization.Encoding.DER)).digest()
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(str(leaf), str(tmp_path / "backend.key"))
    with socket.socket() as listener, ThreadPoolExecutor(max_workers=1) as worker:
        listener.bind(("127.0.0.1", 0))
        listener.settimeout(5)
        listener.listen()
        port = listener.getsockname()[1]

        def serve():
            with listener.accept()[0] as conn:
                try:
                    with server.wrap_socket(conn, server_side=True) as encrypted:
                        with encrypted.makefile("rb") as stream:
                            request = stream.readline()
                        if request:
                            encrypted.sendall(f"HTTP/1.1 {status} Test\r\nContent-Length: 0\r\n\r\n".encode())
                        return request
                except (ConnectionResetError, ConnectionAbortedError):
                    # A client rejecting the pin may close before the peer's TLS
                    # handshake completes. No HTTP request was received.
                    if wrong_pin:
                        return b""
                    raise

        handled = worker.submit(serve)
        if wrong_pin:
            with pytest.raises(ValueError, match="unexpected certificate"):
                wait_for_test_certificate(port, leaf, bytes(32), timeout=2)
            assert handled.result(timeout=5) == b""
        else:
            if status == 401:
                wait_for_test_certificate(port, leaf, digest, timeout=2)
            else:
                with pytest.raises(ValueError, match=f"HTTP {status}"):
                    wait_for_test_certificate(port, leaf, digest, timeout=2)
            assert handled.result(timeout=5) == b"GET /employee/users/access HTTP/1.1\r\n"
