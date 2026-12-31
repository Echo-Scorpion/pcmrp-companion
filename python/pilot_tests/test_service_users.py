"""Two authenticated Windows people on the ordinary enrolled service and real policy database."""

import os
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from uuid import uuid4

import psycopg
import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service import account_directory, enrollment, user_schema, windows_accounts
from book_builder.service.api_contract import ContextChanged
from book_builder.service.store import Forbidden
from book_builder.service.suggestions_schema import SUGGESTIONS_SQL_SHA256
from book_builder.service.user_schema import install_users_schema, verify_users_extension
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, context, operations  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

OTHER = "S-1-5-21-1-2-3-1244"
MANAGER = "S-1-5-21-1-2-3-1234"
PERSON = r"OFFICE\Employee"
MANAGER_NAME = r"OFFICE\Manager"
FLAGS = {
    "assign_part_types": False,
    "manage_part_types": False,
    "manage_users": False,
    "submit_suggestions": False,
    "edit_bom_drafts": False,
    "release_boms": False,
}


@pytest.fixture
def users(operations, signing_key, monkeypatch):  # noqa: F811
    accounts = {PERSON: OTHER, MANAGER_NAME: MANAGER, r"OFFICE\Owner": ADMIN.sid}
    monkeypatch.setattr(
        windows_accounts, "resolve_person", lambda name: (accounts[name], name) if name in accounts else None
    )
    monkeypatch.setattr(account_directory, "eligible_selection", windows_accounts.resolve_person)
    monkeypatch.setattr(
        windows_accounts, "name_for_sid", lambda sid: next((k for k, v in accounts.items() if sid == v), None)
    )

    def send(path, sid=ADMIN.sid, **fields):
        return call(operations, signing_key, path, fields.pop("body", {}), sid=sid, **fields)

    def save(name=PERSON, expected=None, revision=None, sid=ADMIN.sid, key=None, enabled=True, **flags):
        body = {
            "expected_context": context(operations, sid=sid),
            "account_name": name,
            "expected_sid": expected,
            "expected_revision": revision,
            "enabled": enabled,
            "permissions": FLAGS | flags,
        }
        return send("/users/save", sid, body=body, command_id=key or str(uuid4()))

    return send, save, accounts


def test_manager_may_administer_employee_grants_and_replay_without_promoting_anyone(users, operations, policies):  # noqa: F811
    send, save, accounts = users
    with pytest.raises(Forbidden):
        send("/users/list", OPERATOR.sid)
    assert send("/users/access", OPERATOR.sid)[1]["permissions"] == FLAGS
    assert all(send("/users/access")[1]["permissions"].values())
    assert save(MANAGER_NAME, manage_users=True)[1]["revision"] == "1"
    assert send("/users/access", MANAGER)[1]["permissions"] == FLAGS | {"manage_users": True}
    cmd = str(uuid4())
    saved = save(sid=MANAGER, key=cmd, assign_part_types=True, manage_part_types=True)
    assert saved[0] == 200 and saved[1]["status"] == "applied"
    assert save(sid=MANAGER, key=cmd, assign_part_types=True, manage_part_types=True) == saved
    assert save(sid=MANAGER, key=cmd)[1]["status"] == "changed_command"
    rows = send("/users/list", MANAGER)[1]["users"]
    employee = next(row for row in rows if row["sid"] == OTHER)
    assert employee["account_name"] == PERSON and employee["role"] == "Operator"
    assert employee["permissions"] == FLAGS | {"assign_part_types": True, "manage_part_types": True}
    assert save(MANAGER_NAME, MANAGER, "1", sid=MANAGER, assign_part_types=True)[1]["status"] == "protected_user"
    assert save(r"OFFICE\Owner", ADMIN.sid, "1", sid=MANAGER, enabled=False)[1]["status"] == "protected_user"
    assert save(r"OFFICE\Owner", ADMIN.sid, "1", enabled=False)[1]["status"] == "protected_user"
    assert save(r"OFFICE\Missing", sid=MANAGER)[1]["status"] == "unknown_account"
    with pytest.raises(Forbidden):
        send("/users/list", OTHER)
    assert send("/inventory/query", OTHER, body={"search": "COMP"})[0] == 200
    # Reuses of the same Windows name must not silently retarget an old grant.
    accounts[PERSON] = "S-1-5-21-1-2-3-1333"
    assert save(expected=OTHER, revision="1", sid=MANAGER)[1]["status"] == "stale_user"
    del accounts[PERSON]
    assert save(expected=OTHER, revision="1", sid=MANAGER, enabled=False)[1]["status"] == "applied"
    with pytest.raises(Forbidden):
        send("/users/access", OTHER)
    with pytest.raises(Forbidden):
        send("/inventory/query", OTHER, body={"search": "COMP"})
    assert save(MANAGER_NAME, MANAGER, "1", enabled=False)[0] == 200
    with pytest.raises(Forbidden):
        save(sid=MANAGER, key=cmd, assign_part_types=True, manage_part_types=True)
    actual = (
        policies[3]
        .execute(
            "SELECT count(*) FROM companion_service.user_commands WHERE actor_sid=%s AND command_id=%s",
            (MANAGER, cmd),
        )
        .fetchone()
    )
    assert actual == (1,)


