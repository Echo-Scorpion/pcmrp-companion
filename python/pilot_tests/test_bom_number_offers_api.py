"""Signed PostgreSQL coverage using an explicitly isolated, synthetic rule."""

from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest

from book_builder.service.bom_number_rule import ApprovedNumberRule
from book_builder.service.store import Forbidden
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import publish
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_signed_offers_require_explicit_approval_and_serialize_competing_designers(policies, workspace, operations):  # noqa: F811
    publish(policies, quantity=1)
    scope = dict(origin_role="variant", origin_parent="ROOT", origin_line_id="left")
    rule = ApprovedNumberRule(
        reference="Test only v1",
        roles=("variant",),
        reservation_seconds=120,
        candidates=lambda scope: ("SUB", "VAR-1", "VAR-2"),
    )
    denied = (409, {"error": "bom_number_offer_unavailable"})

    def offer(designer):
        sid, key = designer
        return workspace("offer_number", write=True, sid=sid, key=key, rule_reference=rule.reference, **scope)

    designers = [(s.sid, str(uuid4())) for s in (ADMIN, OPERATOR)]
    assert workspace("number_rule", origin_role="variant")[1]["result"]["reference"] is None
    assert offer(designers[0]) == denied
    operations.bom_editor.number_rule = rule
    assert workspace("number_rule", origin_role="variant")[1]["result"]["reference"] == rule.reference
    with pytest.raises(Forbidden):
        offer(designers[1])
    policies[3].execute("UPDATE companion_service.principals SET edit_bom_drafts=true WHERE sid=%s", (OPERATOR.sid,))
    with ThreadPoolExecutor(max_workers=2) as pool:
        answers = list(pool.map(offer, designers))
    assert [item[0] for item in answers] == [200, 200]
    holds = [item[1]["result"]["number_offer"] for item in answers]
    assert {row["part_number"] for row in holds} == {"VAR-1", "VAR-2"}
    assert offer(designers[0]) == answers[0]
    assert workspace("copy_numbers", numbers=["VAR-1", "VAR-2"])[1]["result"]["conflicts"] == ["VAR-1", "VAR-2"]
    request = dict(write=True, part_number=holds[0]["part_number"], reason="Variant", **scope)
    assert workspace("request_part", **request) == (409, {"error": "bom_number_exists"})
    accepted = request | {"number_offer_id": holds[0]["offer_id"]}
    assert workspace("request_part", sid=OPERATOR.sid, **accepted) == denied
    key = str(uuid4())
    response = workspace("request_part", key=key, **accepted)
    assert response[0] == 200 and response[1]["result"]["status"] == "requested"
    assert workspace("request_part", key=key, **accepted) == response
    assert (
        workspace("history", parent_part_number=holds[0]["part_number"], source_revision="")[1]["result"]["total"] == 1
    )
    assert (
        workspace("history", parent_part_number=holds[1]["part_number"], source_revision="")[1]["result"]["total"] == 0
    )
