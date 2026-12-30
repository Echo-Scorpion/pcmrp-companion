"""Signed administrator activation against an isolated, explicitly staged enrollment."""

from uuid import uuid4

import psycopg
import pytest

from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT, Rejected
from book_builder.service import identity_config, identity_schema
from book_builder.service.admission import CONTRACT, ServiceRequest
from book_builder.service.api_contract import ContextChanged
from book_builder.service.database import EnrollmentMismatch
from book_builder.service.identity_auth import bind_identity
from book_builder.service.store import Forbidden
from pilot_tests.test_employee_accounts import session
from pilot_tests.test_identity_readiness_service import _status
from pilot_tests.test_identity_service import DENIED, NEEDS_MFA, POLICY, browser, issuer, managed  # noqa: F401
from pilot_tests.test_identity_staging import prepare
from pilot_tests.test_inventory_admission import admitted, sign, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

PATH = "/profile/require-mfa"


def stage(flow, folder, sids=(ADMIN.sid, OPERATOR.sid)):
    before = flow.enroll(sids=sids)
    recovery, _ = prepare(folder, flow.instance, flow.issuer, sids)
    config = identity_config.read_identity(folder, flow.instance)
    assert config.recovery_binding == before.binding and config.recovery_current()
    with flow.owner.transaction():
        assert identity_schema.approve_identity(flow.owner, config, flow.instance)
    bind_identity(flow.service, config)
    return config, recovery


def activate(flow, subject, revision, key=None, sid=ADMIN.sid, **changes):
    body = {
        "expected_context": context(flow.service, sid=sid),
        "expected_revision": revision,
        "recovery_confirmed": True,
    } | changes
    return flow.send(PATH, subject, command_id=key or str(uuid4()), body=body)


def login(flow, person=1):
    flow.claims = {"sub": f"person-{person}"}
    return session(flow.complete())


def test_request_is_closed_to_unstaged_administrators_and_cannot_change_provider_or_mode(browser, tmp_path, users):  # noqa:F811
    assert "activation" not in _status(browser)
    config = browser.enroll()
    assert "activation" not in _status(browser)
    admin = login(browser)
    revision = str(identity_schema.current_policy(browser.owner)["revision"])
    assert activate(browser, admin, revision)[1]["status"] == "changed_policy"
    for change in (
        {"mode": "off"},
        {"subject_sid": ADMIN.sid},
        {"recovery_confirmed": False},
        {"recovery_confirmed": 1},
        {"binding": config.binding},
        {"expected_revision": "0"},
    ):
        with pytest.raises(Rejected):
            activate(browser, admin, revision, **change)
    with pytest.raises(ContextChanged):
        activate(browser, admin, revision, sid=OPERATOR.sid)
    assert users[1](manage_users=True)[0] == 200
    stage(browser, tmp_path, (ADMIN.sid, OPERATOR.sid, OTHER))
    delegated = login(browser, 3)
    assert "activation" not in _status(browser, OTHER, delegated)
    with pytest.raises(Forbidden):
        activate(browser, delegated, revision, sid=OTHER)
    assert identity_schema.current_policy(browser.owner)["mode"] == "optional"


def test_only_owner_can_prepare_and_only_from_the_previous_matching_optional_policy(browser, tmp_path):  # noqa:F811
    recovery, _ = prepare(tmp_path, browser.instance, browser.issuer, (ADMIN.sid, OPERATOR.sid))
    config = identity_config.read_identity(tmp_path, browser.instance)
    with pytest.raises(EnrollmentMismatch):
        identity_schema.approve_identity(browser.owner, config, browser.instance)
    browser.enroll()
    recovery.unlink()
    with pytest.raises(EnrollmentMismatch):
        identity_schema.approve_identity(browser.owner, config, browser.instance)
    for table in ("identity_mfa_stages", "identity_mfa_checks", "identity_mfa_activations"):
        with (
            browser.service.users.store.transaction(write=True) as db,
            pytest.raises(psycopg.errors.InsufficientPrivilege),
        ):
            db.execute("DELETE FROM companion_service." + table)
    assert identity_schema.current_policy(browser.owner)["mode"] == "optional"


def test_all_current_people_must_prove_mfa_and_this_administrator_session_must_be_fresh(browser, tmp_path, users):  # noqa:F811
    _, recovery = stage(browser, tmp_path)
    check = _status(browser)["activation"]
    revision = check["revision"]
    assert check == dict(revision=revision, tested=0, fresh=False)
    assert activate(browser, ADMIN.sid, revision)[1]["status"] == "sign_in_again"
    browser.claims = {"amr": ["pwd"]}
    assert browser.complete() == NEEDS_MFA and _status(browser)["activation"]["tested"] == 0
    admin = login(browser)
    assert _status(browser, subject=admin)["activation"] == dict(revision=revision, tested=1, fresh=True)
    assert activate(browser, admin, revision)[1]["status"] == "check_sign_ins"
    operator = login(browser, 2)
    assert browser.send("/auth/sign-out", operator)[0] == 200
    assert _status(browser, subject=admin)["activation"]["tested"] == 2
    browser.owner.execute(
        "UPDATE companion_service.company_sessions SET authenticated_at=clock_timestamp()-interval '6 minutes' WHERE digest=%s",
        (admin[8:],),
    )
    other_admin = login(browser)
    assert not _status(browser, subject=admin)["activation"]["fresh"]
    assert activate(browser, admin, revision)[1]["status"] == "sign_in_again"
    assert _status(browser, subject=other_admin)["activation"]["fresh"]
    assert users[1]()[0] == 200
    assert activate(browser, other_admin, revision)[1]["status"] == "check_sign_ins"
    recovery.write_bytes(b"{}")
    assert "activation" not in _status(browser, subject=other_admin)
    assert activate(browser, other_admin, revision)[1]["status"] == "changed_policy"
    assert identity_schema.current_policy(browser.owner)["mode"] == "optional"