def test_renamed_employee_retains_identity_and_reassigned_name_never_inherits_access(users):
    send, save, accounts = users
    assert save(assign_part_types=True)[0] == 200
    renamed = r"OFFICE\Renamed"
    accounts[renamed] = accounts.pop(PERSON)
    # An already open editor has an old label; refreshing shows the actual Windows name.
    assert save(PERSON, OTHER, "1", manage_users=True)[1]["status"] == "stale_user"
    replacement = "S-1-5-21-1-2-3-8998"
    accounts[PERSON] = replacement
    listed = next(row for row in send("/users/list")[1]["users"] if row["sid"] == OTHER)
    assert listed["account_name"] == renamed and listed["permissions"]["assign_part_types"]
    assert save(PERSON, OTHER, "1", manage_users=True)[1]["status"] == "stale_user"
    assert save(renamed, OTHER, "1", enabled=False)[0] == 200
    assert save(renamed, OTHER, "2", manage_users=True)[0] == 200
    assert send("/users/access", OTHER)[1]["permissions"] == FLAGS | {"manage_users": True}
    with pytest.raises(Forbidden):
        send("/users/access", replacement)
    # The deleted identity may still be disabled. Reusing its former name never
    # permits re-enabling a different person with the original employee's grants.
    del accounts[renamed]
    assert save(renamed, OTHER, "3", enabled=False)[0] == 200
    assert save(renamed, OTHER, "4", manage_users=True)[1]["status"] == "unknown_account"
    assert save(PERSON, OTHER, "4", manage_users=True)[1]["status"] == "stale_user"


