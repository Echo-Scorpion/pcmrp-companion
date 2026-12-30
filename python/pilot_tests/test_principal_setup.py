"""Owned synthetic PostgreSQL; no Windows role, account or service changes."""

import json
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import psycopg
import pytest
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from book_builder.pilot import principal_setup
from book_builder.pilot.policy import Actor, ChangeDefault, Forbidden, PolicyService
from book_builder.pilot.schema import RuntimeDatabase

SID = "S-1-5-21-1-2-3-1001"


def write_principal_root(tmp_path, owner_conninfo, bootstrap_token, policy_instance):
    root = tmp_path / "principal-enrollment"
    for name in ("admin", "backend", "database"):
        (root / name).mkdir(parents=True)
    instance = str(policy_instance.instance_id)
    for name in ("admin/cluster.id", "backend/instance.id", "database/instance.id"):
        (root / name).write_text(instance, encoding="ascii")
    (root / "admin/bootstrap.json").write_text(
        json.dumps(
            {
                "schema": "pilot-bootstrap-1",
                "synthetic": True,
                "instance_id": instance,
                "bootstrap_token": str(bootstrap_token),
                "administrator_sid": SID,
                "owner_conninfo": owner_conninfo,
            }
        ),
        encoding="utf-8",
    )
    (root / "backend/backend.json").write_text(
        json.dumps(
            {
                "schema": "policy-host-1",
                "synthetic": True,
                "instance_id": instance,
                "conninfo": policy_instance.conninfo,
            }
        ),
        encoding="utf-8",
    )
    return root


@pytest.fixture
def principal_root(tmp_path, local_postgres, policy_instance, monkeypatch):
    root = write_principal_root(tmp_path, local_postgres.conninfo, local_postgres.bootstrap_token, policy_instance)
    target = conninfo_to_dict(local_postgres.conninfo)
    monkeypatch.setattr(principal_setup, "DATABASE_PORT", int(target["port"]))
    monkeypatch.setattr(principal_setup, "BOOTSTRAP_ROLE", target["user"])
    return root


def test_existing_tester_demotion_disable_and_restore_are_audited_without_policy_changes(
    principal_root, policy_instance, instance_owner
):
    service, actor = PolicyService(policy_instance), Actor(SID, uuid4())
    before = service.read(actor)
    assert principal_setup.read_principal(principal_root)["revision"] == 1
    result = principal_setup.change_principal(principal_root, expected_revision=1, role="Operator", enabled=True)
    assert result["revision"] == 2 and result["sid"] == SID and result["role"] == "Operator"
    assert service.read(actor) == before
    with pytest.raises(Forbidden):
        service.change(actor, ChangeDefault(uuid4(), before.revision, 16))
    principal_setup.change_principal(principal_root, expected_revision=2, role="Operator", enabled=False)
    with pytest.raises(Forbidden):
        service.read(actor)
    assert principal_setup.read_principal(principal_root)["enabled"] is False
    with pytest.raises(ValueError, match="revision"):
        principal_setup.change_principal(principal_root, expected_revision=2, role="Administrator", enabled=True)
    assert principal_setup.read_principal(principal_root)["enabled"] is False
    principal_setup.change_principal(principal_root, expected_revision=3, role="Administrator", enabled=True)
    assert service.read(actor) == before and service.events(actor, after=0).events == ()
    assert service.audit(actor) == ()
    audit = instance_owner.execute(
        "SELECT revision, previous_role, role, previous_enabled, enabled FROM pilot.principal_audit ORDER BY revision"
    ).fetchall()
    assert audit == [
        (2, "Administrator", "Operator", True, True),
        (3, "Operator", "Operator", True, False),
        (4, "Operator", "Administrator", False, True),
    ]


def test_role_update_does_not_wait_indefinitely_for_a_live_policy_writer(principal_root, instance_owner):
    # Release the held lock before joining the worker even when the regression
    # fails, so the red test cannot strand the temporary database or process.
    with ThreadPoolExecutor(max_workers=1) as workers:
        with instance_owner.transaction():
            instance_owner.execute("SELECT singleton FROM pilot.state WHERE singleton FOR UPDATE")
            pending = workers.submit(
                principal_setup.change_principal, principal_root, expected_revision=1, role="Operator", enabled=True
            )
            with pytest.raises(psycopg.errors.LockNotAvailable):
                pending.result(timeout=4)
    assert principal_setup.read_principal(principal_root)["revision"] == 1
    assert instance_owner.execute("SELECT count(*) FROM pilot.principal_audit").fetchone()[0] == 0


def test_audit_failure_rolls_back_role_and_revision(principal_root, instance_owner):
    instance_owner.execute("""
        CREATE FUNCTION pilot.reject_principal_audit() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'synthetic audit fault'; END $$;
        CREATE TRIGGER reject_principal_audit BEFORE INSERT ON pilot.principal_audit
        FOR EACH ROW EXECUTE FUNCTION pilot.reject_principal_audit();
    """)
    with pytest.raises(psycopg.errors.RaiseException):
        principal_setup.change_principal(principal_root, expected_revision=1, role="Operator", enabled=True)
    observed = principal_setup.read_principal(principal_root)
    assert (observed["role"], observed["revision"], observed["enabled"]) == ("Administrator", 1, True)
    assert instance_owner.execute("SELECT count(*) FROM pilot.principal_audit").fetchone()[0] == 0


