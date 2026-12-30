"""Exercise the normal authenticated service and its generation-pinned source and planner."""

import json

from book_builder.service.bom_analysis_values import BomAnalysisReply
from pilot_tests.test_engineering_bom import change, component, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_service_structure_find_where_used_and_materials(engineering, policies):  # noqa: F811
    publish(policies, quantity=2.75)
    bom = detail(engineering, "ROOT")
    fields = change(bom)
    fields["lines"][0]["quantity"] = 4
    request = {
        "parent_part_number": "ROOT",
        "source_fingerprint": bom["source_fingerprint"],
        "lines": fields["lines"],
        "as_of": "2026-12-07",
        "build_quantity": 2,
    }

    def checked(**query):
        status, payload = engineering("analysis", query)
        assert status == 200, payload
        return BomAnalysisReply.model_validate_json(json.dumps(payload)).analysis

    result = checked(**request, mode="structure")
    assert [(r.part_number, r.quantity, r.extended, r.unit) for r in result.rows] == [("SUB", 4, 8, "FT")]
    assert (result.changes[0].before.extended, result.changes[0].after.extended) == (5.5, 8)
    all_dates = checked(**request, mode="find")
    assert [r.part_number for r in all_dates.rows] == ["SUB", "SUB", "LEAF"]
    used = checked(parent_part_number="SUB", as_of="2027-01-01", mode="where_used")
    assert [r.quantity for r in used.parents] == [2.75, -1.5] and used.paths[0].path == ("ROOT", "SUB")
    assert used.part_descriptions == {"ROOT": "ROOT", "SUB": "SUB"}
    impact = checked(**request, mode="planning")
    assert not impact.materials  # the native root is a Part
    assert detail(engineering, "ROOT")["draft"] is None
    child = detail(engineering, "SUB")
    status, saved = engineering("save", change(child, lines=[component("COMP", 3)]))
    assert status == 200 and saved["bom"]["draft"]["revision_label"] == "0.1"
    all_children = checked(**request, mode="structure", use_child_drafts=True)
    assert [(r.part_number, r.extended) for r in all_children.rows] == [("SUB", 8), ("COMP", 24)]
    picks = [{"part_number": "SUB", "revision": 1, "occurrence_path": [fields["lines"][0]["line_id"]]}]
    by_occurrence = checked(**request, mode="structure", branch_choices=picks)
    assert [(r.position_path, r.revision) for r in by_occurrence.rows] == [
        ((1,), "Working copy"),
        ((1, 1), "Preliminary 0.1"),
    ]
    publish(policies, quantity=7)
    assert engineering("analysis", dict(request, mode="structure")) == (409, {"error": "stale_bom"})