def test_assignment_and_catalog_permissions_are_independent_even_on_direct_service_calls(users, operations, policies):  # noqa: F811
    send, save, _ = users
    assert save(assign_part_types=True)[0] == 200
    actor = context(operations, sid=OTHER)

    def command(path, fields, rev="1", key=None):
        return send(
            "/policy/" + path,
            OTHER,
            body={"expected_context": actor, "expected_revision": rev, **fields},
            command_id=key or str(uuid4()),
        )

    parts = {"parts": [{"part_number": n, "ticket_type": "FAB"} for n in ("COMP", "COMP2")]}
    key = str(uuid4())
    assert command("classifications", parts, key=key)[0] == 200
    policy = send("/users/access", OTHER)[1]
    assert policy["role"] == "Operator"
    with pytest.raises(Forbidden):
        command("classifications", {"parts": [{"part_number": "COMP", "ticket_type": None}]})
    assert (
        command("classifications", {"parts": [{"part_number": "COMP", "ticket_type": "MISSING"}]}, "2")[1]["reason"]
        == "unknown_part_type"
    )
    with pytest.raises(Forbidden):
        command("part-types/create", {"value": {"name": "NEW", "color": "#123456"}})
    with pytest.raises(Forbidden):
        command("part-lead", {"part_number": "COMP", "days": 7})
    assert save(expected=OTHER, revision="1", manage_part_types=True)[0] == 200
    with pytest.raises(Forbidden):
        command("classifications", parts, key=key)
    assert command("part-types/create", {"value": {"name": "NEW", "color": "#123456"}}, "2")[0] == 200
    with pytest.raises(Forbidden):
        command("part-types/update", {"name": "NEW", "changes": {"description": "changed"}}, "3")
    with pytest.raises(Forbidden):
        command("type-default", {"name": "NEW", "days": 5}, "3")
    assert command("part-types/delete", {"name": "NEW"}, "3")[0] == 200
    assert policies[3].execute(
        "SELECT DISTINCT role FROM companion_service.policy_audit WHERE actor_sid=%s", (OTHER,)
    ).fetchall() == [("Operator",)]


def test_two_managers_do_not_overwrite_another_save_and_wrong_context_is_rejected(users, operations):  # noqa: F811
    send, save, _ = users
    assert save()[0] == 200

    def change(flag):
        return save(expected=OTHER, revision="1", **{flag: True})[1]["status"]

    with ThreadPoolExecutor(2) as workers:
        assert sorted(workers.map(change, ("manage_users", "assign_part_types"))) == ["applied", "stale_user"]
    fields = {
        "expected_context": context(operations, sid=OPERATOR.sid),
        "account_name": PERSON,
        "enabled": True,
        "expected_revision": None,
        "expected_sid": None,
        "permissions": FLAGS,
    }
    with pytest.raises(ContextChanged):
        send("/users/save", body=fields, command_id=str(uuid4()))
    with pytest.raises(Rejected):
        send("/users/save", body=fields | {"role": "Administrator"}, command_id=str(uuid4()))


def test_catalog_manager_can_edit_display_settings_but_cannot_change_sourcing(users, operations, policies):  # noqa: F811
    send, save, _ = users
    assert save(assign_part_types=True)[0] == 200
    body = {"expected_context": context(operations, sid=OTHER), "expected_revision": "1", "name": "CNC Plasma"}

    def update(changes):
        return send("/policy/part-types/update", OTHER, body=body | {"changes": changes}, command_id=str(uuid4()))

    with pytest.raises(Forbidden):
        update({"show_in_mrp": False})
    assert save(expected=OTHER, revision="1", manage_part_types=True)[0] == 200
    with pytest.raises(Forbidden):
        update({"show_in_mrp": False, "sourcing": "make"})
    for invalid in ({"show_in_mrp": "false"}, {"show_in_shortages": None}, {"shortage_destination": "unlisted"}):
        with pytest.raises(Rejected):
            update(invalid)
    assert update({"show_in_shortages": False, "shortage_destination": "work-orders"})[1]["status"] == "applied"
    public = operations.inventory.policy.read(OPERATOR, include_workflows=True)
    assert public.values.part_types[1].shortage_destination == "work-orders"
    assert policies[3].execute("SELECT role,operation FROM companion_service.policy_audit").fetchall() == [
        ("Operator", "update_part_type")
    ]


