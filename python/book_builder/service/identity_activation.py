"""Signed, one-way activation of an owner-approved company MFA rehearsal."""

from typing import Literal
from uuid import UUID

from pydantic import field_validator

from .api_contract import ContextChanged, Revision, ServiceContext, parse_body
from .identity_schema import current_policy, require_match
from .policy_values import Model
from .store import authorize


class MfaActivationCommand(Model):
    expected_context: ServiceContext
    expected_revision: Revision
    recovery_confirmed: Literal[True]

    @field_validator("recovery_confirmed", mode="before")
    @classmethod
    def explicit_confirmation(cls, value):
        if value is not True:
            raise ValueError("Confirm company sign-in and owner recovery")
        return value


class MfaActivationResult(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    revision: Revision
    status: Literal["required_mfa", "check_sign_ins", "sign_in_again", "changed_policy", "changed_command"]


ACTIVATION_ROUTE = ("/profile/require-mfa", "requireCompanyMfa", MfaActivationCommand, MfaActivationResult)


def activate_mfa(store, actor, context, request):
    command = parse_body(request.body, MfaActivationCommand)
    if command.expected_context != context:
        raise ContextChanged
    config = getattr(store, "company_identity", None)
    with store.transaction(write=True) as db:
        authorize(db, actor, write=True)
        store.state(db, lock=True)
        authorize(db, actor, write=True)
        policy = current_policy(db)
        require_match(policy, config, store.database.instance_id)
        status = "changed_policy"
        if config and config.recovery_binding:
            # Recovery is required for a new decision. A committed decision can be
            # read again even if the owner since moved their backup file.
            recovery = config.recovery_binding if config.recovery_current() else None
            status = db.execute(
                "SELECT companion_service.require_company_mfa(%s::bigint,%s,%s,%s,%s,%s,%s) AS status",
                (
                    int(command.expected_revision),
                    actor.sid,
                    actor.session_digest,
                    UUID(request.command_id),
                    actor.assertion_id,
                    config.binding,
                    recovery,
                ),
            ).fetchone()["status"]
            policy = current_policy(db)
            require_match(policy, config, store.database.instance_id)
            authorize(db, actor, write=True)
        result = MfaActivationResult(
            contract="companion-v1", context=context, revision=str(policy["revision"]), status=status
        )
    return (200 if status == "required_mfa" else 409), result.model_dump(mode="json")