def test_approval_revokes_prior_admissions_and_interrupted_reply_reuses_the_admin_session_and_command(
    browser, tmp_path, signing_key  # noqa: F811
):
    employee, password = managed(browser)
    config, recovery = stage(browser, tmp_path, (ADMIN.sid, OPERATOR.sid, employee))
    admission = browser.service.admission
    request = ServiceRequest("POST", "/users/access", b"{}", "application/json", CONTRACT, "")
    admitted_windows = admission.admit(sign(signing_key, admission, request), request)
    old_admin = login(browser)
    operator = login(browser, 2)
    login(browser, 3)
    admin = login(browser)
    pending = browser.begin()
    revision = _status(browser, subject=admin)["activation"]["revision"]
    key = str(uuid4())
    original = activate(browser, admin, revision, key)
    assert original[0] == 200 and original[1]["status"] == "required_mfa"
    assert activate(browser, admin, revision, key) == original
    assert activate(browser, admin, revision)[1]["status"] == "changed_policy"
    assert activate(browser, admin, original[1]["revision"], key)[1]["status"] == "changed_command"
    assert browser.owner.execute("SELECT count(*) FROM companion_service.identity_mfa_activations").fetchone() == (1,)
    assert browser.send(POLICY, BOOTSTRAP_SUBJECT)[1]["mode"] == "required_mfa"
    assert _status(browser, subject=admin)["mode"] == "required_mfa"
    assert "activation" not in _status(browser, subject=admin)
    assert browser.complete(pending) == DENIED
    with pytest.raises(Forbidden):
        browser.service.users.access(admitted_windows)
    with pytest.raises(Rejected, match="assertion_identity"):
        browser.send("/users/access")
    for old in (old_admin, operator, password):
        with pytest.raises(Rejected, match="assertion_session"):
            browser.send("/users/access", old)
    assert not identity_schema.approve_identity(browser.owner, config, browser.instance)
    bind_identity(browser.service, config)
    browser.claims = {"amr": ["pwd"]}
    assert browser.complete() == NEEDS_MFA
    assert _status(browser, subject=login(browser))["mode"] == "required_mfa"
    assert _status(browser, OPERATOR.sid, login(browser, 2))["mode"] == "required_mfa"
    # Only explicit owner maintenance can restore the exact former optional file.
    config.source.write_bytes(recovery.read_bytes())
    with pytest.raises(EnrollmentMismatch):
        bind_identity(browser.service, config)
    restored = identity_config.read_identity(tmp_path, browser.instance)
    assert identity_schema.approve_identity(browser.owner, restored, browser.instance)
    bind_identity(browser.service, restored)
    assert "activation" not in _status(browser) and _status(browser)["mode"] == "optional"


def test_old_readiness_is_revoked_when_access_changes_and_activation_rolls_back_as_a_unit(browser, tmp_path):  # noqa:F811
    stage(browser, tmp_path)
    admin = login(browser)
    login(browser, 2)
    revision = _status(browser, subject=admin)["activation"]["revision"]
    browser.owner.execute(
        "UPDATE companion_service.principals SET access_revision=access_revision+1 WHERE sid=%s", (OPERATOR.sid,)
    )
    assert _status(browser, subject=admin)["activation"]["tested"] == 1
    assert activate(browser, admin, revision)[1]["status"] == "check_sign_ins"
    login(browser, 2)
    browser.owner.execute(
        "UPDATE companion_service.identity_mfa_checks SET checked_at=clock_timestamp()-interval '8 days' WHERE sid=%s",
        (OPERATOR.sid,),
    )
    assert activate(browser, admin, revision)[1]["status"] == "check_sign_ins"
    operator = login(browser, 2)
    browser.owner.execute(
        "ALTER TABLE companion_service.identity_mfa_activations ADD CONSTRAINT simulated_receipt_failure CHECK (false)"
    )
    key = str(uuid4())
    with pytest.raises(psycopg.errors.CheckViolation):
        activate(browser, admin, revision, key)
    assert _status(browser, subject=admin)["mode"] == "optional"
    assert _status(browser, OPERATOR.sid, operator)["method"] == "company"
    browser.owner.execute(
        "ALTER TABLE companion_service.identity_mfa_activations DROP CONSTRAINT simulated_receipt_failure"
    )
    assert activate(browser, admin, revision, key)[1]["status"] == "required_mfa"