@pytest.mark.parametrize(
    "previous_extension",
    ["none", "employees", "suggestions", "workflows", "quotes", "engineering", "purchase_limits", "preparation"],
)
def test_schema5_install_and_replay(service_database, service_cluster, monkeypatch, previous_extension):  # noqa: F811
    from pilot_tests.test_service_enrollment import INSTANCE, UUID, Baseline, baseline

    def install(runtime):
        return install_users_schema(
            service_cluster.conninfo, bootstrap_token=service_cluster.bootstrap_token, runtime=runtime
        )

    installed = install(service_database)
    assert installed["installed"] is False and installed["sql_sha256"] == SUGGESTIONS_SQL_SHA256
    with service_database.connect() as c:
        verify_users_extension(c)
        assert c.execute("SELECT enabled,role FROM companion_service.principals").fetchone() == {
            "enabled": True,
            "role": "Administrator",
        }
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            c.execute("UPDATE companion_service.principals SET role='Administrator'")
    with service_database.connect() as c, pytest.raises(psycopg.errors.InsufficientPrivilege):
        c.execute("SELECT companion_service.save_employee(%s,%s,1,'x',false,false,false,false)", (ADMIN.sid, ADMIN.sid))
    with service_database.connect() as c, pytest.raises(psycopg.errors.InsufficientPrivilege):
        c.execute("SELECT companion_service.save_employee(%s,%s,1,'x',false,false,false,false)", (OTHER, ADMIN.sid))
    with service_database.connect() as c, pytest.raises(psycopg.errors.InsufficientPrivilege):
        c.execute("UPDATE companion_service.personal_menus SET layout='side'")
    with service_database.connect() as c, pytest.raises(psycopg.errors.InsufficientPrivilege):
        c.execute("DELETE FROM companion_service.suggestion_reviews")
    with monkeypatch.context() as old:

        def create_previous(connection, runtime_role):
            if previous_extension in ("purchase_limits", "preparation"):
                user_schema.create_users_extension(connection, runtime_role)
                return
            if previous_extension != "none":
                user_schema._create_user_registry(connection, runtime_role)
            if previous_extension in ("suggestions", "workflows", "quotes", "engineering"):
                user_schema.create_suggestions_extension(connection, runtime_role)
            if previous_extension in ("workflows", "quotes", "engineering"):
                user_schema.create_workflow_extension(connection, runtime_role)
            if previous_extension in ("quotes", "engineering"):
                user_schema.create_quote_extension(connection, runtime_role)
            if previous_extension == "engineering":
                user_schema.create_bom_extension(connection, runtime_role)
                user_schema.create_bom_access(connection, runtime_role)

        old.setattr(user_schema, "create_personal_settings", lambda *_: None)
        if previous_extension != "preparation":
            old.setattr(user_schema, "create_preparation_extension", lambda *_: None)
        old.setattr(enrollment, "create_users_extension", create_previous)
        prior = enrollment.create_service_database(
            service_cluster.conninfo,
            bootstrap_token=service_cluster.bootstrap_token,
            instance_id=uuid4(),
            source_instance=UUID(INSTANCE),
            administrator_sid=ADMIN.sid,
            runtime_password="fixture-password" * 4,
            baseline=Baseline(source_id="old", capture_sha256="a" * 64, values=baseline()),
        )
    with prior.connect() as c:
        assert not user_schema.has_personal_settings(c)
        if previous_extension == "preparation":
            verify_users_extension(c)
        before = c.execute("SELECT * FROM companion_service.enrollment").fetchone()
        if previous_extension != "none":
            assert c.execute("SELECT sql_sha256 FROM companion_service.users_schema").fetchone()["sql_sha256"] == (
                user_schema.USER_SQL_SHA256
            )
            c.execute(
                "SELECT companion_service.save_employee(%s,%s,NULL,%s,true,true,false,false)",
                (ADMIN.sid, OTHER, PERSON),
            )
    assert install(prior)["installed"] is True
    assert install(prior)["installed"] is False
    with prior.connect() as c:
        assert user_schema.has_personal_settings(c)
        assert c.execute("SELECT * FROM companion_service.enrollment").fetchone() == before
        verify_users_extension(c)
        assert c.execute("SELECT bool_and(prepare_purchases) AS allowed FROM companion_service.principals").fetchone()[
            "allowed"
        ]
        expected = [
            {"sid": ADMIN.sid, "role": "Administrator", "assign_part_types": False, "submit_suggestions": False}
        ]
        if previous_extension != "none":
            expected.append({"sid": OTHER, "role": "Operator", "assign_part_types": True, "submit_suggestions": False})
        assert (
            c.execute(
                "SELECT sid,role,assign_part_types,submit_suggestions FROM companion_service.principals ORDER BY sid"
            ).fetchall()
            == expected
        )
        assert c.execute("SELECT count(*) AS n FROM companion_service.suggestions").fetchone()["n"] == 0


