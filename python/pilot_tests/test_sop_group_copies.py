"""A group is a series of independent signed reviews and draft receipts."""

from uuid import uuid4

from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_service import review
from pilot_tests.test_sop_sites import DENIED, NORTH, SOUTH, configure, release
from pilot_tests.test_source_publication import store  # noqa: F401


def preview(call, row):
    source = dict(procedure_id=row["procedure_id"], revision=row["revision"])
    target = "S-" + row["procedure_id"]
    scope = dict(
        procedure_id=target, folder="South / Bench", copy_from=source, tags=row["tags"], signoffs=row["signoffs"]
    )
    status, result = call("sop-reviewers", OTHER, scope=scope)
    assert status == 200 and result["route"]["independent"]
    return dict(source=source, reviewed=result["copy_preview"]["digest"])


def prepare(call, approved):
    source = approved["source"]
    status, detail = call("procedure", OTHER, **source, check_library_holds=True)
    assert status == 200 and not detail["held"]
    return dict(
        command=str(uuid4()),
        content=detail["content"]
        | dict(
            procedure_id="S-" + source["procedure_id"],
            folder="South / Bench",
            revision_note="Start at south bench",
            requires_reverification=True,
        ),
        expected_revision="0",
        expected_status=None,
        approvers=[ADMIN.sid],
        site_copy=approved,
    )


def test_group_copy_rechecks_each_boundary_and_never_inherits_approval(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    for key in ("PIN", "SLOT"):
        release(call, key, "North", tags=["Fixture"])
    south = SOUTH | {"supervisors": [OTHER]}
    configure(call, NORTH, south)
    directory = call("procedures", OTHER, directory=True, show="approved")[1]
    assert set(directory["sites"]) == {"North", "South"}
    rows = sorted(directory["items"], key=lambda row: row["procedure_id"])
    first, second = [preview(call, row) for row in rows]
    body = prepare(call, first)
    receipt = call("save-procedure", OTHER, **body)
    assert receipt[0] == 200 and receipt[1]["outcome"] == "draft"
    assert receipt[1]["reference"] == "S-PIN" and receipt[1]["revision"] == "1"
    assert call("save-procedure", OTHER, **body) == receipt

    # A policy change leaves the committed draft in place and invalidates
    # the remaining preview even if both sites are still visible.
    configure(call, NORTH, south | {"tags": ["Changed"]})
    assert call("save-procedure", OTHER, **prepare(call, second)) == (409, {"error": "sop_transfer"})
    assert call("procedure", OTHER, procedure_id="S-SLOT") == DENIED
    fresh = preview(call, rows[1])
    assert fresh["reviewed"] != second["reviewed"]
    pending = prepare(call, fresh)
    assert call("save-procedure", OTHER, **pending)[1]["outcome"] == "draft"
    assert review(call, OTHER, procedure_id="S-PIN") == (409, {"error": "sop_approver"})
    assert review(call, procedure_id="S-PIN")[1]["outcome"] == "approved"
    slot = call("procedure", OTHER, procedure_id="S-SLOT", revision="1")[1]
    assert not slot["current"] and slot["site_copy"]["source"] == fresh["source"]
    for key in ("PIN", "SLOT"):
        assert call("procedure", OTHER, procedure_id=key)[1]["current"]["revision"] == "1"
    configure(call, NORTH | {"supervisors": []}, south)
    assert call("save-procedure", OTHER, **pending) == (409, {"error": "sop_transfer"})
