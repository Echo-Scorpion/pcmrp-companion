"""Actual Framework assertions admitted by the pilot; no Windows credentials."""

import base64
import json
import subprocess
from dataclasses import replace
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.pilot.admission import BoundRequest, PilotAdmission, Rejected
from book_builder.pilot.api import PolicyOperations
from book_builder.pilot.policy import PolicyService
from pilot_tests.test_service_admission import signing_key  # noqa: F401


def write_framework_key(key, root):
    numbers = key.private_numbers()
    # Framework's ephemeral RSA provider imports this fixed synthetic XML form.
    values = (
        ("Modulus", numbers.public_numbers.n, 256),
        ("Exponent", numbers.public_numbers.e, 3),
        ("P", numbers.p, 128),
        ("Q", numbers.q, 128),
        ("DP", numbers.dmp1, 128),
        ("DQ", numbers.dmq1, 128),
        ("InverseQ", numbers.iqmp, 128),
        ("D", numbers.d, 256),
    )
    key_file = root / "synthetic-key.xml"
    key_file.write_text(
        "<RSAKeyValue>"
        + "".join(
            f"<{name}>{base64.b64encode(value.to_bytes(width, 'big')).decode()}</{name}>"
            for name, value, width in values
        )
        + "</RSAKeyValue>",
        encoding="ascii",
    )
    return key_file


@pytest.fixture
def framework_signer(signing_key, tmp_path):  # noqa: F811
    executable = (
        Path(__file__).resolve().parents[2]
        / "scripts/probes/service-bridge/bin/Release/net481/Pcmrp.BridgeSignerFixture.exe"
    )
    if not executable.is_file():
        pytest.skip("Build the locked Framework signer fixture before native pilot signing checks")
    key_file = write_framework_key(signing_key, tmp_path)

    def sign(request, audience, *, binary=False, launch=False, surface="pilot", **changes):
        value = {
            "audience": audience,
            "sid": "S-1-5-21-1-2-3-1001",
            "method": request.method,
            "path": request.path,
            "body": base64.b64encode(request.body).decode(),
            "content_type": request.content_type,
            "contract": request.contract,
            "cursor": request.cursor,
            "command_id": request.command_id,
            **changes,
        }
        input_file = tmp_path / f"request-{uuid4()}.json"
        input_file.write_text(json.dumps(value), encoding="utf-8")
        arguments = [str(executable), str(key_file), str(input_file), surface]
        if launch:
            assert binary, "Incremental fixture requires owned byte pipes"
            return subprocess.Popen(
                arguments, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW
            )
        return subprocess.run(
            arguments,
            capture_output=True,
            text=not binary,
            timeout=12 if binary else 5,
            check=False,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )

    return sign


def test_framework_inventory_area_routes_are_pilot_v2_only(framework_signer):
    audience = "urn:pcmrp:policy:" + uuid4().hex
    service = "urn:pcmrp:companion:" + uuid4().hex
    view = BoundRequest("GET", "/inventory-areas", b"", "", "pilot-v2", "", "")
    command = BoundRequest("POST", view.path, b"{}", "application/json", "pilot-v2", "", str(uuid4()))
    page = replace(view, path=view.path + "/history/3")
    for request in (view, command, page):
        assert framework_signer(request, audience).returncode == 0
        assert framework_signer(request, audience, contract="pilot-v1").returncode != 0
        assert framework_signer(request, service, surface="service", contract="companion-v1").returncode != 0
    assert framework_signer(command, audience, path=page.path).returncode != 0
    assert framework_signer(view, audience, path=view.path + "/history/03").returncode != 0


def test_framework_policy_command_reaches_durable_admission(policy_instance, signing_key, framework_signer):  # noqa: F811
    admission = PilotAdmission(signing_key.public_key(), policy_instance)
    operations = PolicyOperations(admission, PolicyService(policy_instance))
    request = BoundRequest(
        "POST", "/policy", b'{"expected_revision":"1","days":16}', "application/json", "pilot-v2", "", str(uuid4())
    )
    result = framework_signer(request, admission.audience)
    assert result.returncode == 0, result.stderr
    token = result.stdout.strip()
    status, response = operations.execute(token, request)
    assert status == 200 and response["policy"]["days"] == 16
    with pytest.raises(Rejected, match="assertion_replay"):
        operations.execute(token, request)
    fresh = framework_signer(request, admission.audience)
    assert fresh.returncode == 0, fresh.stderr
    assert operations.execute(fresh.stdout.strip(), request) == (status, response)


