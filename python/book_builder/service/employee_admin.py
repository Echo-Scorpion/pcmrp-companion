"""Transactional manager commands for Companion employees."""

import hmac
import secrets
from typing import Literal
from uuid import UUID

from psycopg.types.json import Jsonb

from book_builder.bridge_assertions import MANAGED_SID_PREFIX

from .api_contract import ContextChanged, Revision, ServiceContext, parse_body
from .employee_auth import DisplayName, Password, Username, _set_password, error, suitable, verifier
from .policy_values import Model
from .purchase_limits import PurchaseLimit, save_access
from .users import PURCHASE_PERMISSIONS, PersonSid, UserPermissions, authorize_permission, current_account_name


class CreateManagedEmployee(Model):
    purchase_limit: PurchaseLimit | None = None
    expected_context: ServiceContext
    username: Username
    display_name: DisplayName
    temporary_password: Password
    permissions: UserPermissions


class ResetEmployeePassword(Model):
    expected_context: ServiceContext
    expected_sid: PersonSid
    expected_revision: Revision
    temporary_password: Password


class EmployeeCommandResult(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    status: Literal["applied", "duplicate_username", "stale_user", "protected_user", "changed_command"]
    revision: Revision | None
    sid: PersonSid | None


ADMIN_ROUTES = (
    ("/users/create-managed", "createManagedEmployee", CreateManagedEmployee, EmployeeCommandResult),
    ("/users/reset-password", "resetEmployeePassword", ResetEmployeePassword, EmployeeCommandResult),
)


def _save_access(connection, manager, sid, revision, name, enabled, permissions, limit=None):
    return save_access(
        connection,
        (
            manager,
            sid,
            revision,
            name,
            enabled,
            permissions["assign_part_types"],
            permissions["manage_part_types"],
            permissions["manage_users"],
            permissions["submit_suggestions"],
            permissions["edit_bom_drafts"],
            permissions["release_boms"],
            permissions["purchasing"],
            permissions["approve_purchases"],
            permissions["receive_purchases"],
        ),
        change=limit is not None,
        limit=limit,
        prepare=permissions["prepare_purchases"],
    )


def username_exists(connection, username):
    return bool(
        connection.execute(
            "SELECT 1 FROM companion_service.employee_credentials WHERE username=%s UNION ALL "
            "SELECT 1 FROM companion_service.principals WHERE lower(split_part(account_name,chr(92),2))=%s",
            (username.lower(), username.lower()),
        ).fetchone()
    )


def _create(connection, manager_sid, command, salt, digest, *, temporary=True):
    username = command.username.lower()
    if username_exists(connection, username):
        return "duplicate_username", None, None
    rid = connection.execute("SELECT nextval('companion_service.employee_id') AS rid").fetchone()["rid"]
    sid = MANAGED_SID_PREFIX + str(rid)
    revision = _save_access(
        connection,
        manager_sid,
        sid,
        None,
        "Companion\\" + username,
        True,
        command.permissions.model_dump(),
        command.purchase_limit,
    )
    if revision is None:
        return "stale_user", None, None
    connection.execute(
        "INSERT INTO companion_service.employee_credentials(sid,username,display_name,salt,verifier,temporary_until) "
        "VALUES (%s,%s,%s,%s,%s,CASE WHEN %s THEN clock_timestamp()+interval '24 hours' END)",
        (sid, username, command.display_name, salt, digest, temporary),
    )
    return "applied", sid, revision


def _reset(connection, actor, command):
    sid = command.expected_sid
    if not sid.startswith(MANAGED_SID_PREFIX) or sid == actor.sid:
        return "protected_user", None, None
    row = connection.execute(
        "SELECT p.* FROM companion_service.principals p JOIN companion_service.employee_credentials c ON c.sid=p.sid "
        "WHERE p.sid=%s FOR UPDATE OF c",
        (sid,),
    ).fetchone()
    if not row or str(row["access_revision"]) != command.expected_revision:
        return "stale_user", None, None
    if row["role"] == "Administrator":
        return "protected_user", None, None
    revision = _save_access(
        connection, actor.sid, sid, row["access_revision"], row["account_name"], row["enabled"], row
    )
    if revision is None:
        return "stale_user", None, None
    _set_password(connection, sid, command.temporary_password, temporary=True)
    return "applied", sid, revision


def create_confirmed(connection, manager_sid, grant, password):
    salt = secrets.token_bytes(16)
    return _create(connection, manager_sid, grant, salt, verifier(password, salt), temporary=False)


def reserved_username(store, actor, username):
    # The original administrator can predate the account_name column. Resolve
    # these few SIDs outside the write transaction, just like the Windows picker.
    with store.transaction() as connection:
        authorize_permission(connection, actor, "manage_users")
        unnamed = connection.execute(
            "SELECT sid FROM companion_service.principals WHERE account_name IS NULL"
        ).fetchall()
    names = (current_account_name(row["sid"], allow_unavailable=True) for row in unnamed)
    return any(name and name.rsplit("\\", 1)[-1].lower() == username.lower() for name in names)


def execute_admin(store, actor, context, request):
    create = request.path == "/users/create-managed"
    command = parse_body(request.body, CreateManagedEmployee if create else ResetEmployeePassword)
    if command.expected_context != context:
        raise ContextChanged
    command_id = UUID(request.command_id)
    reserved_name = reserved_username(store, actor, command.username) if create else False
    # An old client must be able to replay its original account-creation receipt after the upgrade.
    exclusions = {"temporary_password": True}
    if create:
        exclusions["permissions"] = PURCHASE_PERMISSIONS - command.permissions.model_fields_set
        if command.purchase_limit is None:
            exclusions["purchase_limit"] = True
    details = {"operation": request.path, **command.model_dump(mode="json", exclude=exclusions)}
    with store.transaction(write=True) as connection:
        authorize_permission(connection, actor, "manage_users")
        if not suitable(command.temporary_password):
            return error(422, "password_policy")
        store.state(connection, lock=True)
        authorize_permission(connection, actor, "manage_users")
        previous = connection.execute(
            "SELECT * FROM companion_service.employee_commands WHERE actor_sid=%s AND command_id=%s",
            (actor.sid, command_id),
        ).fetchone()
        if previous:
            same = previous["details"] == details and hmac.compare_digest(
                verifier(command.temporary_password, previous["salt"]), previous["verifier"]
            )
            status, sid, revision = (
                (previous["status"], previous["sid"], previous["revision"]) if same else ("changed_command", None, None)
            )
        else:
            # Store independent salted evidence of the idempotency payload; never store the password.
            salt = secrets.token_bytes(16)
            digest = verifier(command.temporary_password, salt)
            if reserved_name:
                status, sid, revision = "duplicate_username", None, None
            elif create:
                credential_salt = secrets.token_bytes(16)
                status, sid, revision = _create(
                    connection,
                    actor.sid,
                    command,
                    credential_salt,
                    verifier(command.temporary_password, credential_salt),
                )
            else:
                status, sid, revision = _reset(connection, actor, command)
            connection.execute(
                "INSERT INTO companion_service.employee_commands(actor_sid,command_id,assertion_id,details,salt,"
                "verifier,status,sid,revision) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                (actor.sid, command_id, actor.assertion_id, Jsonb(details), salt, digest, status, sid, revision),
            )
    result = EmployeeCommandResult(
        contract="companion-v1",
        context=context,
        status=status,
        sid=sid,
        revision=str(revision) if revision is not None else None,
    )
    return (200 if status == "applied" else 409), result.model_dump(mode="json")
