"""Confirmation shows retained manual packets without reopening source originals."""

import json
from pathlib import Path

from book_builder.document_preparation import read_preparation
from book_builder.service.individual_results import managed_individual_preparation
from book_builder.service.individual_review import individual_preparation_view
from pilot_tests.test_individual_document_inputs import retained as retained
from pilot_tests.test_individual_preparation_results import prepared as prepared


def test_public_review_keeps_manual_order_bom_drawings_and_exclusions_without_io(prepared, monkeypatch):  # noqa: F811
    request, captured, identity, workspace = prepared
    private = read_preparation(captured["resource"])
    result = managed_individual_preparation(captured, request, workspace)
    expected = {
        row["path"]: {name: row["artifact"][name] for name in ("sha256", "byte_length", "page_count")}
        for row in private["drawing_resources"]["files"]
    }

    def forbidden(*_args, **_kwargs):
        raise AssertionError("Public review reopened an original instead of using retained inputs")

    monkeypatch.setattr(Path, "read_bytes", forbidden)
    review = individual_preparation_view(result)
    assert review["preparation_id"] == identity.hex
    assert [(row["part_number"], row["qty"]) for row in review["packets"]] == [("UTLN-TEST", 3), ("COMP", 4)]
    root, component = review["packets"]
    assert root["root"]["qty_required"] == 3 and root["root"]["children"][0]["qty_required"] == 10
    assert root["drawings"] == [expected[path] for path in private["packets"][0]["drawing"]["files"]]
    assert len(root["drawings"]) == 2
    assert component["drawing_exclusion"] == private["packets"][1]["drawing"]["exclusion"]
    assert review["source"] == result["view"]["source"] and review["planning"] == private["planning"]
    assert review["skipped"] == private["skipped"]
    public = json.dumps(review)
    assert (
        str(workspace) not in public and "override_print_file" not in public and "planning_path_segment" not in public
    )
    assert "output_dir" not in public and "data_base64" not in public
