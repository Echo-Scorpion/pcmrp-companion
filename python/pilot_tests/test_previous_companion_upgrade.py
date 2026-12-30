"""Can the employee keep using their existing Companion work through a staged upgrade?"""

import io
import json
import os
import secrets
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from psycopg import connect, sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.rows import dict_row

from book_builder.service import user_schema
from book_builder.service.api import InventoryOperations
from book_builder.service.database import ServiceRuntimeDatabase
from pilot_tests.conftest import _owned_postgres
from pilot_tests.test_inventory_api import call, context
from pilot_tests.test_optional_systems import access, configure
from pilot_tests.test_service_admission import signing_key  # noqa: F401
from pilot_tests.test_service_enrollment import INSTANCE
from pilot_tests.test_service_policy import ADMIN, OPERATOR
from pilot_tests.test_supplier_quotes import REQUEST, TERMS

# Exact pre-integration source. A shallow clone can skip this check without a network fetch.
TRIAL_060 = "e28ed4cf21da7ed78ea1c658004e3de2d499c3db"
PREVIOUS = "fcd348bed101afeadcb823bc4ebcbb0cd6aab334"


@pytest.fixture
def upgrade_cluster(tmp_path_factory):
    # A restore deliberately leaves an extra database. Give each upgrade its own
    # cluster so the next release still enforces the private-cluster check.
    with _owned_postgres(tmp_path_factory, kind="service") as cluster:
        yield cluster


@pytest.fixture
def previous_service(tmp_path):
    return _service_at(tmp_path, PREVIOUS)


def _service_at(tmp_path, revision):
    git = shutil.which("git")
    if not git:
        pytest.skip("Upgrade proof needs Git and local pre-integration history")
    command = [git, "--no-replace-objects", "-C", str(Path(__file__).resolve().parents[2])]
    env = os.environ | {"GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0"}
    probe = subprocess.run(
        [*command, "cat-file", "-e", revision + "^{commit}"], env=env, capture_output=True, timeout=30
    )
    if probe.returncode:
        pytest.skip(f"Earlier service object {revision} unavailable locally")
    archive = subprocess.run(
        [*command, "archive", "--format=zip", revision, "--", "python"],
        env=env,
        capture_output=True,
        check=True,
        timeout=60,
    )
    with zipfile.ZipFile(io.BytesIO(archive.stdout)) as snapshot:
        assert snapshot.comment.decode("ascii") == revision
        for entry in snapshot.infolist():
            if not entry.filename.endswith((".py", ".sql", ".json")):
                continue
            path = (tmp_path / entry.filename).resolve()
            assert path.is_relative_to(tmp_path.resolve() / "python")
            path.parent.mkdir(exist_ok=True, parents=True)
            with path.open("xb") as stream:
                stream.write(snapshot.read(entry))

    def run(data):
        # The short-lived fixture credentials travel over the child pipe only.
        helper = Path(__file__).with_name("_previous_service.py").resolve()
        result = subprocess.run(
            [sys.executable, "-I", "-B", str(helper)],
            input=json.dumps(data).encode(),
            capture_output=True,
            cwd=tmp_path,
            timeout=120,
        )
        if result.returncode:
            cause = result.stderr.decode("utf8", "replace")
            for value in (data["runtime_password"], data["token"], conninfo_to_dict(data["owner"])["password"]):
                cause = cause.replace(value, "[fixture]")
            pytest.fail("Previous Companion failed to reopen synthetic work\n" + cause[-1600:], pytrace=False)
        return json.loads(result.stdout.splitlines()[-1])["request_id"]

    return run


def _snapshot(owner):
    with connect(owner) as db:
        names = [
            row[0]
            for row in db.execute(
                "SELECT tablename FROM pg_tables WHERE schemaname='companion_service' ORDER BY tablename"
            )
        ]
        query = sql.SQL("SELECT row_to_json(t)::text FROM companion_service.{} t")
        return {name: sorted(row[0] for row in db.execute(query.format(sql.Identifier(name)))) for name in names}