def test_framework_signs_all_fixed_routes_and_exact_semantics(policy_instance, signing_key, framework_signer):  # noqa: F811
    admission = PilotAdmission(signing_key.public_key(), policy_instance)
    report_id, command = str(uuid4()), str(uuid4())
    for contract in ("pilot-v1", "pilot-v2"):
        reads = [
            ("/policy", ""),
            ("/events", ""),
            ("/events", "9223372036854775807"),
            (f"/reports/{report_id}", ""),
            (f"/reports/{report_id}/artifact", ""),
        ]
        writes = ["/policy", "/reports", f"/reports/{report_id}/retry"]
        requests = [BoundRequest("GET", path, b"", "", contract, cursor) for path, cursor in reads]
        requests += [
            BoundRequest(
                "POST",
                path,
                '{"text":"\u00c5 \u03a9 \u4e2d\u6587"}'.encode(),
                "application/json",
                contract,
                "",
                command,
            )
            for path in writes
        ]
        for request in requests:
            request.validate()
            result = framework_signer(request, admission.audience)
            assert result.returncode == 0, result.stderr
            token = result.stdout.strip()
            # No request metadata may change between Framework signing and
            # admission, even when both versions/routes are otherwise allowed.
            altered = replace(request, contract="pilot-v2" if contract == "pilot-v1" else "pilot-v1")
            with pytest.raises(Rejected):
                admission.admit(token, altered)
            if request.method == "POST":
                for change in (
                    {"body": b"{}"},
                    {"command_id": str(uuid4())},
                    {"path": "/policy" if request.path != "/policy" else "/reports"},
                ):
                    with pytest.raises(Rejected):
                        admission.admit(token, replace(request, **change))
            elif request.path == "/events":
                with pytest.raises(Rejected):
                    admission.admit(token, replace(request, cursor="1"))
            assert admission.admit(token, request).sid == "S-1-5-21-1-2-3-1001"


@pytest.mark.parametrize(
    "change",
    [
        {"contract": "pilot-v0"},
        {"method": "post"},
        {"path": "/%70olicy"},
        {"path": "/policy/"},
        {"path": "/policy?role=Administrator"},
        {"path": "/reports/../policy"},
        {"path": "/reports/AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA/retry"},
        {"command_id": "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA"},
        {"command_id": "not-an-id"},
        {"cursor": "1"},
        {"content_type": "application/json; charset=utf-8"},
        {"body": ""},
        {"body": base64.b64encode(b"x" * 4097).decode()},
    ],
)
def test_framework_and_python_reject_the_same_ambiguous_write(framework_signer, change):
    request = BoundRequest("POST", "/policy", b"{}", "application/json", "pilot-v2", "", str(uuid4()))
    python_change = {key: base64.b64decode(value) if key == "body" else value for key, value in change.items()}
    with pytest.raises(Rejected):
        replace(request, **python_change).validate()
    result = framework_signer(request, "urn:pcmrp:policy:" + uuid4().hex, **change)
    assert result.returncode == 1 and not result.stdout


@pytest.mark.parametrize("cursor", ["-1", "+1", "01", "9223372036854775808", " 1", "1\n"])
def test_framework_and_python_reject_noncanonical_event_cursors(framework_signer, cursor):
    request = BoundRequest("GET", "/events", b"", "", "pilot-v2", cursor)
    with pytest.raises(Rejected):
        request.validate()
    result = framework_signer(request, "urn:pcmrp:policy:" + uuid4().hex)
    assert result.returncode == 1 and not result.stdout


@pytest.mark.parametrize(
    "change",
    [
        {"sid": "S-1-5-21-1-2-3-01001"},
        {"sid": "S-1-5-21-1-2-3-4294967296"},
        {"sid": "Administrator"},
        {"audience": "urn:pcmrp:python-bridge-proof:" + "a" * 32},
        {"audience": "urn:pcmrp:policy:" + "A" * 32},
    ],
)
def test_framework_does_not_sign_noncanonical_identity_or_wrong_profile(framework_signer, change):
    request = BoundRequest("GET", "/policy", b"", "", "pilot-v2", "")
    audience = change.pop("audience", "urn:pcmrp:policy:" + uuid4().hex)
    result = framework_signer(request, audience, **change)
    assert result.returncode == 1 and not result.stdout
