"""Signed, caller-bound profile reads and one-shot requests. Email never grants access."""

import re
from hashlib import sha256
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, Field, SecretStr, model_validator

from book_builder.bridge_assertions import MANAGED_SID_PREFIX

from . import account_profile_mail as mail
from .account_profile_personal import PersonalChange, PersonalView
from .account_profile_personal import read as personal_view
from .api_contract import ContextChanged, Revision, ServiceContext, parse_body
from .identity_activation import ACTIVATION_ROUTE, activate_mfa
from .identity_readiness import AccountSignIn, snapshot
from .policy_values import Model
from .store import authorize
from .users import PersonSid

Address = Annotated[str, Field(min_length=3, max_length=254), AfterValidator(mail.address)]


def _proof(value):
    if not re.fullmatch("[0-9a-f]{32}", value.get_secret_value()):
        raise ValueError("Invalid proof")
    return value


Proof = Annotated[SecretStr, Field(min_length=32, max_length=32), AfterValidator(_proof)]


class ProfileQuery(Model):
    expected_context: ServiceContext
    include_sign_in: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)
    include_personal: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)


class ProfileStatus(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    revision: Revision
    account_kind: Literal["windows", "managed"]
    contact: Address | None = Field(repr=False)
    pending_contact: Address | None = Field(repr=False)
    mail_ready: bool
    can_invite: bool
    can_remove: bool
    removal_reason: Literal["mail_unavailable", "last_admin", "verification_required"] | None
    sign_in: AccountSignIn | None = Field(default=None, exclude_if=lambda value: value is None)
    personal: PersonalView | None = Field(default=None, repr=False, exclude_if=lambda value: value is None)


class ProfileChange(Model):
    expected_context: ServiceContext
    expected_revision: Revision
    action: Literal["invite", "verify_contact", "request_removal", "confirm_contact", "confirm_removal", "set_personal"]
    personal: PersonalChange | None = Field(default=None, repr=False, exclude_if=lambda value: value is None)
    target_sid: PersonSid | None = None
    target_revision: Revision | None = None
    email: Address | None = Field(default=None, repr=False)
    challenge_id: UUID | None = None
    code: Proof | None = None
    previous_code: Proof | None = None
    confirmation: Literal["REMOVE"] | None = None

    @model_validator(mode="after")
    def action_fields(self):
        required = {
            "set_personal": {"personal"},
            "invite": {"target_sid", "target_revision", "email"},
            "verify_contact": set(),
            "request_removal": set(),
            "confirm_contact": {"challenge_id", "code"},
            "confirm_removal": {"challenge_id", "code", "confirmation"},
        }[self.action]
        optional = {"verify_contact": {"email"}, "confirm_contact": {"previous_code"}}.get(self.action, set())
        fields = self.model_fields_set - {"expected_context", "expected_revision", "action"}
        if not required <= fields <= required | optional or any(getattr(self, key) is None for key in fields):
            raise ValueError("Unexpected profile action fields")
        return self

    def fingerprint(self):
        # SecretStr intentionally redacts model_dump. Bind retries to the exact high-entropy proofs too.
        values = [self.model_dump_json(exclude={"code", "previous_code"})]
        values.extend(value.get_secret_value() for value in (self.code, self.previous_code) if value)
        return sha256("\n".join(values).encode()).digest()


class ProfileResult(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    status: Literal[
        "saved",
        "queued",
        "verified",
        "removed",
        "unavailable",
        "stale_profile",
        "protected_user",
        "invalid_proof",
        "already_verified",
        "try_later",
        "changed_command",
    ]
    challenge_id: UUID | None


PROFILE_ROUTES = (
    ("/profile/status", "getAccountProfile", ProfileQuery, ProfileStatus),
    ("/profile/change", "changeAccountProfile", ProfileChange, ProfileResult),
    ACTIVATION_ROUTE,
)


def execute_profile(store, actor, context, request):
    from . import account_profile_store as profiles

    if request.path == ACTIVATION_ROUTE[0]:
        return activate_mfa(store, actor, context, request)
    read = request.path == "/profile/status"
    command = parse_body(request.body, ProfileQuery if read else ProfileChange)
    if command.expected_context != context:
        raise ContextChanged
    outbox = mail.bound(store)
    envelope = {"contract": "companion-v1", "context": context}
    if read:
        with store.transaction() as connection:
            store.authorized_state(connection, actor)
            row = profiles.summary(connection, actor.sid)
            reason = profiles.blocked(row, outbox)
            response = ProfileStatus(
                **envelope,
                revision=str(row["revision"]),
                account_kind="managed" if actor.sid.startswith(MANAGED_SID_PREFIX) else "windows",
                contact=row["contact"],
                pending_contact=row["pending"],
                mail_ready=outbox is not None,
                can_invite=row["role"] == "Administrator" and outbox is not None,
                can_remove=reason is None,
                removal_reason=reason,
                sign_in=snapshot(connection, store, actor, row) if command.include_sign_in else None,
                personal=personal_view(connection, actor.sid) if command.include_personal else None,
            )
        return 200, response.model_dump(mode="json")
    with store.transaction(write=True) as connection:
        authorize(connection, actor, write=command.action == "invite")
        store.state(connection, lock=True)
        authorize(connection, actor, write=command.action == "invite")
        status, challenge = profiles.change(connection, actor, UUID(request.command_id), command, outbox)
    result = ProfileResult(**envelope, status=status, challenge_id=challenge)
    return (200 if status in {"queued", "verified", "removed", "saved"} else 409), result.model_dump(mode="json")
