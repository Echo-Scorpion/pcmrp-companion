"""One-time native browser login. No database lease is held during the TLS exchange."""

import hmac
import secrets
from base64 import urlsafe_b64encode
from hashlib import sha256
from threading import BoundedSemaphore

from . import identity_provider as provider
from .api_contract import ServiceContext
from .employee_auth import SessionResponse, error
from .identity_auth import CompanySignInPolicy, CompanySignInStarted
from .identity_schema import current_policy, require_match

MAX_FLOWS = 128
_EXCHANGES = BoundedSemaphore(4)


def _digest(value):
    return sha256(value.encode("ascii")).digest()


def _policy(store, db, config, *, write=False):
    store.state(db, lock=write)
    active = current_policy(db)
    require_match(active, config, store.database.instance_id)
    return active


def policy(store, config):
    with store.transaction() as db:
        active = _policy(store, db, config)
    return 200, CompanySignInPolicy(
        contract="companion-v1", mode=active["mode"], provider=config.provider if config else None
    ).model_dump(mode="json")


def start(store, config, command):
    state, nonce = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    with store.transaction(write=True) as db:
        active = _policy(store, db, config, write=True)
        db.execute("DELETE FROM companion_service.identity_flows WHERE expires_at<=clock_timestamp()")
        if (
            db.execute("SELECT count(*) AS pending FROM companion_service.identity_flows").fetchone()["pending"]
            >= MAX_FLOWS
        ):
            return error(429, "try_later")
        db.execute(
            "INSERT INTO companion_service.identity_flows "
            "(state_digest,nonce_digest,code_challenge,redirect_port,revision) VALUES (%s,%s,%s,%s,%s)",
            (_digest(state), _digest(nonce), command.code_challenge, command.redirect_port, active["revision"]),
        )
    return 200, CompanySignInStarted(
        contract="companion-v1",
        state=state,
        expires_in=180,
        authorization_url=provider.authorize_url(config, command.redirect_port, command.code_challenge, state, nonce),
    ).model_dump(mode="json")


def _consume(store, config, state, verifier):
    # Burn the browser transaction even on failed proof, user cancellation at
    # the token endpoint, or a lost reply. An ambiguous exchange needs a new login.
    with store.transaction(write=True) as db:
        active = _policy(store, db, config, write=True)
        flow = db.execute(
            "DELETE FROM companion_service.identity_flows WHERE state_digest=%s "
            "RETURNING *,expires_at>clock_timestamp() AS live",
            (_digest(state),),
        ).fetchone()
    challenge = urlsafe_b64encode(_digest(verifier)).rstrip(b"=").decode("ascii")
    if (
        flow
        and flow["live"]
        and flow["revision"] == active["revision"]
        and hmac.compare_digest(flow["code_challenge"], challenge)
    ):
        return flow
    return None


def _issue(store, config, flow, identity):
    token = secrets.token_urlsafe(32)
    with store.transaction(write=True) as db:
        active = _policy(store, db, config, write=True)
        if active["revision"] != flow["revision"] or (
            (active["mode"] == "required_mfa" or config.requires_company_factor)
            and (not identity.mfa or identity.authenticated_at is None)
        ):
            return error(403, "access_unavailable")
        principal = db.execute(
            "SELECT access_revision FROM companion_service.principals WHERE sid=%s AND enabled "
            "AND clock_timestamp()<%s AND clock_timestamp()<%s",
            (identity.sid, flow["expires_at"], identity.expires),
        ).fetchone()
        if not principal:
            return error(403, "access_unavailable")
        db.execute(
            "DELETE FROM companion_service.company_sessions WHERE sid=%s AND (expires_at<=clock_timestamp() OR "
            "digest IN (SELECT digest FROM companion_service.company_sessions WHERE sid=%s "
            "ORDER BY expires_at DESC,digest OFFSET 15))",
            (identity.sid, identity.sid),
        )
        db.execute(
            "INSERT INTO companion_service.company_sessions "
            "(digest,sid,revision,access_revision,mfa,expires_at,authenticated_at) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s)",
            (
                _digest(token).hex(),
                identity.sid,
                active["revision"],
                principal["access_revision"],
                identity.mfa,
                identity.expires,
                identity.authenticated_at,
            ),
        )
    return 200, SessionResponse(
        contract="companion-v1",
        status="signed_in",
        session_token=token,
        context=ServiceContext(instance_id=str(store.database.instance_id), actor_sid=identity.sid),
    ).model_dump(mode="json")


def finish(store, config, command):
    verifier = command.code_verifier.get_secret_value()
    flow = _consume(store, config, command.state, verifier)
    if not flow:
        return error(401, "credentials_unavailable")
    if not _EXCHANGES.acquire(blocking=False):
        return error(429, "try_later")
    try:
        token = provider.redeem(config, flow["redirect_port"], command.code.get_secret_value(), verifier)
        identity = provider.verify(config, token, flow["nonce_digest"], int(flow["started_at"].timestamp()))
    except provider.MissingMfa:
        return error(403, "mfa_required")
    except provider.InvalidIdentity:
        return error(401, "credentials_unavailable")
    except provider.ProviderUnavailable:
        return error(503, "identity_unavailable")
    finally:
        _EXCHANGES.release()
    return _issue(store, config, flow, identity)