def test_suggestion_outcome_upgrade_preserves_review_history_and_replays_once(service_cluster, monkeypatch):  # noqa: F811
    from book_builder.service import personal_schema
    from pilot_tests.test_service_enrollment import INSTANCE, UUID, Baseline, baseline

    with monkeypatch.context() as old:
        old.setattr(personal_schema, "PERSONAL_SQL", personal_schema.PREVIOUS_PERSONAL_SQL)
        old.setattr(personal_schema, "PERSONAL_DIGEST", personal_schema.PREVIOUS_PERSONAL_DIGEST)
        prior = enrollment.create_service_database(
            service_cluster.conninfo,
            bootstrap_token=service_cluster.bootstrap_token,
            instance_id=uuid4(),
            source_instance=UUID(INSTANCE),
            administrator_sid=ADMIN.sid,
            runtime_password="fixture-password" * 4,
            baseline=Baseline(source_id="prior", capture_sha256="a" * 64, values=baseline()),
        )
    with prior.connect() as c:
        verify_users_extension(c)
        assert not personal_schema.supports_outcomes(c)
        identity = c.execute(
            "INSERT INTO companion_service.suggestions (actor_sid,command_id,submitted_by,message) "
            "VALUES (%s,%s,'Example','An existing suggestion') RETURNING suggestion_id",
            (ADMIN.sid, uuid4()),
        ).fetchone()["suggestion_id"]
        before = c.execute(
            "INSERT INTO companion_service.suggestion_reviews "
            "(suggestion_id,actor_sid,command_id,request,state,sender_visible,internal_note) "
            "VALUES (%s,%s,%s,'{}','resolved',true,'For administrators') RETURNING *",
            (identity, ADMIN.sid, uuid4()),
        ).fetchone()
    for changed in (True, False):
        assert (
            install_users_schema(
                service_cluster.conninfo, bootstrap_token=service_cluster.bootstrap_token, runtime=prior
            )["installed"]
            is changed
        )
    with prior.connect() as c:
        verify_users_extension(c)
        assert personal_schema.supports_outcomes(c)
        assert c.execute("SELECT * FROM companion_service.suggestion_reviews").fetchall() == [before]
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            c.execute("UPDATE companion_service.suggestion_reviews SET state='complete'")


@pytest.mark.skipif(os.name != "nt", reason="Windows host account directory required")
def test_windows_lookup_resolves_current_person_and_rejects_group_unknown_and_unqualified():
    authority = os.environ.get("USERDOMAIN")
    name = os.environ.get("USERNAME")
    if not authority or not name:
        pytest.skip("Current named Windows user unavailable")
    account = f"{authority}\\{name}"
    found = windows_accounts.resolve_person(account)
    assert found and found[1].casefold() == account.casefold()
    assert windows_accounts.name_for_sid(found[0]) == found[1]
    assert windows_accounts.resolve_person(r"BUILTIN\Administrators") is None
    assert windows_accounts.resolve_person(authority + "\\unknown-" + uuid4().hex[:8]) is None
    assert windows_accounts.resolve_person(name) is None


