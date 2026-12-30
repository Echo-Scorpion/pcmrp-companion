"""The account diagnostics use only current service state. No provider exchange or real account."""

from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest
from pydantic import ValidationError

from book_builder.service import identity_readiness as ready
from book_builder.service.account_profile import ProfileChange, ProfileQuery
from book_builder.service.store import Forbidden
from pilot_tests.test_identity_service import configuration, issuer  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR

INSTANCE = uuid4()
CONTEXT = {"actor_sid": ADMIN.sid, "instance_id": str(INSTANCE)}


def setup(monkeypatch, config, *, company=None, role="Operator"):
    db = Mock()
    actor = SimpleNamespace(sid=ADMIN.sid, session_digest=None if company is None else "f" * 64)
    store = SimpleNamespace(database=SimpleNamespace(instance_id=INSTANCE), company_identity=config)
    profile = {"role": role}
    monkeypatch.setattr(
        ready,
        "current_policy",
        lambda _: {
            "mode": config.mode if config else "off",
            "binding": config.binding if config and config.mode != "off" else None,
        },
    )
    if company is not None:
        db.execute.return_value.fetchone.return_value = {"company": company}
    return db, store, actor, profile


def test_sign_in_is_read_only_and_does_not_change_legacy_profile_commands():
    body = ProfileQuery(expected_context=CONTEXT)
    assert body.model_dump(mode="json") == {"expected_context": CONTEXT}
    assert ProfileQuery(expected_context=CONTEXT, include_sign_in=True).include_sign_in
    with pytest.raises(ValidationError):
        ProfileQuery(expected_context=CONTEXT, include_sign_in=True, employee_sid=OPERATOR.sid)
    fields = dict(expected_context=CONTEXT, expected_revision="1", action="request_removal")
    assert "include_sign_in" not in ProfileChange(**fields).model_dump()
    with pytest.raises(ValidationError):
        ProfileChange(**fields, include_sign_in=True)


def test_no_enrollment_is_off_without_a_spurious_readiness_claim(monkeypatch):
    args = setup(monkeypatch, None, role="Administrator")
    assert ready.snapshot(*args).model_dump() == {"method": "windows", "mode": "off"}
    args[0].execute.assert_not_called()


@pytest.mark.parametrize("company,method", [(None, "windows"), (False, "employee"), (True, "company")])
def test_actual_authentication_and_own_company_link_are_independent(monkeypatch, issuer, company, method):  # noqa: F811
    config = configuration(INSTANCE, issuer)
    args = setup(monkeypatch, config, company=company)
    assert ready.snapshot(*args).model_dump() == {"method": method, "mode": "optional", "mapped": True}
    if company is not None:
        args[0].execute.return_value.fetchone.return_value = None
        with pytest.raises(Forbidden):
            ready.snapshot(*args)


def test_invalidated_or_incomplete_enrollment_never_looks_ready(monkeypatch, issuer):  # noqa: F811
    config = configuration(INSTANCE, issuer)
    db, store, actor, profile = setup(monkeypatch, config, role="Administrator")
    for candidate in (
        None,
        replace(config, binding="0" * 64),
        replace(config, keys={}),
        replace(config, provider=None),
        replace(config, instance_id=uuid4()),
    ):
        store.company_identity = candidate
        assert ready.snapshot(db, store, actor, profile) is None
    db.execute.assert_not_called()


def test_disabled_or_unmatched_accounts_are_counted_without_returning_identifiers(monkeypatch, issuer):  # noqa: F811
    config = configuration(INSTANCE, issuer, sids=(OPERATOR.sid,))
    args = setup(monkeypatch, config, role="Administrator")
    args[0].execute.return_value.fetchone.return_value = {"enabled": 3, "mapped": 0, "administrators": 0}
    data = ready.snapshot(*args).model_dump()
    assert data == {
        "method": "windows",
        "mode": "optional",
        "mapped": False,
        "readiness": {"enabled": 3, "mapped": 0, "unassigned": 3, "mapped_administrators": 0, "inactive": 1},
    }
    assert "sid" not in str(data) and "person-" not in str(data) and "https" not in str(data)
    args[0].execute.return_value.fetchone.return_value = None
    with pytest.raises(Forbidden):
        ready.snapshot(*args)
