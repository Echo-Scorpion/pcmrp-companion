"""Signed movements in the detached approved directory, keeping controlled and public identity."""

from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_posted_guides import STALE, activate, posted  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_service import review, save
from pilot_tests.test_sop_sites import NORTH, SOUTH, configure, draft, release
from pilot_tests.test_source_publication import store  # noqa: F401


def directory(call, sid=ADMIN.sid, **fields):
    status, result = call("procedures", sid, show="approved", directory=True, **fields)
    assert status == 200, result
    return result


def folder(page, path):
    return next(code for code, name in page["folder_codes"].items() if name == path)


def move(page, item, action="promote", anchor=None):
    return dict(snapshot=page["directory_order"]["snapshot"], item=item, action=action, anchor=anchor)


def test_reorder_is_shared_replay_safe_and_checked_after_supervisor_loss(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    release(call, "A", "Inspection")
    release(call, "B", "Inspection")
    release(call, "C", "Welding")
    page = directory(call, OTHER)
    code = folder(page, "Inspection")
    command = str(uuid4())
    change = move(page, "B", "before", "A")
    with pytest.raises(Forbidden):
        call("sop-organize", OPERATOR.sid, **change)
    result = call("sop-organize", OTHER, command=command, **change)
    assert result[0] == 200 and result[1]["outcome"] == "reordered" and result[1]["reference"] == "B"
    assert call("sop-organize", OTHER, command=command, **change) == result
    assert call("sop-organize", **move(page, code, "after", folder(page, "Welding"))) == STALE
    fresh = directory(call)
    right = folder(fresh, "Welding")
    assert call("sop-organize", **move(fresh, code, "after", right))[0] == 200
    loaded = directory(call, OPERATOR.sid)["directory_order"]
    assert "snapshot" not in loaded
    rank = loaded["positions"]
    assert rank[right] < rank[code] and rank["B"] < rank["A"]
    assert call("sop-organize", **move(directory(call), "B", "before", "C")) == (409, {"error": "lean_transition"})
    enable("procedures", members=[OTHER])
    with pytest.raises(Forbidden):
        call("sop-organize", OTHER, command=command, **change)


def test_promoting_a_subtree_preserves_originals_qr_codes_and_opt_in_links(posted):  # noqa: F811
    call, _, view = posted
    path = "Assembly / Pump / Test"
    publish(call, folder=path)
    release(call, "SECOND", path + " / Final")
    release(call, "PRIVATE", "Assembly / Pump")
    snapshot = directory(call)
    selected = folder(snapshot, path)
    final = folder(snapshot, path + " / Final")
    code = directory(call, label_code=selected)["label_grid"]
    receipt = activate(call)
    listing = activate(call, {"folder": path}, revision=None)
    signed = call("procedure", OPERATOR.sid, procedure_id="INS-10")[1]
    visitor = view(listing, "folder")[1]
    assert [entry["token"] for entry in visitor["items"]] == [receipt]
    assert call("sop-organize", **move(snapshot, selected))[0] == 200
    latest = directory(call, OPERATOR.sid, label_code=selected)
    assert latest["label_grid"] == code and folder(latest, path) == selected
    locations = latest["directory_order"]["paths"]
    assert locations[selected] == "Assembly / Test"
    assert locations[final] == "Assembly / Test / Final"
    assert call("procedure", OPERATOR.sid, procedure_id="INS-10")[1]["content"] == signed["content"]
    assert view(listing, "folder")[1] == visitor and view(receipt)[1]["revision"] == "1"
    assert call("sop-organize", **move(directory(call), selected))[0] == 200
    assert directory(call)["directory_order"]["paths"][final] == "Test / Final"
    publish(call, "1", folder=path, title="Check on both sides")
    latest = directory(call)
    assert latest["directory_order"]["paths"][selected] == "Test"
    assert view(receipt)[1]["revision"] == "2"
    assert call("procedure", procedure_id="INS-10")[1]["content"]["folder"] == path


def test_a_new_or_unapproved_descendant_and_a_destination_conflict_stop_the_whole_move(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    release(call, "A", "Bay / Station")
    page = directory(call)
    code = folder(page, "Bay / Station")
    release(call, "B", "Bay / Station / Gauge")
    assert call("sop-organize", **move(page, code)) == STALE
    assert save(call, draft("B", "Bay / Station / Gauge", title="New fixture"), "1")[0] == 200
    assert call("sop-organize", **move(directory(call), code)) == STALE
    assert review(call, procedure_id="B", revision="2")[1]["outcome"] == "approved"
    release(call, "D", "station / packing")
    assert call("sop-organize", **move(directory(call), code)) == (409, {"error": "sop_order_conflict"})
    after = directory(call)["directory_order"]["paths"]
    assert after[code] == "Bay / Station"


def test_hidden_descendant_refuses_partial_access_and_site_roots_never_promote(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    release(call, "WORK", "North / Mill / Rack")
    release(call, "SECRET", "South / Hidden")
    assert save(call, draft("SECRET", "North / Mill / Rack / Restricted"), "1")[0] == 200
    assert review(call, procedure_id="SECRET", revision="2")[1]["outcome"] == "approved"
    release(call, "NEXT", "North / Clean")
    configure(call, NORTH, SOUTH)
    local = directory(call, OTHER)
    assert all(term not in str(local) for term in ("SECRET", "Restricted", "South"))
    rack = folder(local, "North / Mill / Rack")
    assert call("sop-organize", OTHER, **move(local, rack)) == (409, {"error": "lean_missing"})
    assert call("sop-organize", OTHER, **move(local, folder(local, "North / Clean"))) == (409, {"error": "sop_site"})
    assert directory(call)["directory_order"]["paths"][rack] == "North / Mill / Rack"
