"""Companion employee sign-in. Verifiers and sessions live in the private service database."""

import hashlib
import hmac
import secrets
import threading
from collections import deque
from time import monotonic
from typing import Annotated, Literal

from pydantic import Field, SecretStr, StringConstraints

from .api_contract import ServiceContext, parse_body
from .identity_schema import current_policy
from .policy_values import Model
from .store import authorize

Username = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$", min_length=1, max_length=64)]
DisplayName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]
Password = Annotated[SecretStr, Field(min_length=1, max_length=128)]
_DUMMY_SALT = secrets.token_bytes(16)


class SignIn(Model):
    username: Username
    password: Password


class Activate(Model):
    username: Username
    temporary_password: Password
    new_password: Password


class ChangePassword(Model):
    current_password: Password
    new_password: Password


class SignOut(Model):
    pass


class SignOutResponse(Model):
    contract: Literal["companion-v1"]
    status: Literal["signed_out"]


class SessionResponse(Model):
    contract: Literal["companion-v1"]
    status: Literal["signed_in", "password_change_required"]
    session_token: str | None
    context: ServiceContext | None


AUTH_ROUTES = (
    ("/auth/sign-in", "signInEmployee", SignIn, SessionResponse),
    ("/auth/activate", "activateEmployee", Activate, SessionResponse),
    ("/auth/change-password", "changeEmployeePassword", ChangePassword, SessionResponse),
    ("/auth/sign-out", "signOutEmployee", SignOut, SignOutResponse),
)


def verifier(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.get_secret_value().encode("utf-8"), salt, 600_000)


def suitable(password):
    return 15 <= len(password.get_secret_value()) <= 128


def error(status, code):
    return status, {"error": code}


def revoke(connection, sid):
    connection.execute("DELETE FROM companion_service.employee_sessions WHERE sid=%s", (sid,))
    connection.execute("DELETE FROM companion_service.company_sessions WHERE sid=%s", (sid,))


def _set_password(connection, sid, password, *, temporary):
    salt = secrets.token_bytes(16)
    connection.execute(
        "UPDATE companion_service.employee_credentials SET salt=%s,verifier=%s,failures=0,locked_until=NULL,"
        "temporary_until=CASE WHEN %s THEN clock_timestamp()+interval '24 hours' END WHERE sid=%s",
        (salt, verifier(password, salt), temporary, sid),
    )
    revoke(connection, sid)


def _issue(connection, sid):
    token = secrets.token_urlsafe(32)
    digest = hashlib.sha256(token.encode("ascii")).hexdigest()
    # A single employee's old sessions are bounded even if their workstation is reinstalled repeatedly.
    connection.execute(
        "DELETE FROM companion_service.employee_sessions WHERE sid=%s AND (expires_at<=clock_timestamp() OR digest IN ("
        "SELECT digest FROM companion_service.employee_sessions WHERE sid=%s ORDER BY expires_at DESC OFFSET 15))",
        (sid, sid),
    )
    connection.execute(
        "INSERT INTO companion_service.employee_sessions VALUES (%s,%s,clock_timestamp()+interval '30 days')",
        (digest, sid),
    )
    return token


class EmployeeAuth:
    def __init__(self, store):
        self.store = store
        self._lock = threading.Lock()
        self._attempts = deque()

    def reserve_attempt(self):
        # Bound CPU and database leases for anonymous input incl. invented usernames.
        with self._lock:
            now = monotonic()
            while self._attempts and self._attempts[0] < now - 60:
                self._attempts.popleft()
            if len(self._attempts) >= 60:
                return False
            self._attempts.append(now)
            return True

    def execute(self, actor, request):
        if request.path == "/auth/sign-out":
            parse_body(request.body, SignOut)
            with self.store.transaction(write=True) as connection:
                authorize(connection, actor)
                connection.execute(
                    "DELETE FROM companion_service.employee_sessions WHERE digest=%s AND sid=%s",
                    (actor.session_digest, actor.sid),
                )
                connection.execute(
                    "DELETE FROM companion_service.company_sessions WHERE digest=%s AND sid=%s",
                    (actor.session_digest, actor.sid),
                )
            return 200, {"contract": "companion-v1", "status": "signed_out"}
        activate = request.path == "/auth/activate"
        change = request.path == "/auth/change-password"
        model = Activate if activate else ChangePassword if change else SignIn
        command = parse_body(request.body, model)
        old = command.temporary_password if activate else command.current_password if change else command.password
        if (activate or change) and (not suitable(command.new_password) or command.new_password == old):
            return error(422, "password_policy")
        if not self.reserve_attempt():
            return error(429, "try_later")
        with self.store.transaction(write=True) as connection:
            self.store.state(connection)
            # Identity policy can change from Settings as well as during owner enrollment.
            # Password checks may run concurrently without locking unrelated shop work.
            connection.execute("SELECT pg_advisory_xact_lock_shared(177,635)")
            if current_policy(connection)["mode"] == "required_mfa":
                return error(403, "mfa_required")
            if change:
                authorize(connection, actor)
                if connection.execute(
                    "SELECT 1 FROM companion_service.company_sessions WHERE digest=%s", (actor.session_digest,)
                ).fetchone():
                    return error(403, "access_unavailable")
            by = "c.sid" if change else "c.username"
            value = actor.sid if change else command.username.lower()
            row = connection.execute(
                "SELECT c.*,c.locked_until>clock_timestamp() AS locked,"
                "c.temporary_until<=clock_timestamp() AS expired FROM companion_service.employee_credentials c "
                "WHERE " + by + "=%s FOR UPDATE OF c",
                (value,),
            ).fetchone()
            if not row:
                verifier(old, _DUMMY_SALT)
                return error(401, "credentials_unavailable")
            if row["locked"]:
                return error(401, "credentials_unavailable")
            matches = hmac.compare_digest(verifier(old, row["salt"]), row["verifier"])
            if not matches:
                connection.execute(
                    "UPDATE companion_service.employee_credentials SET "
                    "failures=CASE WHEN failures>=4 THEN 0 ELSE failures+1 END,"
                    "locked_until=CASE WHEN failures>=4 THEN clock_timestamp()+interval '5 minutes' END WHERE sid=%s",
                    (row["sid"],),
                )
                return error(401, "credentials_unavailable")
            if change:
                authorize(connection, actor)
            # Re-read enabled after taking the credential lock. Disable/reset can
            # complete while a sign-in waits for another attempt on this username.
            if not connection.execute(
                "SELECT enabled FROM companion_service.principals WHERE sid=%s", (row["sid"],)
            ).fetchone()["enabled"]:
                return error(403, "access_unavailable")
            if row["expired"] or activate and row["temporary_until"] is None:
                return error(401, "credentials_unavailable")
            if row["temporary_until"] is not None and not activate:
                return 200, SessionResponse(
                    contract="companion-v1", status="password_change_required", context=None, session_token=None
                ).model_dump(mode="json")
            if activate or change:
                _set_password(connection, row["sid"], command.new_password, temporary=False)
            elif row["failures"] or row["locked_until"]:
                connection.execute(
                    "UPDATE companion_service.employee_credentials SET failures=0,locked_until=NULL WHERE sid=%s",
                    (row["sid"],),
                )
            token = _issue(connection, row["sid"])
            context = ServiceContext(instance_id=str(self.store.database.instance_id), actor_sid=row["sid"])
            return 200, SessionResponse(
                contract="companion-v1", status="signed_in", session_token=token, context=context
            ).model_dump(mode="json")
