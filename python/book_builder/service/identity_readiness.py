"""Read-only diagnostics for the signed-in employee. The provider is never contacted."""

from typing import Annotated, Literal

from pydantic import Field

from .api_contract import Revision
from .database import EnrollmentMismatch
from .identity_schema import current_policy, require_match
from .policy_values import Model
from .store import Forbidden

Count = Annotated[int, Field(ge=0)]


class SignInReadiness(Model):
    enabled: Count
    mapped: Count
    unassigned: Count
    mapped_administrators: Count
    inactive: Count


class MfaActivationReadiness(Model):
    revision: Revision
    tested: Count
    fresh: bool


class AccountSignIn(Model):
    method: Literal["windows", "employee", "company"]
    mode: Literal["off", "optional", "required_mfa"]
    mapped: bool | None = Field(default=None, exclude_if=lambda value: value is None)
    readiness: SignInReadiness | None = Field(default=None, exclude_if=lambda value: value is None)
    activation: MfaActivationReadiness | None = Field(default=None, exclude_if=lambda value: value is None)


def _method(db, actor):
    # A company session can be attached to either a Windows or a managed principal.
    # Its method cannot be inferred from the SID, contact email or mapping list.
    if actor.session_digest is None:
        return "windows"
    session = db.execute(
        "SELECT company FROM companion_service.live_sessions WHERE sid=%s AND digest=%s",
        (actor.sid, actor.session_digest),
    ).fetchone()
    if not session:
        raise Forbidden("Employee session expired")
    return "company" if session["company"] else "employee"


def _readiness(db, actor, linked):
    # Mirror the enabled-principal coverage in owner enrollment. Recheck the administrator
    # in this statement so a demotion cannot leave a separate totals query authorized.
    counts = db.execute(
        "SELECT count(*) AS enabled, count(*) FILTER (WHERE linked) AS mapped, "
        "count(*) FILTER (WHERE linked AND role='Administrator') AS administrators "
        "FROM (SELECT sid,role,sid=ANY(%s::text[]) AS linked "
        "FROM companion_service.principals WHERE enabled AND NOT removed) active "
        "HAVING bool_or(sid=%s AND role='Administrator')",
        (list(linked), actor.sid),
    ).fetchone()
    if not counts:
        raise Forbidden("Administrator access changed")
    return SignInReadiness(
        enabled=counts["enabled"],
        mapped=counts["mapped"],
        unassigned=counts["enabled"] - counts["mapped"],
        mapped_administrators=counts["administrators"],
        inactive=len(linked) - counts["mapped"],
    )


def _activation(db, actor, config, active):
    if active["mode"] != "optional" or not config.recovery_binding or not config.recovery_current():
        return None
    counts = db.execute(
        "SELECT r.tested, EXISTS (SELECT 1 FROM companion_service.fresh_mfa_administrators f "
        "WHERE f.revision=r.revision AND f.sid=%s AND f.digest=%s) AS fresh "
        "FROM companion_service.identity_mfa_readiness r WHERE r.revision=%s",
        (actor.sid, actor.session_digest, active["revision"]),
    ).fetchone()
    if not counts:
        return None
    return MfaActivationReadiness(revision=str(active["revision"]), tested=counts["tested"], fresh=counts["fresh"])


def snapshot(db, store, actor, profile):
    method = _method(db, actor)
    config = getattr(store, "company_identity", None)
    try:
        active = current_policy(db)
        require_match(active, config, store.database.instance_id)
    except EnrollmentMismatch:
        # Never present a changed or unavailable policy as disabled or ready.
        return None
    mode = active["mode"]
    if mode == "off":
        return AccountSignIn(method=method, mode=mode) if method != "company" else None
    if not config or not all(
        (
            config.provider,
            config.issuer,
            config.client_id,
            config.authorization_endpoint,
            config.token_endpoint,
            config.keys,
            config.bindings,
        )
    ):
        return None
    if mode == "required_mfa" and (method != "company" or not config.mfa_acr):
        return None
    linked = set(config.bindings.values())
    mapped = actor.sid in linked
    if method == "company" and not mapped:
        return None
    readiness = _readiness(db, actor, linked) if profile["role"] == "Administrator" else None
    return AccountSignIn(
        method=method,
        mode=mode,
        mapped=mapped,
        readiness=readiness,
        activation=_activation(db, actor, config, active) if readiness else None,
    )
