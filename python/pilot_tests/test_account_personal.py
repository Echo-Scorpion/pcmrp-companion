"""Caller-only personal details through signed requests on a disposable enrollment."""

import base64
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.account_profile_schema import install_account_profile
from book_builder.service.api_contract import ContextChanged
from book_builder.service.database import EnrollmentMismatch
from book_builder.service.store import Forbidden
from pilot_tests.test_account_profile import code, profile, verify_initial  # noqa: F401
from pilot_tests.test_account_profile_appearance import SAMPLE, appearance
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, PERSON, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

SECOND = base64.b64encode(bytes([226, 54, 112]) * 128 * 128).decode("ascii")
SAVED = appearance(picture_action="replace", picture=SAMPLE)


def _personal(send, service, sid):
    return send("/profile/status", sid, body={"expected_context": context(service, sid=sid), "include_personal": True})[
        1
    ]["personal"]


def test_two_employees_keep_distinct_private_pictures_and_unchanged_accounts(profile, users, operations, policies):  # noqa: F811
    read, change, _ = profile
    send, save, _ = users
    operations.users.store.profile_outbox = None
    old = read()
    before = send("/users/list")[1]
    assert "personal" not in old
    expected = {"revision": "1", "display_name": None, "picture": None}
    assert _personal(send, operations, OTHER) == expected
    key = str(uuid4())
    sent = change("set_personal", revision="1", key=key, personal=SAVED)
    assert sent["status"] == "saved" and sent["challenge_id"] is None
    assert change("set_personal", revision="1", key=key, personal=SAVED) == sent
    assert change("set_personal", revision="1", key=key, personal=appearance())["status"] == "changed_command"
    assert change("verify_contact", key=key)["status"] == "changed_command"
    assert change("set_personal", revision="1", personal=appearance())["status"] == "stale_profile"
    assert _personal(send, operations, OPERATOR.sid) == expected
    assert read() == old
    other = appearance(display_name="María Rosa", picture_action="replace", picture=SECOND)
    assert change("set_personal", sid=OPERATOR.sid, revision="1", key=key, personal=other)["status"] == "saved"
    assert _personal(send, operations, OTHER) == {
        "revision": "2",
        "display_name": SAVED["display_name"],
        "picture": SAMPLE,
    }
    assert _personal(send, operations, OPERATOR.sid) == {
        "revision": "2",
        "display_name": "María Rosa",
        "picture": SECOND,
    }
    assert _personal(send, operations, ADMIN.sid) == expected
    with pytest.raises(ContextChanged):
        send(
            "/profile/status",
            OPERATOR.sid,
            body={"expected_context": context(operations, sid=OTHER), "include_personal": True},
        )
    with pytest.raises(Rejected):
        change("set_personal", revision="2", target_sid=OPERATOR.sid, personal=SAVED)
    assert before == send("/users/list")[1]
    records = policies[3].execute("SELECT * FROM companion_service.account_personal_events").fetchall()
    assert len(records) == 3 and not any(
        v in str(records) for v in [SAMPLE, SECOND, SAVED["display_name"], "María Rosa"]
    )
    assert save(PERSON, OTHER, "1", enabled=False)[0] == 200
    with pytest.raises(Forbidden):
        _personal(send, operations, OTHER)
    with pytest.raises(Forbidden):
        change("set_personal", revision="1", key=key, personal=SAVED)


def test_picture_recovery_and_private_retirement(profile, users, operations, policies):  # noqa: F811
    read, change, mail = profile
    send, _, _ = users
    assert change("set_personal", revision="1", personal=SAVED)["status"] == "saved"
    verify_initial(profile)
    initial = read()
    first = _personal(send, operations, OTHER)
    with pytest.raises(Rejected):
        change("set_personal", revision="2", personal=appearance(picture_action="replace", picture=SAMPLE[:-4]))
    assert _personal(send, operations, OTHER) == first
    assert change("set_personal", revision="2", personal=appearance(display_name="Opal"))["status"] == "saved"
    assert _personal(send, operations, OTHER) == {"revision": "3", "display_name": "Opal", "picture": SAMPLE}
    replacement = appearance(picture_action="replace", picture=SECOND)
    assert change("set_personal", revision="3", personal=replacement)["status"] == "saved"
    assert _personal(send, operations, OTHER)["picture"] == SECOND
    assert (
        change("set_personal", revision="4", personal=appearance(display_name=None, picture_action="remove"))["status"]
        == "saved"
    )
    assert _personal(send, operations, OTHER) == {"revision": "5", "display_name": None, "picture": None}
    assert read() == initial
    challenge = change("request_removal")["challenge_id"]
    assert change("set_personal", revision="5", personal=SAVED)["status"] == "saved"
    assert (
        change("confirm_removal", code=code(mail[-1]), confirmation="REMOVE", challenge_id=challenge)["status"]
        == "removed"
    )
    assert policies[3].execute(
        "SELECT count(*) FROM companion_service.account_personal WHERE sid=%s", (OTHER,)
    ).fetchone() == (0,)
    assert policies[3].execute(
        "SELECT count(*) FROM companion_service.account_personal_events WHERE actor_sid=%s", (OTHER,)
    ).fetchone() == (5,)


def test_private_picture_schema_checks_its_own_receipt(policies):  # noqa: F811
    db = policies[3]
    assert install_account_profile(db, "unused") is False
    db.execute("UPDATE companion_service.account_personal_schema SET digest=repeat('0',64)")
    with pytest.raises(EnrollmentMismatch):
        install_account_profile(db, "unused")
