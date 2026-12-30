"""Manual number checks and external requests use the same authenticated conflict rules."""

from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import publish
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_manual_numbers_cannot_reuse_orphan_references_or_routing(policies, workspace):  # noqa: F811
    publish(
        policies,
        quantity=1,
        native_rows=[dict(BOMNO="ROOT", PARTNO="ORPHAN", ITEMNO=1, QTY=1)],
        routing=[dict(BOMNO="HELD", COMMENT1="Retained instruction")],
    )
    check = workspace("copy_numbers", numbers=["orphan", "HELD", "sub", "FREE"])
    assert check[1]["result"]["conflicts"] == ["ORPHAN", "HELD", "SUB"]
    for part in ("orphan", "held", "sub"):
        assert workspace("request_part", write=True, part_number=part, reason="Checked manually") == (
            409,
            {"error": "bom_number_exists"},
        )
    for invalid in ("A" * 32, "X📦"):
        assert workspace("copy_numbers", numbers=[invalid]) == (400, {"error": "invalid_design_identity"})
        assert workspace("request_part", write=True, part_number=invalid, reason="Invalid identifier") == (
            400,
            {"error": "invalid_design_identity"},
        )


def test_check_is_advisory_and_competing_requests_are_serialized(policies, workspace):  # noqa: F811
    publish(policies, quantity=1)
    assert workspace("copy_numbers", numbers=["MANUAL-01"])[1]["result"]["conflicts"] == []

    def request(key):
        return workspace("request_part", write=True, part_number=" manual-01 ", key=key, reason="New bracket")

    keys = [str(uuid4()), str(uuid4())]
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(request, keys))
    assert sorted(response[0] for response in results) == [200, 409]
    winner = next(i for i, response in enumerate(results) if response[0] == 200)
    assert request(keys[winner]) == results[winner]
    assert workspace("copy_numbers", numbers=["MANUAL-01"])[1]["result"]["conflicts"] == ["MANUAL-01"]