def test_suggestion_submit_is_independent_private_and_idempotent(users, operations):  # noqa: F811
    send, save, _ = users
    key = str(uuid4())
    message = "Prefer this:\r\n\tShow open orders in the list."
    body = {"expected_context": context(operations, sid=OTHER), "message": "  " + message + "  "}

    def submit(original=body, command=key):
        return send("/suggestions/submit", OTHER, command_id=command, body=original)

    assert save(manage_users=True, manage_part_types=True, assign_part_types=True)[0] == 200
    with pytest.raises(Forbidden):
        submit()
    with pytest.raises(Forbidden):
        send("/suggestions/list", OTHER)
    assert save(expected=OTHER, revision="1", submit_suggestions=True)[0] == 200
    with ThreadPoolExecutor(2) as workers:
        a, b = list(workers.map(lambda _: submit(), range(2)))
    assert a == b and a[0] == 200
    assert submit(body | {"message": "different"}) == (409, {"error": "changed_command"})
    with pytest.raises(Forbidden):
        send("/suggestions/list", OTHER)
    page = send("/suggestions/list")[1]
    assert page["next_before_id"] is None
    (only,) = page["suggestions"]
    assert only["suggestion_id"] == a[1]["suggestion_id"] and only["message"] == message
    assert only["submitted_by"] == PERSON and datetime.fromisoformat(only["submitted_at"]).utcoffset() is not None
    for bad in ("   ", "x" * 4001, "insert\x00null", "vertical\x0btab"):
        with pytest.raises(Rejected):
            submit(body | {"message": bad}, str(uuid4()))
    with pytest.raises(Rejected):
        submit(body | {"submitted_by": "fake author"})
    with pytest.raises(ContextChanged):
        submit(body | {"expected_context": context(operations)})
    assert save(expected=OTHER, revision="2", submit_suggestions=False)[0] == 200
    with pytest.raises(Forbidden):
        submit()
    assert send("/suggestions/list")[1] == page


def test_suggestion_inbox_keyset_stays_stable_and_keeps_different_authors(users, operations):  # noqa: F811
    send, save, _ = users

    def submit(sid, message, key):
        status, result = send(
            "/suggestions/submit",
            sid,
            command_id=key,
            body={"expected_context": context(operations, sid=sid), "message": message},
        )
        assert status == 200
        return result["suggestion_id"]

    assert save(submit_suggestions=True)[0] == 200
    key = str(uuid4())
    first = submit(ADMIN.sid, "First", key)
    second = submit(OTHER, "Second", key)

    def next_page(**params):
        return send("/suggestions/list", body={"limit": 1, **params})[1]

    page = next_page()
    assert page["next_before_id"] == second and page["suggestions"][0]["suggestion_id"] == second
    latest = submit(OTHER, "New arrival", str(uuid4()))
    page = next_page(before_id=second)
    assert page["next_before_id"] is None and page["suggestions"][0]["suggestion_id"] == first
    assert page["suggestions"][0]["submitted_by"] == r"OFFICE\Owner"
    assert next_page()["suggestions"][0]["suggestion_id"] == latest
    assert next_page(before_id=first)["suggestions"] == []
    for params in ({"limit": 51}, {"before_id": "0"}, {"before_id": "9223372036854775808"}):
        with pytest.raises(Rejected):
            next_page(**params)


def test_legacy_grant_edits_and_replays_preserve_suggestions(users, operations, policies):  # noqa: F811
    send, save, _ = users
    assert save(submit_suggestions=True)[0] == 200
    old = {
        "expected_context": context(operations),
        "account_name": PERSON,
        "expected_sid": OTHER,
        "expected_revision": "1",
        "enabled": True,
        "permissions": {"assign_part_types": True, "manage_part_types": True, "manage_users": False},
    }
    key = str(uuid4())
    applied = send("/users/save", body=old, command_id=key)
    assert applied[1]["status"] == "applied"
    assert send("/users/save", body=old, command_id=key) == applied
    assert (
        send(
            "/users/save",
            body=old | {"permissions": old["permissions"] | {"submit_suggestions": False}},
            command_id=key,
        )[1]["status"]
        == "changed_command"
    )
    assert send("/users/access", OTHER)[1]["permissions"] == old["permissions"] | {
        "submit_suggestions": True,
        "edit_bom_drafts": False,
        "release_boms": False,
    }
    # The .29 frozen worker uses the original database function after a software return.
    policies[3].execute(
        "SELECT companion_service.save_employee(%s,%s,2,%s,true,false,true,false)", (ADMIN.sid, OTHER, PERSON)
    )
    assert send("/users/access", OTHER)[1]["permissions"] == FLAGS | {
        "manage_part_types": True,
        "submit_suggestions": True,
    }


