"""Supplemental PDFs never change test results or carry forward another actor's signature."""

import base64
from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_controlled_domain import sample_pdf
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_evidence import FILE, HIDDEN, KEY, LABEL, RECORD, SIGNED, TARGET, _parts, _prepare
from pilot_tests.test_skills_training import PEOPLE, TRAINEE
from pilot_tests.test_source_publication import store  # noqa: F401


def _pdf(employee="E-18", version="2", assessment="2"):
    (part,) = _parts(sample_pdf())
    return part | dict(employee_id=employee, expected_version=version, assessment_version=assessment)


def test_multiple_certificates_leave_the_signed_assessments_intact_and_can_be_reopened(lean):  # noqa: F811
    call, enable = _prepare(lean)
    second = TARGET | {field: PEOPLE[1][field] for field in ("employee_id", "employee")}
    assert call("save-target", target=second, expected_version="0")[0] == 200
    enable("skills", supervisors=[OTHER])
    saved = []
    for target in (TARGET, second):
        link = LABEL | dict(employee_id=target["employee_id"])
        signatures = SIGNED | dict(operator=dict(name=target["employee"]))
        assert call("assess", **link, expected_version="1", assessment=RECORD | dict(signatures=signatures))[0] == 200
        was = call("skill-history", **link)[1]["events"]
        assert "certificate_addendum" not in was[0]
        pdf = _pdf(target["employee_id"])
        command = str(uuid4())
        receipt = call("skills-upload", OTHER, command=command, **pdf)
        assert receipt[0] == 200
        assert call("skills-upload", OTHER, command=command, **pdf) == receipt
        assert call("skills-upload", OTHER, **pdf) == receipt
        assert call("skills-upload", **_pdf(target["employee_id"])) == FILE
        saved.append((link, was, pdf))
    for link, was, pdf in saved:
        now = call("skill-history", **link)[1]["events"]
        added = now[0].pop("certificate_addendum")
        assert now == was
        assert added["file"] == pdf["file"] and added["uploaded_by"] == OTHER and added["uploaded_at"]
        assert call("skill-history", **link, version="2")[1]["events"][0]["certificate_addendum"] == added
        read = call("skills-file", **link, version="2")[1]
        assert read["file"] == pdf["file"] and read["data_base64"] == pdf["data_base64"]
        assert base64.b64decode(read["data_base64"]).startswith(b"%PDF-")
        assert call("skills-file", **link, version="1") == HIDDEN
        report = call("skills-report", **link)[1]
        assert report["history"][0]["certificate_addendum"] == added
        assert pdf["data_base64"] not in str(report)
        with pytest.raises(Forbidden):
            call("skills-file", TRAINEE, **link, version="2")
    enable("skills", members=[OTHER])
    with pytest.raises(Forbidden):
        call("skills-file", OTHER, **LABEL, version="2")
    with pytest.raises(Forbidden):
        call("skills-upload", OTHER, command=command, **pdf)


def test_supplement_requires_an_active_latest_assessment_and_never_replaces_an_embedded_certificate(lean):  # noqa: F811
    call, _ = _prepare(lean)
    assert call("skills-upload", **_pdf(version="1", assessment="1"))[0] == 409
    assert call("assess", **KEY, assessment=RECORD)[0] == 200
    with pytest.raises(Forbidden):
        call("skills-upload", TRAINEE, **_pdf())
    assert call("skills-upload", **_pdf("E-19")) == HIDDEN
    assert call("assess", **LABEL, expected_version="2", assessment=RECORD)[0] == 200
    assert call("skills-upload", **_pdf())[0] == 409
    assert call("skills-upload", **_pdf(version="3", assessment="2"))[0] == 409
    assert call("skills-file", **LABEL, version="2") == HIDDEN
    assert call("save-target", target=TARGET, expected_version="3")[0] == 200
    fresh = _pdf(version="4", assessment="3")
    assert call("skills-upload", **fresh)[0] == 200
    assert call("skills-file", **LABEL, version="3")[1]["data_base64"] == fresh["data_base64"]
    assert call("skills-file", **LABEL, version="4") == HIDDEN
    command = dict(**LABEL, expected_version="4", assessment=RECORD | dict(certificate=fresh["file"]))
    assert call("assess", **command, upload_id=fresh["upload_id"]) == FILE
    (original,) = _parts(sample_pdf())
    assert call("skills-upload", **(original | dict(expected_version="4")))[0] == 200
    body = command | dict(assessment=RECORD | dict(certificate=original["file"]), upload_id=original["upload_id"])
    assert call("assess", **body)[0] == 200
    assert call("skills-upload", **_pdf(version="5", assessment="5")) == FILE
    assert call("skills-file", **LABEL, version="5")[1]["data_base64"] == original["data_base64"]
    assert "certificate_addendum" not in call("skill-history", **LABEL)[1]["events"][0]
