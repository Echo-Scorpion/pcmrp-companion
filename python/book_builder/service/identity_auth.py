"""Closed, signed native-only bootstrap routes for the enrolled OpenID provider."""

import re
from typing import Annotated, Literal

from pydantic import AfterValidator, ConfigDict, Field, SecretStr

from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT

from .api_contract import parse_body
from .employee_auth import SessionResponse, error
from .policy_values import Model
from .store import Forbidden

Token = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{43}$", min_length=43, max_length=43)]


def _code(value):
    if not re.fullmatch(r"[\x21-\x7e]{1,4096}", value.get_secret_value()):
        raise ValueError("Invalid authorization response")
    return value


def _verifier(value):
    if not re.fullmatch("[A-Za-z0-9_-]{43}", value.get_secret_value()):
        raise ValueError("Invalid authorization proof")
    return value


class CompanyPolicyQuery(Model):
    pass


class CompanySignInPolicy(Model):
    contract: Literal["companion-v1"]
    mode: Literal["off", "optional", "required_mfa"]
    provider: str | None


class CompanySignInStart(Model):
    redirect_port: Annotated[int, Field(ge=1024, le=65535)]
    code_challenge: Token


class CompanySignInStarted(Model):
    contract: Literal["companion-v1"]
    authorization_url: str = Field(repr=False)
    state: Token = Field(repr=False)
    expires_in: Literal[180]


class CompanySignInFinish(Model):
    model_config = ConfigDict(hide_input_in_errors=True)
    state: Token = Field(repr=False)
    code: Annotated[SecretStr, Field(min_length=1, max_length=4096), AfterValidator(_code)]
    code_verifier: Annotated[SecretStr, Field(min_length=43, max_length=43), AfterValidator(_verifier)]


IDENTITY_ROUTES = (
    ("/auth/company-policy", "getCompanySignInPolicy", CompanyPolicyQuery, CompanySignInPolicy),
    ("/auth/company-start", "startCompanySignIn", CompanySignInStart, CompanySignInStarted),
    ("/auth/company-finish", "finishCompanySignIn", CompanySignInFinish, SessionResponse),
)
_INPUTS = {path: model for path, _, model, _ in IDENTITY_ROUTES}


def bind_identity(operations, config):
    from .identity_schema import current_policy, require_match

    store = operations.users.store
    with store.transaction() as db:
        store.state(db)
        require_match(current_policy(db), config, store.database.instance_id)
    store.company_identity = config
    operations.admission.company_identity = config


def execute_identity(store, actor, request):
    from .identity_sign_in import finish, policy, start

    if actor.sid != BOOTSTRAP_SUBJECT or actor.session_digest is not None or request.path not in _INPUTS:
        raise Forbidden("Company authentication requires a fresh bootstrap assertion")
    command = parse_body(request.body, _INPUTS[request.path])
    config = getattr(store, "company_identity", None)
    if isinstance(command, CompanyPolicyQuery):
        return policy(store, config)
    if not config or config.mode == "off":
        return error(503, "identity_unavailable")
    if isinstance(command, CompanySignInStart):
        return start(store, config, command)
    return finish(store, config, command)