def test_account_picker_uses_local_windows_people_and_hides_registered_identities(users, monkeypatch):
    send, save, accounts = users
    # Registry has Owner and Operator; the manager can add employees, but the
    # picker excludes her own existing row and any disabled Companion account.
    assert save(MANAGER_NAME, manage_users=True)[0] == 200
    accounts.update(
        {
            r"OFFICE\Pat": "S-1-5-21-1-2-3-1290",
            r"OFFICE\Patty": "S-1-5-21-1-2-3-1291",
        }
    )
    monkeypatch.setattr(account_directory, "_host", lambda: "OFFICE")

    def entry(name, rid, display=None, flags=0x200):
        return account_directory._Account(name, display, flags, rid)

    rows = [
        entry("Owner", 1001),
        entry("Manager", 1234),
        entry("Employee", 1244, "Sam Example"),
        entry("Patty", 1291),
        entry("Pat", 1290, "Pat Smith"),
        entry("Guest", 501),
        entry("machine$", 1500),
        entry("Disabled", 1300, flags=0x202),
        entry("Locked", 1301, flags=0x210),
        entry("Trust", 1302, flags=0xA00),
        entry("Reissued", 1400),
    ]
    accounts[r"OFFICE\Reissued"] = "S-1-5-21-1-2-3-1401"
    monkeypatch.setattr(account_directory, "_local_accounts", lambda: rows)

    def query(**criteria):
        return send("/users/search-accounts", MANAGER, body=criteria)[1]

    with pytest.raises(Forbidden):
        send("/users/search-accounts", OPERATOR.sid)
    first = query(query="PAT", limit=1)
    assert first["authority"] == "OFFICE" and first["has_more"]
    assert first["accounts"] == [
        {"sid": accounts[r"OFFICE\Pat"], "account_name": r"OFFICE\Pat", "display_name": "Pat Smith"}
    ]
    assert [o["account_name"] for o in query()["accounts"]] == [PERSON, r"OFFICE\Pat", r"OFFICE\Patty"]
    assert query(query="sam ex")["accounts"][0]["account_name"] == PERSON
    assert query(query=r"OFFICE\empl")["accounts"][0]["account_name"] == PERSON
    assert query(query="no matches")["accounts"] == []
    assert save(expected=None, enabled=False)[0] == 200
    assert query(query="Employee")["accounts"] == []
    with pytest.raises(Rejected):
        query(limit=26)
    with pytest.raises(Rejected):
        query(server="another-server")
    # Exact non-local lookup never enumerates either local or domain accounts.
    monkeypatch.setattr(
        account_directory, "_local_accounts", lambda: pytest.fail("Qualified lookup enumerated accounts")
    )
    domain = r"COMPANY\Alex"
    person = account_directory.AccountChoice("S-1-5-21-9-8-7-1200", domain, "Alex Doe")
    monkeypatch.setattr(
        account_directory, "_exact_account", lambda host, name: person if host == "OFFICE" and name == domain else None
    )
    assert query(query=domain)["accounts"][0]["account_name"] == domain
    assert query(query=r"COMPANY\Missing")["accounts"] == []


