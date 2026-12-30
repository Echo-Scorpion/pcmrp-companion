"""Synthetic setup boundaries only. Never start a server or look up Windows users."""

import json
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from unittest.mock import MagicMock, Mock

import pytest

from book_builder.pilot import principal_setup
from book_builder.pilot.bootstrap_enrollment import read_bootstrap
from book_builder.pilot.schema import area_digest
from pilot_tests.test_backend_enrollment import enrollment_tool  # noqa: F401
from pilot_tests.test_cluster_preparation import SID, installation  # noqa: F401

STOCKROOM = "S-1-5-21-1-2-3-1002"


def test_prepare_keeps_separate_people_in_protected_inputs_only(
    installation,  # noqa: F811
    enrollment_tool,  # noqa: F811
    monkeypatch,
    capsys,
):
    monkeypatch.setattr(
        "sys.argv",
        ["setup", "--mode", "Prepare", "--root", str(installation), "--allowed-sid", SID, "--stockroom-sid", STOCKROOM],
    )
    assert enrollment_tool.main() == 0
    prepared = read_bootstrap(installation)
    assert (prepared.administrator_sid, prepared.stockroom_sid) == (SID, STOCKROOM)
    receipt = capsys.readouterr().out
    assert json.loads(receipt)["instance_id"] == str(prepared.instance_id)
    claim = (installation / "admin/prepare.launch").read_bytes()
    assert json.loads(receipt)["claimSha256"] == sha256(claim).hexdigest().upper()
    assert SID not in receipt and STOCKROOM not in receipt
    assert not (installation / "database/data").exists()


@pytest.mark.parametrize(
    "stockroom,fault",
    [(None, None), (STOCKROOM, None), (STOCKROOM, "missing"), (STOCKROOM, "swap"), (STOCKROOM, "role")],
)
def test_enroll_seeds_only_the_original_people(
    installation,  # noqa: F811
    enrollment_tool,  # noqa: F811
    monkeypatch,
    stockroom,
    fault,
):
    prepared = enrollment_tool.prepare_cluster(installation, SID, stockroom_sid=stockroom)
    (installation / "signing-public.cer").write_bytes(b"inert")
    now = datetime.now(UTC)
    certificate = Mock(not_valid_before_utc=now - timedelta(days=1), not_valid_after_utc=now + timedelta(days=1))
    certificate.public_key.return_value = Mock(spec=enrollment_tool.rsa.RSAPublicKey, key_size=2048)
    certificate.public_key.return_value.public_bytes.return_value = b"inert"
    certificate.fingerprint.return_value = bytes(32)
    monkeypatch.setattr(enrollment_tool.x509, "load_der_x509_certificate", lambda _: certificate)
    monkeypatch.setattr(enrollment_tool, "write_tls_identity", lambda _: certificate)
    calls = []
    row = {
        "migration_sha256": area_digest(),
        "fixture": "PILOT-STOCK-1/v1",
        "administrator_sid": STOCKROOM if fault == "swap" else SID,
        "stockroom_sid": SID if fault == "swap" else STOCKROOM,
        "administrator_role": "Administrator",
        "stockroom_role": "Administrator" if fault == "role" else "Operator",
    }
    database = MagicMock(conninfo="inert")
    connection = database.connect.return_value.__enter__.return_value
    connection.execute.return_value.fetchone.return_value = None if fault == "missing" else row

    def create(_conninfo, *, instance_id, administrator_sid, stockroom_sid=None, **_):
        calls.append((str(instance_id), administrator_sid, stockroom_sid))
        return database

    monkeypatch.setattr(enrollment_tool, "create_synthetic_instance", create)
    if fault:
        with pytest.raises(ValueError, match="stockroom"):
            enrollment_tool.enroll(installation)
        assert (installation / "admin/backend.launch").is_file()
        assert not any((installation / "backend").iterdir())
        return

    receipt = enrollment_tool.enroll(installation)
    assert receipt["instance_id"] == prepared["instance_id"]
    assert calls == [(prepared["instance_id"], SID, stockroom)]
    assert connection.execute.called is (stockroom is not None)
    assert SID not in json.dumps(receipt) and STOCKROOM not in json.dumps(receipt)
    with pytest.raises(ValueError, match="already been attempted"):
        enrollment_tool.enroll(installation)


@pytest.mark.parametrize(
    "stockroom",
    [SID, "", "S-1-5-18", "S-1-5-21-1-2-3-01002", "S-1-5-21-1-2-3-4294967296", 123],
)
def test_invalid_second_person_cannot_claim_a_fresh_root(installation, enrollment_tool, stockroom):  # noqa: F811
    with pytest.raises(ValueError):
        enrollment_tool.prepare_cluster(installation, SID, stockroom_sid=stockroom)
    assert not any(path.is_file() for path in installation.rglob("*"))


