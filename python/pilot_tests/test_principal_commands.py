"""Source command admission against an owned synthetic PostgreSQL fixture."""

import json
from uuid import uuid4

import pytest
from pilot_tests.test_backend_enrollment import enrollment_tool  # noqa: F401
from pilot_tests.test_principal_setup import SID, principal_root, write_principal_root  # noqa: F401
from psycopg.conninfo import make_conninfo

from book_builder.pilot.principal_setup import execute_request, read_principal
from book_builder.pilot.schema import RuntimeDatabase


@pytest.fixture
def unconnected_principal(tmp_path, monkeypatch):
    # File admission must reject before connecting. It needs valid enrollment
    # bytes, not another durable database with hundreds of relations to flush.
    instance = uuid4()
    owner = make_conninfo(
        host="127.0.0.1",
        port=18447,
        dbname="postgres",
        user="pcmrp_pilot_bootstrap",
        password="synthetic-unused-password-" * 2,
        connect_timeout=5,
        sslmode="disable",
    )
    runtime = RuntimeDatabase(
        instance, make_conninfo(owner, dbname=f"pcmrp_pilot_{instance.hex}", user=f"pilot_runtime_{instance.hex}")
    )
    root = write_principal_root(tmp_path, owner, uuid4(), runtime)

    def forbidden(*args, **kwargs):
        pytest.fail("File admission attempted a database connection")

    monkeypatch.setattr("psycopg.connect", forbidden)
    return root, instance


def request(root, instance, mode="ChangePrincipal"):
    directory = root / "admin/operations" / uuid4().hex
    directory.mkdir(parents=True)
    (directory / "setup.launch").write_text(str(instance))
    value = {
        "schema": "pilot-principal-request-1",
        "synthetic": True,
        "instanceId": str(instance),
        "operation": mode,
        "sid": SID,
    }
    if mode == "ChangePrincipal":
        value.update(expectedRevision=1, role="Operator", enabled=False)
    (directory / "principal.intent.json").write_text(json.dumps(value))
    return directory, value


def test_source_cli_retains_change_and_fresh_read_without_replaying_same_request(
    principal_root,  # noqa: F811
    policy_instance,
    enrollment_tool,  # noqa: F811
    monkeypatch,
    capsys,  # noqa: F811
):
    for mode in ("ChangePrincipal", "ReadPrincipal"):
        directory, _ = request(principal_root, policy_instance.instance_id, mode)
        monkeypatch.setattr(
            "sys.argv",
            ["enrollment", "--root", str(principal_root), "--mode", mode, "--request", directory.name],
        )
        assert enrollment_tool.main() == 0
        result = json.loads((directory / "operation.json").read_text())
        assert result == json.loads(capsys.readouterr().out)
        assert result["role"] == "Operator" and result["enabled"] is False and result["revision"] == 2
        assert enrollment_tool.main() == 1
        capsys.readouterr()
    assert read_principal(principal_root)["revision"] == 2


@pytest.mark.parametrize(
    "fault",
    [
        "instance",
        "sid",
        "schema",
        "synthetic",
        "mode",
        "extra",
        "duplicate",
        "launch",
        "revision_bool",
        "revision_string",
        "revision_zero",
        "revision_overflow",
        "role",
        "enabled",
    ],
)
def test_changed_native_intent_is_rejected_before_connecting(unconnected_principal, monkeypatch, fault):
    root, instance = unconnected_principal
    directory, value = request(root, instance)
    changes = {
        "instance": ("instanceId", str(uuid4())),
        "sid": ("sid", "S-1-5-21-1-2-3-1002"),
        "schema": ("schema", "other"),
        "synthetic": ("synthetic", 1),
        "mode": ("operation", "ReadPrincipal"),
        "extra": ("sql", "untrusted"),
        "revision_bool": ("expectedRevision", True),
        "revision_string": ("expectedRevision", "1"),
        "revision_zero": ("expectedRevision", 0),
        "revision_overflow": ("expectedRevision", 2**63 - 1),
        "role": ("role", "administrator"),
        "enabled": ("enabled", 1),
    }
    if fault in changes:
        key, changed = changes[fault]
        value[key] = changed
    text = json.dumps(value)
    if fault == "duplicate":
        text = text[:-1] + ', "enabled": true}'
    if fault == "launch":
        (directory / "setup.launch").write_text(str(uuid4()))
    (directory / "principal.intent.json").write_text(text)

    def forbidden(_):
        pytest.fail("Invalid request reached a database connection")

    monkeypatch.setattr(RuntimeDatabase, "connect", forbidden)
    with pytest.raises(ValueError):
        execute_request(root, directory, "ChangePrincipal")


def test_result_write_failure_keeps_committed_revision_and_requires_fresh_inspection(
    principal_root,  # noqa: F811
    policy_instance,
    enrollment_tool,  # noqa: F811
    monkeypatch,
    capsys,  # noqa: F811
):
    directory, _ = request(principal_root, policy_instance.instance_id)
    monkeypatch.setattr(
        "sys.argv",
        ["enrollment", "--root", str(principal_root), "--mode", "ChangePrincipal", "--request", directory.name],
    )

    def failed_write(*_):
        raise OSError("Synthetic result-publication failure")

    with monkeypatch.context() as patch:
        patch.setattr(enrollment_tool, "_write_new", failed_write)
        assert enrollment_tool.main() == 1
    assert not (directory / "operation.json").exists()
    assert read_principal(principal_root)["revision"] == 2
    assert enrollment_tool.main() == 1  # stale CAS cannot apply the same change twice
    assert "Synthetic result-publication" not in capsys.readouterr().out


@pytest.mark.parametrize("extra", [[], ["--allowed-sid", SID], ["--profile", "app"]])
def test_principal_cli_requires_native_context_without_caller_person_selection(
    tmp_path,
    enrollment_tool,  # noqa: F811
    monkeypatch,
    extra,  # noqa: F811
):
    monkeypatch.setattr("sys.argv", ["enrollment", "--root", str(tmp_path), "--mode", "ReadPrincipal", *extra])
    assert enrollment_tool.main() == 1