def _restore_and_compare(cluster, runtime, expected):
    """Round trip a synthetic backup to a separate database inside the same private cluster."""
    opts = conninfo_to_dict(cluster.conninfo)
    env = cluster.environment | {
        "PGHOST": opts["host"],
        "PGPORT": opts["port"],
        "PGUSER": opts["user"],
        "PGPASSWORD": opts["password"],
    }
    name = "restore_" + uuid4().hex
    original = conninfo_to_dict(runtime.conninfo)["dbname"]
    with connect(cluster.conninfo, autocommit=True) as db:
        db.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
    archive = cluster.root / "before-first-shift.dump"
    for tool, arguments in (
        ("pg_dump", ["-Fc", "-f", str(archive), original]),
        ("pg_restore", ["--exit-on-error", "-d", name, str(archive)]),
    ):
        command = Path(cluster.executable).with_name(tool + Path(cluster.executable).suffix)
        subprocess.run(
            [command, *arguments], env=env, stdin=subprocess.DEVNULL, check=True, capture_output=True, timeout=120
        )
    with connect(make_conninfo(runtime.conninfo, dbname=name), row_factory=dict_row) as db:
        user_schema.verify_users_extension(db)
    assert _snapshot(make_conninfo(cluster.conninfo, dbname=name)) == expected


def _use_current(service, key, saved):
    def send(path, sid=ADMIN.sid, **fields):
        return call(service, key, path, fields.pop("body", {}), sid=sid, **fields)

    for user in (ADMIN, OPERATOR):
        assert access(send, user.sid) == {"revision": "0", "enabled": [], "supervised": []}
    assert send("/users/systems")[1]["settings"] == []
    assert "systems" not in send("/users/access", OPERATOR.sid)[1]

    def quote(action, body, command=""):
        if command:
            body = {"expected_context": context(service, sid=OPERATOR.sid), **body}
        status, result = send("/quotes/" + action, OPERATOR.sid, body=body, command_id=command)
        assert status == 200, (action, status, result.get("error"))
        return result["request"]

    reference = saved["request_id"]
    assert quote("detail", {"request_id": reference})["replies"][0]["quoted_total"] == "71.75"
    assert quote("create", REQUEST, saved["create"])["request_id"] == reference
    line = {"request_id": reference, "part_number": "007", "supplier_id": "V1", "expected_revision": None}
    assert quote("reply", line | TERMS, saved["reply"])["replies"][0]["quoted_total"] == "71.75"
    assert configure(send, service)[0] == 200
    assert access(send)["enabled"] == ["dispatch"]
    assert configure(send, service, expected_revision="1", mode="off", members=[])[0] == 200
    assert access(send)["enabled"] == []


def _assert_preserved_principals(before, after):
    """The profile migration adds exactly one field and must keep every employee."""
    expected = [json.loads(row) for row in before["principals"]]
    current = [json.loads(row) for row in after["principals"]]
    assert len(expected) == len(current) == 2
    assert all("removed" not in row for row in expected)
    for employee in current:
        removed = employee.pop("removed")
        assert removed is False
    assert sorted(json.dumps(row, sort_keys=True) for row in current) == sorted(
        json.dumps(row, sort_keys=True) for row in expected
    )


def _seed(cluster, previous_service, tmp_path, **commands):
    assert cluster.root.resolve().parent == tmp_path.resolve().parent
    opts = conninfo_to_dict(cluster.conninfo)
    assert opts["host"] == "127.0.0.1" and opts["dbname"] == "postgres" and opts["user"] == "pcmrp_service_bootstrap"
    identity = uuid4()
    saved = {
        "owner": cluster.conninfo,
        "token": str(cluster.bootstrap_token),
        "identity": str(identity),
        "runtime_password": secrets.token_urlsafe(40),
        "create": str(uuid4()),
        "reply": str(uuid4()),
        **commands,
    }
    saved["request_id"] = previous_service(saved)
    owner = make_conninfo(cluster.conninfo, dbname="pcmrp_service_" + identity.hex)
    runtime = ServiceRuntimeDatabase(
        identity,
        UUID(INSTANCE),
        make_conninfo(owner, user="service_runtime_" + identity.hex, password=saved["runtime_password"]),
    )
    return saved, owner, runtime