@pytest.mark.parametrize(
    "fault",
    ["swap", "replace", "admin", "same", "missing", "null", "downgrade", "receipt", "unbound", "extra", "duplicate"],
)
def test_changed_pair_is_rejected_before_the_backend_claim(
    installation,  # noqa: F811
    enrollment_tool,  # noqa: F811
    monkeypatch,
    fault,
):
    enrollment_tool.prepare_cluster(installation, SID, stockroom_sid=STOCKROOM)
    path = installation / "admin/bootstrap.json"
    value = json.loads(path.read_text())
    if fault == "swap":
        value.update(administrator_sid=STOCKROOM, stockroom_sid=SID)
    elif fault in ("replace", "admin"):
        value["administrator_sid" if fault == "admin" else "stockroom_sid"] = "S-1-5-21-1-2-3-1003"
    elif fault == "same":
        value["stockroom_sid"] = SID
    elif fault in ("missing", "downgrade"):
        del value["stockroom_sid"]
        if fault == "downgrade":
            value["schema"] = "pilot-bootstrap-1"
    elif fault == "null":
        value["stockroom_sid"] = None
    elif fault in ("receipt", "unbound"):
        receipt = installation / "admin/cluster.complete.json"
        if fault == "receipt":
            receipt.rename(receipt.with_suffix(".retained"))
        else:
            record = json.loads(receipt.read_text())
            record.pop("bootstrapSha256", None)
            receipt.write_text(json.dumps(record))
    elif fault == "extra":
        value["role"] = "Operator"
    data = json.dumps(value)
    if fault == "duplicate":
        data = data[:-1] + f', "stockroom_sid": "{STOCKROOM}"}}'
    path.write_text(data)

    def unexpected(*_args, **_kwargs):
        pytest.fail("Changed enrollment reached the signing or database boundary")

    (installation / "signing-public.cer").write_bytes(b"inert")
    monkeypatch.setattr(enrollment_tool.x509, "load_der_x509_certificate", unexpected)
    monkeypatch.setattr(enrollment_tool, "create_synthetic_instance", unexpected)
    with pytest.raises((ValueError, FileNotFoundError)):
        enrollment_tool.enroll(installation)
    assert not (installation / "admin/backend.launch").exists()


@pytest.mark.parametrize("downgrade", [True, False])
def test_rewriting_both_prepared_files_cannot_replace_the_original_claim(
    installation,  # noqa: F811
    enrollment_tool,  # noqa: F811
    downgrade,
):
    enrollment_tool.prepare_cluster(installation, SID, stockroom_sid=STOCKROOM)
    path = installation / "admin/bootstrap.json"
    receipt = installation / "admin/cluster.complete.json"
    boot = json.loads(path.read_text())
    cluster = json.loads(receipt.read_text())
    if downgrade:
        boot["schema"] = "pilot-bootstrap-1"
        del boot["stockroom_sid"]
        del cluster["bootstrapSha256"]
    else:
        boot.update(stockroom_sid=SID, administrator_sid=STOCKROOM)
        cluster["bootstrapSha256"] = sha256(json.dumps(boot).encode()).hexdigest().upper()
    path.write_text(json.dumps(boot))
    receipt.write_text(json.dumps(cluster))
    with pytest.raises(ValueError, match="claim"):
        read_bootstrap(installation)


def test_two_person_maintenance_cannot_turn_the_administrator_into_the_recorder(
    installation,  # noqa: F811
    enrollment_tool,  # noqa: F811
    monkeypatch,
):
    enrollment_tool.prepare_cluster(installation, SID, stockroom_sid=STOCKROOM)
    instance = str(read_bootstrap(installation).instance_id)
    (installation / "backend/instance.id").write_text(instance)
    (installation / "backend/backend.json").write_text(
        json.dumps(
            {
                "schema": "policy-host-1",
                "synthetic": True,
                "instance_id": instance,
                "conninfo": "host=127.0.0.1 port=18447 dbname=inert",
            }
        )
    )
    changes = []

    def change(*, sid, role, enabled, **_):
        changes.append((sid, role, enabled))

    monkeypatch.setattr(principal_setup, "set_synthetic_principal", change)
    with pytest.raises(ValueError, match="fixed"):
        principal_setup.change_principal(installation, expected_revision=1, role="Operator", enabled=True)
    assert not changes
    principal_setup.change_principal(installation, expected_revision=1, role="Administrator", enabled=False)
    assert changes == [(SID, "Administrator", False)]


@pytest.mark.parametrize(
    "options",
    [
        ["--mode", "Prepare", "--allowed-sid", SID, "--stockroom-sid", SID, "--stockroom-sid", STOCKROOM],
        ["--mode", "Prepare", "--allowed-sid", STOCKROOM, "--allowed-sid", SID, "--stockroom-sid", STOCKROOM],
        ["--mode", "Prepare", "--stockroom-sid", STOCKROOM],
        ["--mode", "Enroll", "--stockroom-sid", STOCKROOM],
        ["--mode", "PrepareBoot", "--profile", "app", "--stockroom-sid", STOCKROOM],
    ],
)
def test_only_initial_preparation_can_select_each_person_once(
    installation,  # noqa: F811
    enrollment_tool,  # noqa: F811
    monkeypatch,
    options,
):
    monkeypatch.setattr("sys.argv", ["setup", "--root", str(installation), *options])
    assert enrollment_tool.main() == 1
    assert not any(path.is_file() for path in installation.rglob("*"))
