"""No live directory, employee photos or mail. All inputs are invented."""

import base64
from hashlib import sha256
from uuid import uuid4

import pytest
from pydantic import ValidationError

from book_builder.service.account_profile import ProfileChange, ProfileQuery
from book_builder.service.api_contract import ServiceContext

CONTEXT = ServiceContext(instance_id=str(uuid4()), actor_sid="S-1-5-21-1-2-3-1234")
SAMPLE = base64.b64encode(bytes([2, 76, 191]) * (128 * 128)).decode("ascii")


def appearance(**fields):
    return {"display_name": "Opal Núñez", "picture_action": "keep", **fields}


def body(**fields):
    return {"expected_context": CONTEXT, "expected_revision": "1", "action": "set_personal", **fields}


def test_private_appearance_is_optional_isolated_and_omitted_from_old_requests():
    old = ProfileChange(**body(action="verify_contact"))
    assert "personal" not in old.model_dump()
    original = old.model_dump_json(exclude={"code", "previous_code", "personal"})
    assert old.fingerprint() == sha256(original.encode()).digest()
    assert "include_personal" not in ProfileQuery(expected_context=CONTEXT).model_dump()
    assert ProfileQuery(expected_context=CONTEXT, include_personal=True).include_personal
    command = ProfileChange(**body(personal=appearance(picture_action="replace", picture=SAMPLE)))
    assert "Opal" not in repr(command) and SAMPLE not in repr(command)
    assert command.personal.picture == SAMPLE
    assert ProfileChange(**body(personal=appearance(display_name=None, picture_action="remove")))
    assert command.fingerprint() != ProfileChange(**body(personal=appearance())).fingerprint()
    for extra in [
        {"target_sid": CONTEXT.actor_sid},
        {"target_revision": "1"},
        {"email": "person@example.invalid"},
        {"code": "a" * 32},
        {"confirmation": "REMOVE"},
        {"action": "verify_contact"},
    ]:
        with pytest.raises(ValidationError):
            ProfileChange(**body(personal=appearance(), **extra))


@pytest.mark.parametrize(
    "change",
    [
        {},
        {"display_name": "One"},
        appearance(picture_action="replace"),
        appearance(picture=SAMPLE),
        appearance(picture_action="remove", picture=None),
        appearance(picture_action="replace", picture="https://invalid.example/file.png"),
        appearance(picture_action="replace", picture=SAMPLE[:-4]),
        appearance(picture_action="replace", picture=SAMPLE + "AAAA"),
        appearance(picture_action="replace", picture="!" + SAMPLE[1:]),
        appearance(picture_action="change"),
        appearance(profile_id="another user"),
        *(appearance(display_name=value) for value in ("", "   ", "\nOpal", "Opal\u202e", "x" * 81, "\u200b")),
    ],
)
def test_rejects_unsafe_or_inconsistent_personal_fields(change):
    with pytest.raises(ValidationError):
        ProfileChange(**body(personal=change))
