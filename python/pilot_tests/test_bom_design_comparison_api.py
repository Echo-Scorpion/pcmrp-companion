"""Compare two revisions at one date and quantity through the signed Engineering API."""

import json

from book_builder.service.bom_workspace_values import WorkspaceReadResponse
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def state(bom, **updates):
    return {
        "parent_part_number": bom["parent_part_number"],
        "source_revision": bom["source_revision"],
        "source_fingerprint": bom["source_fingerprint"],
        **updates,
    }


def test_compare_independent_roots_saved_and_working_lines_with_signed_usage(policies, engineering, workspace):  # noqa: F811
    publish(
        policies,
        quantity=1,
        assemblies=("ROOT", "SUB", "LEAF"),
        native_rows=[
            dict(BOMNO="ROOT", PARTNO="LEAF", ITEMNO=1, QTY=2),
            dict(BOMNO="SUB", PARTNO="LEAF", ITEMNO=1, QTY=3),
            dict(BOMNO="SUB", PARTNO="MISSING", ITEMNO=2, QTY=1),
            dict(BOMNO="LEAF", PARTNO="COMP", ITEMNO=1, QTY=-0.5),
        ],
    )
    root, sub = (detail(engineering, number) for number in ("ROOT", "SUB"))
    query = dict(before=state(root), after=state(sub), as_of="2026-12-16", build_quantity=3, match="part")
    code, body = workspace("compare_designs", **query)
    assert code == 200, body
    result = WorkspaceReadResponse.model_validate_json(json.dumps(body)).result
    assert [(row.change, row.parent_index) for row in result.rows] == [
        ("changed", None),
        ("changed", 0),
        ("added", None),
    ]
    leaf = result.rows[1]
    assert (leaf.before.extended, leaf.after.extended, leaf.after.unit) == (-3, -4.5, "EA")
    assert any("MISSING" in warning and "incomplete" in warning for warning in result.warnings)
    edited = change(root)
    edited["lines"][0]["quantity"] = 4
    assert engineering("save", edited)[0] == 200
    edited["lines"][0]["quantity"] = 5
    saved = state(root, revision=1)
    query.update(before=saved, after=state(root, working_lines=edited["lines"]), match="occurrence")
    comparison = workspace("compare_designs", **query)[1]["result"]
    assert comparison["before_label"].startswith("ROOT · Preliminary 0.1")
    assert comparison["rows"][0]["before"]["extended"] == 12
    assert comparison["rows"][0]["after"]["extended"] == 15
    assert detail(engineering, "ROOT")["draft"]["lines"][0]["quantity"] == 4
    query["after"]["source_fingerprint"] = "b" * 64
    assert workspace("compare_designs", **query) == (409, {"error": "stale_bom"})


def test_republication_cannot_relabel_historical_usage_with_current_stock_unit(policies, engineering, workspace):  # noqa: F811
    rows = [dict(BOMNO="ROOT", PARTNO="SUB", ITEMNO=1, QTY=4)]
    publish(policies, quantity=4, stock_units={"SUB": "EA"}, native_rows=rows)
    root = detail(engineering, "ROOT")
    assert engineering("save", change(root))[0] == 200
    publish(policies, quantity=4, stock_units={"SUB": "BOX"}, native_rows=rows)
    current = detail(engineering, "ROOT")
    code, body = workspace(
        "compare_designs", before=state(current, revision=1), after=state(current), match="occurrence"
    )
    assert code == 200, body
    comparison = WorkspaceReadResponse.model_validate_json(json.dumps(body)).result
    (row,) = comparison.rows
    assert (row.before.quantity, row.before.unit, row.after.quantity, row.after.unit) == (4, "EA", 4, "BOX")
    assert row.change == "review" and row.fields == ("unit",)
    assert any("EA" in w and "BOX" in w for w in comparison.warnings)
    working = state(current, editor_revision=1, working_lines=change(current)["lines"])
    code, body = workspace("compare_designs", before=state(current), after=working, match="occurrence")
    assert code == 200, body
    (row,) = WorkspaceReadResponse.model_validate_json(json.dumps(body)).result.rows
    assert (row.before.unit, row.after.unit, row.change) == ("BOX", "EA", "review")
