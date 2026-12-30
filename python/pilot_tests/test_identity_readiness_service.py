"""Readiness across mock broker sessions and signed synthetic profile requests only."""

from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.api_contract import ContextChanged
from pilot_tests.test_employee_accounts import TEMP, session
from pilot_tests.test_identity_service import browser, issuer, managed  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import FLAGS, OTHER, PERSON, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def _status(flow, sid=ADMIN.sid, subject=None, **changes):
    body = {"expected_context": context(flow.service, sid=sid), "include_sign_in": True} | changes
    exchanges = flow.exchanges
    http, data = flow.send("/profile/status", subject or sid, body=body)
    assert http == 200 and flow.exchanges == exchanges
    status = data["sign_in"]
    for private in (
        "S-1-",
        "person-",
        "fixture-desktop",
        "issuer",
        "https",
        "Example workplace",
        "binding",
        "digest",
        "@",
    ):
        assert private not in str(status)
    return status


def test_signed_sign_in_read_is_self_only_closed_and_never_changes_default_profile(browser):  # noqa: F811
    legacy = {"expected_context": context(browser.service)}
    before = browser.send("/profile/status", body=legacy)
    assert before[0] == 200 and "sign_in" not in before[1]
    assert _status(browser) == {"method": "windows", "mode": "off"}
    assert browser.send("/profile/status", body=legacy) == before
    for change in (dict(subject_sid=OPERATOR.sid), dict(provider="https://example.invalid"), dict(include_counts=True)):
        with pytest.raises(Rejected):
            _status(browser, **change)
    with pytest.raises(ContextChanged):
        _status(browser, OPERATOR.sid, expected_context=legacy["expected_context"])
    with pytest.raises(Rejected):
        browser.send(
            "/profile/change",
            body=legacy | dict(expected_revision="1", action="request_removal", include_sign_in=True),
            command_id=str(uuid4()),
        )


def test_signed_profile_distinguishes_company_password_and_windows_without_admin_totals_for_a_manager(browser, users):  # noqa: F811
    _, save, _ = users
    assert save(manage_users=True)[0] == 200
    employee, password = managed(browser)
    browser.enroll(sids=(ADMIN.sid, OTHER, employee))
    assert _status(browser, employee, password) == {"method": "employee", "mode": "optional", "mapped": True}
    assert _status(browser, OPERATOR.sid) == {"method": "windows", "mode": "optional", "mapped": False}
    assert _status(browser, OTHER) == {"method": "windows", "mode": "optional", "mapped": True}
    browser.claims = {"sub": "person-3"}
    company = session(browser.complete())
    assert _status(browser, employee, company) == {"method": "company", "mode": "optional", "mapped": True}
    assert _status(browser)["readiness"] == dict(enabled=4, mapped=3, unassigned=1, mapped_administrators=1, inactive=0)
    assert save(PERSON, OTHER, "1", enabled=False)[0] == 200
    assert _status(browser)["readiness"] == dict(enabled=3, mapped=2, unassigned=1, mapped_administrators=1, inactive=1)
    assert browser.send("/auth/sign-out", company)[0] == 200
    with pytest.raises(Rejected, match="assertion_session"):
        _status(browser, employee, company)


def test_required_mfa_reports_unassigned_new_accounts_without_enabling_a_password_fallback(browser):  # noqa: F811
    browser.enroll("required_mfa")
    company = session(browser.complete())
    status = _status(browser, ADMIN.sid, company)
    assert status == dict(
        method="company",
        mode="required_mfa",
        mapped=True,
        readiness=dict(enabled=2, mapped=2, unassigned=0, mapped_administrators=1, inactive=0),
    )
    created = browser.send(
        "/users/create-managed",
        company,
        body=dict(
            expected_context=context(browser.service),
            username="synthetic",
            display_name="Synthetic",
            temporary_password=TEMP,
            permissions=FLAGS,
        ),
        command_id=str(uuid4()),
    )
    assert created[0] == 200
    assert _status(browser, ADMIN.sid, company)["readiness"] == dict(
        enabled=3, mapped=2, unassigned=1, mapped_administrators=1, inactive=0
    )
    with pytest.raises(Rejected, match="assertion_identity"):
        _status(browser, OPERATOR.sid)
    browser.claims = {"sub": "person-2"}
    operator = session(browser.complete())
    assert _status(browser, OPERATOR.sid, operator) == dict(method="company", mode="required_mfa", mapped=True)


def test_readiness_follows_current_role_not_the_original_administrator_role(browser):  # noqa: F811
    browser.enroll()
    assert "readiness" in _status(browser)
    browser.owner.execute(
        "UPDATE companion_service.principals SET role=CASE WHEN sid=%s THEN 'Administrator' ELSE 'Operator' END "
        "WHERE sid=ANY(%s::text[])",
        (OPERATOR.sid, [ADMIN.sid, OPERATOR.sid]),
    )
    assert "readiness" not in _status(browser)
    assert _status(browser, OPERATOR.sid)["readiness"]["mapped_administrators"] == 1
