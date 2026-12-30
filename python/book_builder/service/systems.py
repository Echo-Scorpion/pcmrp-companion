"""Company systems are opt-in. Always check access inside the operation's transaction."""

from typing import Annotated, Literal, get_args
from uuid import UUID

from pydantic import AfterValidator, Field, model_validator

from book_builder.bridge_assertions import valid_sid

from .api_contract import ContextChanged, Cursor, Revision, ServiceContext, parse_body
from .policy_values import Model
from .store import Forbidden, authorize

SystemId = Literal[
    "sales",
    "dispatch",
    "picking",
    "lead-times",
    "planning",
    "documents",
    "forms",
    "kanban",
    "procedures",
    "skills",
    "agent-api",
]


def _employee(value):
    if not valid_sid(value):
        raise ValueError("Expected an employee identity")
    return value


Roster = Annotated[tuple[Annotated[str, AfterValidator(_employee)], ...], Field(max_length=1000)]


class SystemRule(Model):
    system: SystemId
    mode: Literal["off", "pilot", "everyone"]
    members: Roster
    supervisors: Roster

    @model_validator(mode="after")
    def valid_scope(self):
        if any(len(set(group)) != len(group) for group in (self.members, self.supervisors)):
            raise ValueError("Select each person only once")
        if self.mode != "pilot" and self.members:
            raise ValueError("A named group applies only to a pilot")
        if self.mode == "off" and self.supervisors:
            raise ValueError("Disable supervisor access with the system")
        if self.mode == "pilot" and (not self.members or not set(self.supervisors) <= set(self.members)):
            raise ValueError("Select pilot employees including all supervisors")
        if self.mode == "everyone" and self.system == "agent-api":
            raise ValueError("Select named employees for connected tools")
        return self


class SystemChange(SystemRule):
    expected_context: ServiceContext
    expected_revision: Cursor


class SystemsQuery(Model):
    pass


class SystemSetting(SystemRule):
    revision: Revision
    changed_at: str
    changed_by: str


class SystemAccess(Model):
    revision: Cursor
    enabled: tuple[SystemId, ...]
    supervised: tuple[SystemId, ...]


class SystemsResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    revision: Cursor
    settings: tuple[SystemSetting, ...]


class SystemReceipt(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    revision: Revision


SYSTEM_ROUTES = (
    ("/users/systems", "listCompanySystems", SystemsQuery, SystemsResponse),
    ("/users/configure-systems", "configureCompanySystem", SystemChange, SystemReceipt),
)


def _latest(connection):
    return connection.execute(
        "SELECT DISTINCT ON (system_id) system_id,revision,mode,members,supervisors,actor_sid,changed_at "
        "FROM companion_service.system_changes ORDER BY system_id,revision DESC"
    ).fetchall()


def _allowed(row, sid, role, *, supervise=False):
    if not row or row["mode"] == "off":
        return False
    admin = role == "Administrator"
    if row["system_id"] == "agent-api" and sid not in row["members"]:
        return False
    if supervise:
        return admin or sid in row["supervisors"]
    return admin or row["mode"] == "everyone" or sid in row["members"]


def require_system(connection, actor, system: SystemId, *, supervise=False):
    """Guard reads after source validation and writes after locking the service state."""
    role = authorize(connection, actor)
    row = connection.execute(
        "SELECT system_id,mode,members,supervisors FROM companion_service.system_changes "
        "WHERE system_id=%s ORDER BY revision DESC LIMIT 1",
        (system,),
    ).fetchone()
    if system not in get_args(SystemId) or not _allowed(row, actor.sid, role, supervise=supervise):
        raise Forbidden("System is unavailable for this employee")
    return role


def _revision(rows):
    return str(max((row["revision"] for row in rows), default=0))


def employee_systems(connection, actor, role):
    rows = _latest(connection)
    visible = [row for row in rows if row["system_id"] in get_args(SystemId) and _allowed(row, actor.sid, role)]
    return SystemAccess(
        revision=_revision(rows),
        enabled=tuple(row["system_id"] for row in visible),
        supervised=tuple(row["system_id"] for row in visible if _allowed(row, actor.sid, role, supervise=True)),
    )


def _listing(connection, context):
    rows = _latest(connection)
    return SystemsResponse(
        contract="companion-v1",
        context=context,
        revision=_revision(rows),
        settings=tuple(
            SystemSetting(
                system=row["system_id"],
                mode=row["mode"],
                members=tuple(row["members"]),
                supervisors=tuple(row["supervisors"]),
                revision=str(row["revision"]),
                changed_by=row["actor_sid"],
                changed_at=row["changed_at"].isoformat(),
            )
            for row in rows
        ),
    )


def record_rule(connection, actor_sid, command_id, expected_revision, change: SystemRule):
    """Append an authorized rule under the service lock, including a reviewed pilot enrollment."""
    previous = connection.execute(
        "SELECT * FROM companion_service.system_changes WHERE actor_sid=%s AND command_id=%s",
        (actor_sid, command_id),
    ).fetchone()
    revision = int(expected_revision) + 1
    members, supervisors = sorted(change.members), sorted(change.supervisors)
    if previous:
        if (
            previous["revision"] != revision
            or previous["system_id"] != change.system
            or previous["mode"] != change.mode
            or previous["members"] != members
            or previous["supervisors"] != supervisors
        ):
            return None, "changed_command"
        return revision, None
    current = connection.execute(
        "SELECT COALESCE(max(revision),0) AS latest FROM companion_service.system_changes"
    ).fetchone()["latest"]
    if revision != current + 1:
        return None, "stale_systems"
    selected = set(members + supervisors)
    if selected:
        active = connection.execute(
            "SELECT sid FROM companion_service.principals WHERE enabled AND sid=ANY(%s::text[])",
            (list(selected),),
        ).fetchall()
        if selected != {row["sid"] for row in active}:
            return None, "stale_systems"
    connection.execute(
        "INSERT INTO companion_service.system_changes "
        "(revision,system_id,mode,members,supervisors,actor_sid,command_id) VALUES (%s,%s,%s,%s,%s,%s,%s)",
        (revision, change.system, change.mode, members, supervisors, actor_sid, command_id),
    )
    return revision, None


def execute_systems(store, actor, context, request):
    if request.path == "/users/systems":
        parse_body(request.body, SystemsQuery)
        with store.transaction() as connection:
            store.state(connection)
            authorize(connection, actor, write=True)
            return 200, _listing(connection, context).model_dump(mode="json")
    change = parse_body(request.body, SystemChange)
    if change.expected_context != context:
        raise ContextChanged
    with store.transaction(write=True) as connection:
        store.state(connection, lock=True)
        authorize(connection, actor, write=True)
        revision, reason = record_rule(
            connection, actor.sid, UUID(request.command_id), change.expected_revision, change
        )
    if reason:
        return 409, {"error": reason}
    return 200, SystemReceipt(contract="companion-v1", context=context, revision=str(revision)).model_dump(mode="json")