def test_account_picker_rechecks_management_after_directory_read(users, monkeypatch):
    send, save, _ = users
    assert save(MANAGER_NAME, manage_users=True)[0] == 200

    def revoke_while_reading(*_):
        assert save(MANAGER_NAME, MANAGER, "1", enabled=False)[0] == 200
        return "OFFICE", []

    monkeypatch.setattr(account_directory, "search_people", revoke_while_reading)
    with pytest.raises(Forbidden):
        send("/users/search-accounts", MANAGER)


def test_selected_employee_is_bound_to_windows_person_and_name_at_save(users, operations, monkeypatch):  # noqa: F811
    send, _, accounts = users
    monkeypatch.setattr(account_directory, "eligible_selection", lambda n: (accounts[n], n) if n in accounts else None)
    body = {
        "expected_context": context(operations),
        "account_name": PERSON,
        "expected_sid": None,
        "expected_revision": None,
        "enabled": True,
        "permissions": FLAGS,
        "selected_sid": MANAGER,
    }

    def submit(fields, command=None):
        return send("/users/save", body=fields, command_id=command or str(uuid4()))

    assert submit(body)[1]["status"] == "stale_user"
    assert all(row["sid"] != OTHER for row in send("/users/list")[1]["users"])
    body["selected_sid"] = OTHER
    key = str(uuid4())
    applied = submit(body, key)
    assert applied[1]["status"] == "applied"
    del accounts[PERSON]
    assert submit(body, key) == applied
    assert (
        submit(body | {"account_name": r"OFFICE\NoAccount", "selected_sid": MANAGER})[1]["status"] == "unknown_account"
    )
    with pytest.raises(Rejected):
        submit(body | {"expected_sid": OTHER, "expected_revision": "1"})


@pytest.mark.skipif(os.name != "nt", reason="Windows account directory required")
def test_native_picker_returns_canonical_local_accounts_and_does_not_modify_them():
    host, choices = account_directory.search_people("", set(), 5)
    assert host and len(choices) <= 5
    for choice in choices:
        assert choice.account_name.split("\\", 1)[0].casefold() == host.casefold()
        assert account_directory.eligible_selection(choice.account_name) == (choice.sid, choice.account_name)
    if choices:
        person = choices[0]
        assert person not in account_directory.search_people(person.account_name, {person.sid}, 5)[1]


def test_manual_new_employee_requires_an_enabled_windows_person(users, monkeypatch):
    _, save, accounts = users
    assert PERSON in accounts
    # A name and SID continue to resolve even after the Windows user is disabled.
    monkeypatch.setattr(account_directory, "eligible_selection", lambda _: None)
    assert save()[1]["status"] == "unknown_account"


def test_delegated_bom_edit_is_preserved_by_older_user_management(users, operations):  # noqa: F811
    send, save, _ = users
    assert save(edit_bom_drafts=True, release_boms=True)[0] == 200
    assert send("/users/access", OTHER)[1]["permissions"]["edit_bom_drafts"] is True
    old_permissions = dict(FLAGS, assign_part_types=True)
    del old_permissions["edit_bom_drafts"]
    del old_permissions["release_boms"]
    legacy_edit = {
        "expected_context": context(operations),
        "account_name": PERSON,
        "expected_sid": OTHER,
        "expected_revision": "1",
        "enabled": True,
        "permissions": old_permissions,
    }
    assert send("/users/save", body=legacy_edit, command_id=str(uuid4()))[0] == 200
    assert send("/users/access", OTHER)[1]["permissions"]["edit_bom_drafts"] is True
    assert send("/users/access", OTHER)[1]["permissions"]["release_boms"] is True
    assert save(expected=OTHER, revision="2", edit_bom_drafts=False, release_boms=False)[0] == 200
    assert send("/users/access", OTHER)[1]["permissions"]["release_boms"] is False
    assert send("/users/access", OTHER)[1]["permissions"]["edit_bom_drafts"] is False