def test_competing_role_changes_commit_only_one_expected_revision(principal_root, instance_owner):
    def change(role, enabled):
        try:
            return principal_setup.change_principal(principal_root, expected_revision=1, role=role, enabled=enabled)
        except ValueError as error:
            return error

    with ThreadPoolExecutor(max_workers=2) as workers:
        first = workers.submit(change, "Operator", True)
        second = workers.submit(change, "Administrator", False)
        results = (first.result(timeout=5), second.result(timeout=5))
    assert sum(isinstance(result, dict) for result in results) == 1
    assert sum(isinstance(result, ValueError) for result in results) == 1
    observed = principal_setup.read_principal(principal_root)
    winner = next(result for result in results if isinstance(result, dict))
    assert (observed["role"], observed["enabled"], observed["revision"]) == (winner["role"], winner["enabled"], 2)
    assert instance_owner.execute("SELECT count(*) FROM pilot.principal_audit").fetchone()[0] == 1


def test_missing_tester_mapping_is_not_recreated(principal_root, instance_owner):
    instance_owner.execute("DELETE FROM pilot.principals WHERE sid = %s", (SID,))
    with pytest.raises(ValueError, match="missing"):
        principal_setup.read_principal(principal_root)
    with pytest.raises(ValueError, match="revision"):
        principal_setup.change_principal(principal_root, expected_revision=1, role="Administrator", enabled=True)
    assert instance_owner.execute("SELECT count(*) FROM pilot.principals").fetchone()[0] == 0
    assert instance_owner.execute("SELECT count(*) FROM pilot.principal_audit").fetchone()[0] == 0


@pytest.mark.parametrize(
    "fault",
    [
        "instance",
        "backend-id",
        "database-id",
        "runtime-port",
        "owner-host",
        "owner-options",
        "sid",
        "duplicate",
        "linked",
    ],
)
def test_changed_enrollment_is_rejected_before_any_connection(principal_root, monkeypatch, fault):
    bootstrap = principal_root / "admin/bootstrap.json"
    backend = principal_root / "backend/backend.json"
    value = json.loads(bootstrap.read_text())
    if fault == "instance":
        value["instance_id"] = str(uuid4())
    elif fault in ("backend-id", "database-id"):
        (principal_root / ("backend/instance.id" if fault == "backend-id" else "database/instance.id")).write_text(
            str(uuid4())
        )
    elif fault == "runtime-port":
        runtime = json.loads(backend.read_text())
        runtime["conninfo"] = make_conninfo(runtime["conninfo"], port=1)
        backend.write_text(json.dumps(runtime))
    elif fault == "owner-host":
        value["owner_conninfo"] = make_conninfo(value["owner_conninfo"], host="example.invalid")
    elif fault == "owner-options":
        value["owner_conninfo"] = make_conninfo(value["owner_conninfo"], options="-c statement_timeout=0")
    elif fault == "sid":
        value["administrator_sid"] = "S-1-5-18"
    bootstrap.write_text(json.dumps(value))
    if fault == "duplicate":
        bootstrap.write_text('{"schema":"pilot-bootstrap-1","schema":"pilot-bootstrap-1"}')
    elif fault == "linked":
        (principal_root / "bootstrap-alias").hardlink_to(bootstrap)

    def forbidden(*args, **kwargs):
        pytest.fail("Invalid enrollment opened a database connection")

    monkeypatch.setattr(RuntimeDatabase, "connect", forbidden)
    for call in (
        lambda: principal_setup.read_principal(principal_root),
        lambda: principal_setup.change_principal(principal_root, expected_revision=1, role="Operator", enabled=True),
    ):
        with pytest.raises(ValueError):
            call()


def test_changed_bootstrap_token_cannot_mutate_the_registry(principal_root, instance_owner):
    path = principal_root / "admin/bootstrap.json"
    value = json.loads(path.read_text())
    value["bootstrap_token"] = str(uuid4())
    path.write_text(json.dumps(value))
    with pytest.raises(ValueError, match="not enrolled"):
        principal_setup.change_principal(principal_root, expected_revision=1, role="Operator", enabled=True)
    assert instance_owner.execute("SELECT role, revision FROM pilot.principals").fetchone() == ("Administrator", 1)


def test_enrollment_and_results_do_not_display_bootstrap_credentials(principal_root, local_postgres):
    from book_builder.pilot.bootstrap_enrollment import read_bootstrap

    target = conninfo_to_dict(local_postgres.conninfo)
    bootstrap = read_bootstrap(principal_root, port=int(target["port"]), role=target["user"])
    result = principal_setup.change_principal(principal_root, expected_revision=1, role="Operator", enabled=True)
    display = repr(bootstrap) + json.dumps(result) + json.dumps(principal_setup.read_principal(principal_root))
    assert target["password"] not in display and str(local_postgres.bootstrap_token) not in display
