"""Signed company mark controls and preservation of approved paper revisions."""

from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_company_mark_requires_current_admin_access_and_preserves_approved_revisions(lean):  # noqa: F811
    call, enable = lean
    with pytest.raises(Forbidden):
        call("sop-brand")
    enable("procedures", supervisors=[OTHER])
    before = call("sop-brand", OTHER)[1]
    assert before["available"] and before["revision"] == "0" and before.get("brand") is None
    change = dict(expected_revision="0", brand={"name": "Practice Works"}, note="New drafts")
    with pytest.raises(Forbidden):
        call("sop-brand", OPERATOR.sid)
    with pytest.raises(Forbidden):
        call("sop-set-brand", OTHER, **change)
    key = str(uuid4())
    saved = call("sop-set-brand", command=key, **change)
    assert saved[0] == 200 and saved[1]["outcome"] == "sop_configured"
    assert saved[1]["reference"] == "Brand" and saved[1]["revision"] == "1"
    assert call("sop-set-brand", command=key, **change) == saved
    assert call("sop-set-brand", **change) == (409, {"error": "stale_lean"})
    chosen = call("sop-brand", OTHER)[1]["brand"]
    assert chosen == change["brand"]
    assert publish(call, paper={"brand": chosen}) == "1"
    assert call("sop-set-brand", expected_revision="1", brand={}, note="Hide mark")[0] == 200
    assert call("sop-brand", OTHER)[1]["brand"] == {}
    assert call("sop-set-brand", expected_revision="2", brand=None, note="Reset")[0] == 200
    reset = call("sop-brand")[1]
    assert reset["revision"] == "3" and reset.get("brand") is None
    original = call("procedure", OPERATOR.sid, procedure_id="INS-10", revision="1")[1]
    assert original["content"]["paper"]["brand"] == chosen
    enable("procedures", off=True)
    with pytest.raises(Forbidden):
        call("sop-set-brand", command=key, **change)
