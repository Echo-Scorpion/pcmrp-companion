"""Named Windows employees, server-owned permissions and durable grant changes."""

from typing import Annotated, Literal
from uuid import UUID

from psycopg.types.json import Jsonb
from pydantic import AfterValidator, Field, StringConstraints, model_validator

from book_builder.bridge_assertions import MANAGED_SID_PREFIX

from . import account_directory, windows_accounts
from .api_contract import ContextChanged, Revision, ServiceContext, parse_body
from .company_catalog import CompanyCatalog, company_catalog
from .personal_language import PersonalLanguageSaved, SavePersonalLanguageBody, save_language
from .personal_menu import PersonalMenuSaved, PersonalSettings, SavePersonalMenuBody, personal_settings, save_menu
from .policy_values import Model
from .purchase_limits import PurchaseLimit, limit_from, save_access
from .store import Forbidden, ServiceStore, StoreConflict, authorize
from .systems import SystemAccess, employee_systems

Role = Literal["Administrator", "Operator"]
Permission = Literal[
    "assign_part_types",
    "manage_part_types",
    "manage_users",
    "submit_suggestions",
    "edit_bom_drafts",
    "release_boms",
    "purchasing",
    "prepare_purchases",
    "approve_purchases",
    "receive_purchases",
]
PURCHASE_PERMISSIONS = {"purchasing", "prepare_purchases", "approve_purchases", "receive_purchases"}
SaveStatus = Literal["applied", "stale_user", "unknown_account", "protected_user", "changed_command"]
AccountName = Annotated[str, Field(min_length=1, max_length=256)]


def _person(value):
    from book_builder.bridge_assertions import valid_sid

    if not valid_sid(value):
        raise ValueError("Expected a personal Windows identity")
    return value


PersonSid = Annotated[str, AfterValidator(_person)]


class UserPermissions(Model):
    assign_part_types: bool
    manage_part_types: bool
    manage_users: bool
    submit_suggestions: bool
    edit_bom_drafts: bool = False
    release_boms: bool = False
    purchasing: bool = True
    prepare_purchases: bool = True
    approve_purchases: bool = True
    receive_purchases: bool = True


class EmployeePermissionChanges(UserPermissions):
    # Older workstations omit this grant. Their edits must preserve its saved value.
    submit_suggestions: bool = False


class UsersQuery(Model):
    include_purchasing: bool = False


class ServiceAccessQuery(UsersQuery):
    include_systems: bool = False


class ListUsersQuery(UsersQuery):
    include_managed_details: bool = False


class AccountSearchQuery(Model):
    query: Annotated[str, StringConstraints(strip_whitespace=True, max_length=256)] = ""
    limit: Annotated[int, Field(ge=1, le=25)] = 12


class EmployeeAccountOption(Model):
    sid: PersonSid
    account_name: AccountName
    display_name: Annotated[str, Field(min_length=1, max_length=256)] | None


class AccountSearchResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    authority: Annotated[str, Field(min_length=1, max_length=256)]
    accounts: Annotated[tuple[EmployeeAccountOption, ...], Field(max_length=25)]
    has_more: bool


class UserAccessResponse(Model):
    company_catalog: CompanyCatalog | None = Field(default=None, exclude_if=lambda value: value is None)
    instruction_visibility: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    kanban_visibility: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    systems: SystemAccess | None = None
    personal_settings: PersonalSettings | None = None
    supports_purchase_limits: bool = True
    purchase_limit: PurchaseLimit | None = None
    contract: Literal["companion-v1"]
    context: ServiceContext
    role: Role
    permissions: UserPermissions
    supports_employee_accounts: bool = True
    supports_event_poll: bool = True


class ServiceUser(Model):
    removed: bool = Field(default=False, exclude_if=lambda value: not value)
    purchase_limit: PurchaseLimit | None = None
    sid: PersonSid
    account_name: AccountName
    role: Role
    enabled: bool
    permissions: UserPermissions
    revision: Revision
    account_kind: Literal["windows", "managed"] = "windows"
    display_name: str | None = None


class UsersListResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    users: tuple[ServiceUser, ...]