@pytest.mark.timeout(480, func_only=True)
def test_interrupted_upgrade_old_and_new_clients_and_restore(
    previous_service,
    upgrade_cluster,
    signing_key,  # noqa: F811
    monkeypatch,
    tmp_path,
):
    cluster = upgrade_cluster
    saved, owner, runtime = _seed(cluster, previous_service, tmp_path)
    original = _snapshot(owner)
    assert len(original["principals"]) == 2 and len(original["quote_requests"]) == len(original["quote_replies"]) == 1
    assert "systems_schema" not in original and "quote_review_schema" not in original

    def upgrade():
        return user_schema.install_users_schema(
            cluster.conninfo, bootstrap_token=cluster.bootstrap_token, runtime=runtime
        )["installed"]

    schedule = user_schema.create_schedule_extension

    def interrupt(*args):
        schedule(*args)
        raise InterruptedError("Last extension interrupted")

    with monkeypatch.context() as changes:
        changes.setattr(user_schema, "create_schedule_extension", interrupt)
        with pytest.raises(InterruptedError, match="Last extension interrupted"):
            upgrade()
    assert _snapshot(owner) == original
    assert previous_service(saved) == saved["request_id"]

    before = _snapshot(owner)
    assert upgrade() is True
    upgraded = _snapshot(owner)
    _assert_preserved_principals(before, upgraded)
    for name, rows in before.items():
        if name != "principals":
            assert upgraded[name] == rows, name
    assert "quote_review_schema" in upgraded and "systems_schema" in upgraded and not upgraded["system_changes"]
    assert upgrade() is False
    assert _snapshot(owner) == upgraded
    assert previous_service(saved) == saved["request_id"]

    with runtime.pooled() as pooled:
        service = InventoryOperations(
            signing_key.public_key(), pooled, generations=tmp_path / "generations", source_instance=UUID(INSTANCE)
        )
        try:
            _use_current(service, signing_key, saved)
        finally:
            service.close()
    assert previous_service(saved) == saved["request_id"]
    assert upgrade() is False
    final = _snapshot(owner)
    for table in (
        "quote_requests",
        "quote_replies",
        "quote_commands",
        "policy_versions",
        "source_generations",
    ):
        assert final[table] == original[table], table
    _assert_preserved_principals(original, final)
    assert len(final["system_changes"]) == 2
    _restore_and_compare(cluster, runtime, final)


@pytest.mark.timeout(560, func_only=True)
def test_trial_upgrade_keeps_preliminary_assembly_and_quote_through_interruption_and_restore(
    upgrade_cluster,
    signing_key,  # noqa: F811
    monkeypatch,
    tmp_path,
):
    """The 0.1.60 trial already has pilot schemas. Exercise the subsequent migration."""
    cluster = upgrade_cluster
    trial = _service_at(tmp_path, TRIAL_060)
    saved, owner, runtime = _seed(cluster, trial, tmp_path, bom_command=str(uuid4()))
    original = _snapshot(owner)
    assert "systems_schema" in original and "quote_review_schema" in original
    assert len(original["preliminary_bom_revisions"]) == len(original["quote_replies"]) == 1

    def upgrade():
        return user_schema.install_users_schema(
            cluster.conninfo, bootstrap_token=cluster.bootstrap_token, runtime=runtime
        )["installed"]

    install = user_schema.install_kanban

    def interrupt(*args):
        install(*args)
        raise InterruptedError("Trial upgrade interrupted")

    with monkeypatch.context() as changes:
        changes.setattr(user_schema, "install_kanban", interrupt)
        with pytest.raises(InterruptedError, match="Trial upgrade interrupted"):
            upgrade()
    assert _snapshot(owner) == original
    assert trial(saved) == saved["request_id"]

    assert upgrade() is True
    upgraded = _snapshot(owner)
    assert upgrade() is False
    assert _snapshot(owner) == upgraded
    with runtime.pooled() as pooled:
        pooled._pool.wait(timeout=15)
        service = InventoryOperations(
            signing_key.public_key(), pooled, generations=tmp_path / "generations", source_instance=UUID(INSTANCE)
        )
        try:
            _use_current(service, signing_key, saved)
            status, result = call(
                service, signing_key, "/engineering/bom/open", {"parent_part_number": "UTLN-TEST"}, sid=OPERATOR.sid
            )
            assert status == 200
            bom = result["bom"]
            assert bom["parent_part_number"] == "UTLN-TEST" and bom.get("native_release") is None
            (source,) = bom["source_lines"]
            draft = bom["draft"]
            assert (draft["revision"], draft["actor_sid"]) == (1, OPERATOR.sid)
            (line,) = draft["lines"]
            assert (source["part_number"], source["quantity"]) == ("COMP", 10)
            assert (line["part_number"], line["quantity"]) == ("COMP", 3)
        finally:
            service.close()

    final = _snapshot(owner)
    for table in (
        "preliminary_bom_revisions",
        "quote_requests",
        "quote_replies",
        "quote_commands",
        "source_generations",
    ):
        assert final[table] == original[table], table
    _assert_preserved_principals(original, final)
    assert len(final["system_changes"]) == 2
    _restore_and_compare(cluster, runtime, final)