class SaveUserBody(Model):
    purchase_limit: PurchaseLimit | None = None
    expected_context: ServiceContext
    account_name: AccountName
    expected_sid: PersonSid | None
    expected_revision: Revision | None
    enabled: bool
    permissions: EmployeePermissionChanges
    selected_sid: PersonSid | None = None

    @model_validator(mode="after")
    def paired_identity(self):
        if (self.expected_sid is None) != (self.expected_revision is None):
            raise ValueError("Expected identity and revision must refer to the same employee")
        if self.selected_sid is not None and self.expected_sid is not None:
            raise ValueError("An account picker selection applies only to a new employee")
        if not windows_accounts.qualified_account(self.account_name) and self.account_name != self.expected_sid:
            raise ValueError("Enter the Windows account as server or domain followed by employee name")
        return self


class SaveUserResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    status: SaveStatus
    revision: Revision | None


USER_ROUTES = (
    ("/users/navigation", "savePersonalMenu", SavePersonalMenuBody, PersonalMenuSaved),
    ("/users/language", "savePersonalLanguage", SavePersonalLanguageBody, PersonalLanguageSaved),
    ("/users/access", "readServiceAccess", ServiceAccessQuery, UserAccessResponse),
    ("/users/list", "listServiceUsers", ListUsersQuery, UsersListResponse),
    ("/users/search-accounts", "searchServiceAccounts", AccountSearchQuery, AccountSearchResponse),
    ("/users/save", "saveServiceUser", SaveUserBody, SaveUserResponse),
)


def _permissions(row):
    if row.get("removed"):
        return UserPermissions(**dict.fromkeys(UserPermissions.model_fields, False))
    admin = row["role"] == "Administrator"
    return UserPermissions(**{name: admin or row[name] for name in UserPermissions.model_fields})


def current_permissions(connection, actor):
    """Read the same effective grants as Users for a principal in this transaction."""
    row = connection.execute("SELECT * FROM companion_service.principals WHERE sid=%s", (actor.sid,)).fetchone()
    if not row or not row["enabled"]:
        raise Forbidden("Current user lacks this permission")
    return _permissions(row)


def authorize_permission(connection, actor, permission: Permission):
    role = authorize(connection, actor)
    if role != "Administrator":
        row = connection.execute(
            "SELECT assign_part_types,manage_part_types,manage_users,submit_suggestions,edit_bom_drafts,release_boms, "
            "purchasing,prepare_purchases,approve_purchases,receive_purchases "
            "FROM companion_service.principals WHERE sid=%s",
            (actor.sid,),
        ).fetchone()
        if not row or not row[permission] or (permission in PURCHASE_PERMISSIONS and not row["purchasing"]):
            raise Forbidden("Current user lacks this permission")
    return role


def current_account_name(sid: str, *, allow_unavailable: bool):
    try:
        return windows_accounts.name_for_sid(sid)
    except StoreConflict:
        if not allow_unavailable:
            raise
        return None


def _resolve_selection(command):
    if command.expected_sid:
        # Resolve an enrolled person by the immutable identity, even if Windows
        # renamed the account or reassigned the old name to someone else.
        name = current_account_name(command.expected_sid, allow_unavailable=not command.enabled)
        if name:
            return command.expected_sid, name
        if not command.enabled:
            return None
        return windows_accounts.resolve_person(command.account_name)
    # New employees must be enabled Windows people, whether selected from
    # the directory or entered by name on an older workstation.
    return account_directory.eligible_selection(command.account_name)


class ServiceUsers:
    def __init__(self, database, *, source_instance):
        self.store = ServiceStore(database, source_instance=source_instance)

    def access(self, actor, *, include_systems=False):
        with self.store.transaction() as connection:
            _state, role = self.store.authorized_state(connection, actor)
            row = connection.execute("SELECT * FROM companion_service.principals WHERE sid=%s", (actor.sid,)).fetchone()
            result = {"role": role, "permissions": _permissions(row), "purchase_limit": limit_from(row)}
            result["personal_settings"] = personal_settings(connection, actor, include_locales=include_systems)
            if include_systems:
                access = employee_systems(connection, actor, role)
                result["systems"] = access
                result["company_catalog"] = company_catalog(connection)
                if "kanban" in access.enabled and "kanban" not in access.supervised:
                    from .kanban_access import card_visibility

                    result["kanban_visibility"] = card_visibility(connection, actor.sid)
                if "procedures" in access.enabled and role != "Administrator":
                    from .sop_access import visibility

                    result["instruction_visibility"] = visibility(
                        connection, actor.sid, "procedures" in access.supervised
                    )
            return result

    def search_accounts(self, actor, query):
        with self.store.transaction() as connection:
            self.store.state(connection)
            authorize_permission(connection, actor, "manage_users")
            existing = {row["sid"] for row in connection.execute("SELECT sid FROM companion_service.principals")}
        authority, matches = account_directory.search_people(query.query, existing, query.limit + 1)
        # Directory calls can block. Recheck both access and registry membership
        # after the lookup, before exposing any Windows account information.
        with self.store.transaction() as connection:
            authorize_permission(connection, actor, "manage_users")
            enrolled = {row["sid"] for row in connection.execute("SELECT sid FROM companion_service.principals")}
        available = [person for person in matches if person.sid not in enrolled]
        rows = tuple(EmployeeAccountOption(**vars(person)) for person in available[: query.limit])
        return authority, rows, len(available) > query.limit

    def list(self, actor):
        with self.store.transaction() as connection:
            self.store.state(connection)
            authorize_permission(connection, actor, "manage_users")
            rows = connection.execute(
                "SELECT p.*, c.display_name FROM companion_service.principals p LEFT JOIN "
                "companion_service.employee_credentials c ON c.sid=p.sid ORDER BY p.role,lower(p.account_name),p.sid"
            ).fetchall()
        users = []
        for row in rows:
            # A removed or unavailable person remains visible for offboarding.
            # Only this management list resolves labels; ordinary reads stay local.
            managed = row["sid"].startswith(MANAGED_SID_PREFIX)
            name = (
                row["account_name"]
                if managed or row.get("removed")
                else current_account_name(row["sid"], allow_unavailable=True) or row["account_name"]
            )
            users.append(
                ServiceUser(
                    sid=row["sid"],
                    removed=row.get("removed", False),
                    account_name=name or row["sid"],
                    account_kind="managed" if managed else "windows",
                    display_name=row["display_name"],
                    role=row["role"],
                    enabled=row["enabled"],
                    permissions=_permissions(row),
                    purchase_limit=limit_from(row),
                    revision=str(row["access_revision"]),
                )
            )
        with self.store.transaction() as connection:
            authorize_permission(connection, actor, "manage_users")
        return tuple(users)

    @staticmethod
    def _replay(connection, actor, command_id, request):
        row = connection.execute(
            "SELECT request,status,revision FROM companion_service.user_commands WHERE actor_sid=%s AND command_id=%s",
            (actor.sid, command_id),
        ).fetchone()
        if row:
            if row["request"] != request:
                return "changed_command", None
            return row["status"], row["revision"]
        return None

    def save(self, actor, command_id, command):
        request = command.model_dump(mode="json", exclude_unset=True)
        with self.store.transaction() as connection:
            self.store.state(connection)
            authorize_permission(connection, actor, "manage_users")
            retained = self._replay(connection, actor, command_id, request)
            if retained:
                return retained
            managed = command.expected_sid and command.expected_sid.startswith(MANAGED_SID_PREFIX)
            if managed:
                row = connection.execute(
                    "SELECT p.account_name FROM companion_service.principals p JOIN companion_service.employee_credentials c "
                    "ON c.sid=p.sid WHERE c.sid=%s",
                    (command.expected_sid,),
                ).fetchone()
                resolved = (command.expected_sid, row["account_name"]) if row else None
        # Resolve externally without keeping a database transaction open. Disabling
        # an enrolled SID must remain possible after its Windows account is removed.
        disabling = command.expected_sid is not None and not command.enabled
        if not managed:
            resolved = _resolve_selection(command)
        with self.store.transaction(write=True) as connection:
            self.store.state(connection, lock=True)
            authorize_permission(connection, actor, "manage_users")
            retained = self._replay(connection, actor, command_id, request)
            if retained:
                return retained
            sid = command.expected_sid or (resolved and resolved[0])
            row = connection.execute("SELECT * FROM companion_service.principals WHERE sid=%s", (sid,)).fetchone()
            revision = row["access_revision"] if row else None
            if row and (row["role"] == "Administrator" or sid == actor.sid or row.get("removed")):
                status = "protected_user"
            elif (str(revision) if row else None) != command.expected_revision:
                status = "stale_user"
            elif not resolved and not disabling:
                status = "unknown_account"
            elif (
                resolved
                and not managed
                and (
                    resolved[0].startswith(MANAGED_SID_PREFIX)
                    or command.expected_sid is None
                    and connection.execute(
                        "SELECT 1 FROM companion_service.employee_credentials WHERE username=%s",
                        (resolved[1].rsplit("\\", 1)[-1].lower(),),
                    ).fetchone()
                )
            ):
                status = "unknown_account"
            elif resolved and (
                (
                    command.selected_sid is not None
                    and (
                        command.selected_sid != resolved[0] or command.account_name.casefold() != resolved[1].casefold()
                    )
                )
                or resolved[0] != sid
                or (command.expected_sid and resolved[1].casefold() != command.account_name.casefold())
            ):
                status = "stale_user"
            elif (
                not resolved
                and row["account_name"]
                and row["account_name"].casefold() != command.account_name.casefold()
            ):
                status = "stale_user"
            else:
                name = resolved[1] if resolved else row["account_name"]
                values = (
                    name,
                    command.enabled,
                    command.permissions.assign_part_types,
                    command.permissions.manage_part_types,
                    command.permissions.manage_users,
                    request["permissions"].get("submit_suggestions"),
                    request["permissions"].get("edit_bom_drafts"),
                    request["permissions"].get("release_boms"),
                    request["permissions"].get("purchasing"),
                    request["permissions"].get("approve_purchases"),
                    request["permissions"].get("receive_purchases"),
                )
                revision = save_access(
                    connection,
                    (actor.sid, sid, revision, *values),
                    change="purchase_limit" in request,
                    limit=command.purchase_limit,
                    prepare=request["permissions"].get("prepare_purchases"),
                )
                status = "applied" if revision is not None else "stale_user"
            connection.execute(
                "INSERT INTO companion_service.user_commands (actor_sid,command_id,assertion_id,request,"
                "target_sid,status,revision) VALUES (%s,%s,%s,%s,%s,%s,%s)",
                (actor.sid, command_id, actor.assertion_id, Jsonb(request), sid, status, revision),
            )
        return status, revision

    def execute(self, actor, context, request):
        if request.path == "/users/language":
            return save_language(self.store, actor, context, request)
        if request.path == "/users/navigation":
            return save_menu(self.store, actor, context, request)
        envelope = {"contract": "companion-v1", "context": context}
        if request.path == "/users/search-accounts":
            authority, rows, more = self.search_accounts(actor, parse_body(request.body, AccountSearchQuery))
            result = AccountSearchResponse(**envelope, authority=authority, accounts=rows, has_more=more)
            return 200, result.model_dump(mode="json")
        if request.path == "/users/save":
            command = parse_body(request.body, SaveUserBody)
            if command.expected_context != context:
                raise ContextChanged
            status, revision = self.save(actor, UUID(request.command_id), command)
            response = SaveUserResponse(**envelope, status=status, revision=str(revision) if revision else None)
            return (200 if status == "applied" else 409), response.model_dump(mode="json")
        if request.path == "/users/list":
            query = parse_body(request.body, ListUsersQuery)
            response = UsersListResponse(**envelope, users=self.list(actor))
            excluded = {}
            if not query.include_managed_details:
                excluded.update({"display_name": True, "account_kind": True})
            if not query.include_purchasing:
                excluded["permissions"] = PURCHASE_PERMISSIONS
                excluded["purchase_limit"] = True
            return 200, response.model_dump(mode="json", exclude={"users": {"__all__": excluded}})
        query = parse_body(request.body, ServiceAccessQuery)
        response = UserAccessResponse(**envelope, **self.access(actor, include_systems=query.include_systems))
        omit = (
            {}
            if query.include_purchasing
            else {"permissions": PURCHASE_PERMISSIONS, "purchase_limit": True, "supports_purchase_limits": True}
        )
        if not query.include_systems:
            omit["systems"] = True
        if response.instruction_visibility is None:
            omit["instruction_visibility"] = True
        if response.kanban_visibility is None:
            omit["kanban_visibility"] = True
        if response.personal_settings is None:
            omit["personal_settings"] = True
        return 200, response.model_dump(mode="json", exclude=omit)
