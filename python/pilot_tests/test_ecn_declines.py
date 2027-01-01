"""Close only the selected pending ECN. No native adapters or production records."""

# ruff: noqa: F401, F811
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_assembly_copy import copy_request, family
from pilot_tests.test_bom_workspace import workspace
from pilot_tests.test_ecn_approval_batch import batch, bom, part
from pilot_tests.test_engineering_bom import change, component, detail, engineering, publish
from pilot_tests.test_inventory_admission import admitted, signing_key
from pilot_tests.test_inventory_api import operations
from pilot_tests.test_part_ecn import result
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies
from pilot_tests.test_service_users import OTHER, users
from pilot_tests.test_source_publication import store

WHY = "Keep the qualified configuration"


def decline_bom(approval):
    return {
        key: approval[key]
        for key in ("parent_part_number", "source_revision", "expected_revision", "submission_id", "source_fingerprint")
    } | dict(action="decline_bom", reason=WHY)


def archive(workspace, **options):
    page = result(workspace("ecn_queue", stage="declined", **options))
    assert page["supports_decline"] and page["declined_count"] == page["total"]
    assert all(row["declined_at"] and row["declined_by"] and row["decline_reason"] == WHY for row in page["rows"])
    return page["rows"]


def test_decline_exact_bom_restores_source_and_preserves_history(workspace, engineering, policies, users, operations):
    publish(policies, quantity=2.75, assemblies=("ROOT",))
    original = detail(engineering, "ROOT")
    approval = bom(workspace, engineering)
    command = decline_bom(approval)
    stale = change(detail(engineering, "ROOT"))
    before = result(workspace("ecn_queue"))
    assert before["supports_decline"] and not before["declined_count"]
    with pytest.raises(Forbidden):
        workspace(write=True, sid=OPERATOR.sid, **command)
    with pytest.raises(Rejected):
        workspace(write=True, **(command | dict(reason=" ")))
    for mismatch in [dict(submission_id=str(uuid4())), dict(source_fingerprint="0" * 64), dict(expected_revision=2)]:
        assert workspace(write=True, **(command | mismatch))[0] == 409
    assert result(workspace("ecn_queue"))["activity"] == before["activity"]
    key = str(uuid4())
    response = workspace(write=True, key=key, **command)
    closed = result(response)
    assert closed["status"] == "declined" and closed["proposal_id"] == command["submission_id"]
    assert workspace(write=True, key=key, **command) == response
    assert workspace(write=True, key=key, **(command | dict(reason="New reason"))) == (
        409,
        {"error": "changed_command"},
    )
    assert workspace(write=True, **command)[0] == 409
    assert workspace(write=True, **approval)[0] == 409
    previous = {k: v for k, v in approval.items() if k != "submission_id"}
    assert workspace(write=True, **previous)[0] == 409
    assert batch(workspace, [approval])[0] == 409
    assert result(workspace("ecn_queue"))["total"] == 0
    assert result(workspace("ecn_activity"))["activity"] != before["activity"]
    assert result(workspace("review_queue"))["total"] == 0
    assert result(workspace("discover", query="ROOT", filter="drafts"))["total"] == 0
    assert not [
        a
        for a in users[0]("/workspace/lookup", ADMIN.sid, body={"identifier": ""})[1]["attention"]
        if a["queue"].startswith("ecn_")
    ]
    (row,) = archive(workspace, kind="bom")
    assert row["proposal_id"] == command["submission_id"] and row["status"] == "declined"
    assert row["reason"] == approval["reason"] and row["submitted_by"]
    assert archive(workspace, query="qualified") == [row]
    history = result(workspace("history", parent_part_number="ROOT", source_revision=original["source_revision"]))
    assert history["rows"][0]["status"] == "declined" and history["rows"][0]["reason"] == WHY
    assert not history["active_approval"]
    restored = detail(engineering, "ROOT")
    assert restored["draft"] is None and restored["source_lines"] == original["source_lines"]
    assert restored["declined_through"] == 1
    assert engineering("save", stale)[0] == 409
    assert engineering("save", change(original))[0] == 409
    fresh = change(restored, declined_through=restored["declined_through"])
    assert engineering("save", fresh)[1]["bom"]["draft"]["revision"] == 2
    assert len(archive(workspace)) == 1
    with operations.bom_editor.store.transaction() as db:
        assert not db.execute(
            "SELECT 1 FROM companion_service.bom_workspace_events WHERE action IN ('approve','routine_requested','verify')"
        ).fetchone()


def test_decline_part_never_resurrects_new_master_or_rebinds_its_parents(workspace, policies, engineering):
    publish(policies, quantity=2)
    approval = part(workspace, "SEAL")
    link = dict(kind="part", proposal_id=approval["proposal_id"])
    request = change(detail(engineering, "SUB"), lines=[component("SEAL")], component_requests={"SEAL": link})
    assert engineering("save", request)[0] == 200
    decline = approval | dict(action="decline_part", reason=WHY)
    assert workspace(write=True, **(decline | dict(proposal_id=str(uuid4()))))[0] == 409
    result(workspace(write=True, **decline))
    assert workspace(write=True, **approval)[0] == 409
    assert result(workspace("part_detail", part_number="SEAL"))["draft"] is None
    assert not result(workspace("part_ecns"))["rows"]
    assert detail(engineering, "SUB")["draft"]["lines"][0]["component_requirement"] == "changed"
    (past,) = archive(workspace, kind="part")
    assert past["proposal_id"] == approval["proposal_id"]
    assert (
        result(workspace("part_detail", part_number="SEAL", proposal_id=past["proposal_id"]))["draft"]["status"]
        == "declined"
    )
    fresh = result(
        workspace("save_part", write=True, mode="create", part_number="SEAL", fields={"description": "New gasket"})
    )
    assert fresh["revision"] == 2 and fresh["proposal_id"] != past["proposal_id"]
    assert detail(engineering, "SUB")["draft"]["lines"][0]["component_requirement"] == "changed"
    assert workspace(write=True, **decline)[0] == 409


def test_decline_assembly_copy_releases_only_its_own_reservations(workspace, policies):
    family(policies)
    change_set = copy_request(workspace, "serial")
    saved = result(workspace("save_copy", write=True, **change_set))
    key = saved["proposal_id"]

    def opened():
        return result(workspace("copy_detail", proposal_id=key))["proposal"]

    step = dict(proposal_id=key, expected_revision=1, content_hash=opened()["content_hash"], reason="Requested serial")
    result(workspace("submit_copy", write=True, **step))
    decline = step | dict(submission_id=opened()["submission_id"], reason=WHY)
    for mismatch in [dict(submission_id=str(uuid4())), dict(content_hash="0" * 64)]:
        assert workspace("decline_copy", write=True, **(decline | mismatch))[0] == 409
    closed = result(workspace("decline_copy", write=True, **decline))
    assert closed["proposal_id"] == key and closed["status"] == "declined"
    assert workspace("approve_copy", write=True, **decline)[0] in (404, 409)
    assert not result(workspace("assembly_copies"))["rows"]
    (past,) = archive(workspace, kind="copy")
    assert past["copy_submission_id"] == decline["submission_id"] and past["reason"] == step["reason"]
    assert result(workspace("save_copy", write=True, **change_set))["proposal_id"] != key


def test_decline_and_overlapping_batch_serialize_as_one_decision(workspace, policies, users):
    publish(policies, quantity=2)
    assert users[1](release_boms=True)[0] == 200
    a, b = part(workspace, "SEAL"), part(workspace, "GLOVE")
    barrier = Barrier(2)

    def compete(approve):
        barrier.wait(timeout=10)
        return (
            batch(workspace, [a, b])
            if approve
            else workspace(write=True, sid=OTHER, **(b | dict(action="decline_part", reason=WHY)))
        )

    with ThreadPoolExecutor(2) as pool:
        yes, no = pool.map(compete, [True, False])
    assert sorted([yes[0], no[0]]) == [200, 409]
    page = result(workspace("ecn_queue"))
    assert (page["approved_count"], page["declined_count"], page["submitted_count"]) == (
        (2, 0, 0) if yes[0] == 200 else (0, 1, 1)
    )


def submit_latest(workspace, engineering, number):
    doc = detail(engineering, number)
    fields = dict(
        parent_part_number=number,
        source_revision=doc["source_revision"],
        expected_revision=doc["draft"]["revision"],
        source_fingerprint=doc["source_fingerprint"],
        reason="Check the change",
        effective_date="2026-03-04",
    )
    result(workspace("submit", write=True, **fields))
    page = result(workspace("ecn_queue", kind="bom", query=number))
    submitted = next(r for r in page["rows"] if r["revision"] == fields["expected_revision"])
    return dict(action="approve", submission_id=submitted["proposal_id"], **fields)


def test_declining_a_later_submission_restores_approved_revision_and_leaves_evidence(workspace, engineering, policies):
    publish(policies, quantity=2.75, assemblies=("ROOT",))
    approved = bom(workspace, engineering)
    assert result(workspace(write=True, **approved))["status"] == "approved"
    assert workspace(write=True, **decline_bom(approved))[0] == 409
    original = detail(engineering, "ROOT")
    for qty in (9, 10):
        change_set = change(detail(engineering, "ROOT"), header_comment="Do not inherit this")
        change_set["lines"][0]["quantity"] = qty
        assert engineering("save", change_set)[0] == 200
    next_approval = submit_latest(workspace, engineering, "ROOT")
    result(workspace(write=True, **decline_bom(next_approval)))
    restored = detail(engineering, "ROOT")
    assert restored["draft"] == original["draft"] and restored["declined_through"] == 3
    assert result(workspace("ecn_queue", stage="approved"))["rows"][0]["proposal_id"] == approved["submission_id"]
    fresh = change(restored, declined_through=3)
    fresh["lines"][0]["quantity"] = 8
    after = engineering("save", fresh)[1]["bom"]["draft"]
    assert after["revision"] == 4 and after["header_comment"] == original["draft"]["header_comment"]
    assert not result(workspace("history", parent_part_number="ROOT", source_revision=original["source_revision"])).get(
        "corrections"
    )
    assert len(archive(workspace)) == 1


def test_declining_new_assembly_removes_catalog_entry_and_blocks_its_old_parent(workspace, engineering, policies):
    publish(policies, quantity=2)
    create = dict(new_part_number="NEW-BOM", description="Experimental joint", unit="EA")
    result(workspace("create_bom", write=True, **create))
    assert engineering("save", change(detail(engineering, "NEW-BOM"), lines=[component("COMP")]))[0] == 200
    parent = detail(engineering, "LEAF")
    usage = change(parent, lines=[component("NEW-BOM")], component_requests={"NEW-BOM": {"kind": "bom"}})
    assert engineering("save", usage)[0] == 200
    order = submit_latest(workspace, engineering, "NEW-BOM")
    result(workspace(write=True, **decline_bom(order)))
    assert engineering("open", {"parent_part_number": "NEW-BOM"})[0] == 404
    assert result(workspace("discover", query="NEW-BOM"))["total"] == 0
    assert not result(workspace("part_detail", part_number="NEW-BOM"))["has_bom_draft"]
    assert detail(engineering, "LEAF")["draft"]["lines"][0]["component_requirement"] == "changed"
    assert archive(workspace)[0]["description"] == create["description"]
    assert workspace("create_bom", write=True, **create)[0] == 409
    assert (
        workspace(
            "save_part", write=True, mode="create", part_number="NEW-BOM", fields={"description": "Another part"}
        )[0]
        == 409
    )


def test_decline_on_first_bom_keeps_inventory_part_and_can_start_again(workspace, engineering, policies):
    publish(policies, quantity=2)
    old = result(workspace("part_detail", part_number="LEAF"))
    step = dict(
        new_part_number="LEAF",
        description=old["current"]["description"],
        unit=old["current"]["unit"],
        existing_source_fingerprint=old["source_fingerprint"],
    )
    result(workspace("create_bom", write=True, **step))
    assert engineering("save", change(detail(engineering, "LEAF"), lines=[component("COMP")]))[0] == 200
    order = submit_latest(workspace, engineering, "LEAF")
    result(workspace(write=True, **decline_bom(order)))
    now = result(workspace("part_detail", part_number="LEAF"))
    assert now["current"] == old["current"] and not now["has_bom_draft"]
    assert result(workspace("create_bom", write=True, **step))["revision"] == 3


def test_decline_existing_part_restores_captured_fields_even_when_source_changed(workspace, policies):
    publish(policies, quantity=2)
    old = result(workspace("part_detail", part_number="LEAF"))
    body = dict(
        part_number="LEAF",
        mode="edit",
        source_fingerprint=old["source_fingerprint"],
        fields=old["current"] | dict(description="Proposed"),
    )
    draft = result(workspace("save_part", write=True, **body))
    fields = dict(part_number="LEAF", expected_revision=1, proposal_id=draft["proposal_id"], reason=WHY)
    result(workspace("submit_part", write=True, **fields))
    publish(policies, quantity=3)
    result(workspace("decline_part", write=True, **fields))
    now = result(workspace("part_detail", part_number="LEAF"))
    assert now["current"] == old["current"] and now["draft"] is None
    saved = result(
        workspace(
            "save_part", write=True, **(body | dict(fields=old["current"] | dict(description="Another proposal")))
        )
    )
    assert saved["revision"] == 2 and saved["declined_through"] == 1


@pytest.mark.parametrize("also_submitted", [False, True])
def test_later_work_is_kept_and_requires_acknowledging_the_decline(workspace, engineering, policies, also_submitted):
    publish(policies, quantity=2.75, assemblies=("ROOT",))
    first = bom(workspace, engineering)
    current = detail(engineering, "ROOT")
    edit = change(current, header_comment="Independent newer work")
    edit["lines"][1]["reference"] = "Other change"
    assert engineering("save", edit)[0] == 200
    if also_submitted:
        decision = submit_latest(workspace, engineering, "ROOT")
    else:
        decision = {k: v for k, v in first.items() if k != "submission_id"} | dict(action="submit", expected_revision=2)
    result(workspace(write=True, **decline_bom(first)))
    draft = detail(engineering, "ROOT")["draft"]
    assert draft["revision"] == 2 and draft["header_comment"] == "Independent newer work"
    base = dict(parent_part_number="ROOT", source_revision=current["source_revision"])
    (review,) = result(workspace("history", **base))["decline_reviews"]
    assert review["reason"] == WHY and review["submission_id"] == first["submission_id"]
    assert workspace(write=True, **decision) == (409, {"error": "ecn_decline_review"})
    if also_submitted:
        previous = {k: v for k, v in decision.items() if k != "submission_id"}
        assert workspace(write=True, **previous) == (409, {"error": "ecn_decline_review"})
        assert result(workspace("review_detail", revision=2, **base))["decline_reviews"] == [review]
        assert batch(workspace, [decision])[0] == 409
    assert workspace(write=True, reviewed_declines=[str(uuid4())], **decision)[0] == 409
    result(workspace(write=True, reviewed_declines=[review["submission_id"]], **decision))
    assert not result(workspace("history", **base)).get("decline_reviews")
    assert len(archive(workspace)) == 1


def test_return_to_a_previously_declined_number_preserves_both_identities(workspace, policies):
    old = part(workspace, "FRESH-LEVER")
    result(workspace(write=True, **(old | dict(action="decline_part", reason=WHY))))
    new = result(
        workspace("save_part", write=True, part_number="LEAF", mode="create", fields={"description": "Designed lever"})
    )
    request = dict(part_number="LEAF", expected_revision=1, proposal_id=new["proposal_id"], reason="Check number")
    publish(policies, quantity=2)
    result(workspace("submit_part", write=True, **request))
    latest = result(workspace("part_detail", part_number="LEAF"))
    move = result(
        workspace(
            "return_part",
            write=True,
            **request,
            source_fingerprint=latest["source_fingerprint"],
            replacement_part_number="FRESH-LEVER",
        )
    )
    assert move["revision"] == 2 and move["declined_through"] == 1
    assert move["proposal_id"] not in {old["proposal_id"], new["proposal_id"]}
    draft = result(workspace("part_detail", part_number="FRESH-LEVER"))["draft"]
    assert draft["proposal_id"] == move["proposal_id"] and draft["proposed"]["description"] == "Designed lever"
    assert archive(workspace)[0]["proposal_id"] == old["proposal_id"]


def test_independent_declines_are_all_visible_before_the_next_decision(workspace, engineering, policies):
    publish(policies, quantity=2.75, assemblies=("ROOT",))
    steps = [bom(workspace, engineering)]
    for quantity in (5, 9):
        edit = change(detail(engineering, "ROOT"))
        edit["lines"][0]["quantity"] = quantity
        assert engineering("save", edit)[0] == 200
        steps.append(submit_latest(workspace, engineering, "ROOT"))
    one, two, later = steps
    for proposal in (two, one):
        result(workspace(write=True, **decline_bom(proposal)))
    refs = [one["submission_id"], two["submission_id"]]
    base = dict(parent_part_number="ROOT", source_revision=later["source_revision"])
    reviews = result(workspace("review_detail", revision=3, **base))["decline_reviews"]
    assert [r["submission_id"] for r in reviews] == refs
    assert result(workspace("history", **base))["decline_reviews"] == reviews
    assert workspace(write=True, **later, reviewed_declines=refs[:1])[0] == 409
    assert workspace(write=True, **later, reviewed_declines=refs * 2)[0] == 409
    with pytest.raises(Rejected):
        batch(workspace, [later | dict(reviewed_declines=refs)])
    result(workspace(write=True, **later, reviewed_declines=refs))
    assert not result(workspace("history", **base)).get("decline_reviews")


def test_save_between_declines_keeps_both_reviews(workspace, engineering, policies):
    publish(policies, quantity=2.75, assemblies=("ROOT",))
    first = bom(workspace, engineering)
    edit = change(detail(engineering, "ROOT"))
    edit["lines"][1]["reference"] = "Independent second edit"
    assert engineering("save", edit)[0] == 200
    second = submit_latest(workspace, engineering, "ROOT")
    result(workspace(write=True, **decline_bom(first)))
    third = change(detail(engineering, "ROOT"), header_comment="Keep both changes")
    assert engineering("save", third)[0] == 200
    result(workspace(write=True, **decline_bom(second)))

    draft = detail(engineering, "ROOT")["draft"]
    assert draft["revision"] == 3 and draft["lines"][0]["quantity"] == 7
    assert draft["lines"][1]["reference"] == "Independent second edit"
    submit = {k: v for k, v in first.items() if k != "submission_id"} | dict(action="submit", expected_revision=3)
    refs = [second["submission_id"], first["submission_id"]]
    assert workspace(write=True, **submit, reviewed_declines=refs[:1]) == (409, {"error": "ecn_decline_review"})
    base = dict(parent_part_number="ROOT", source_revision=first["source_revision"])
    reviews = result(workspace("history", **base))["decline_reviews"]
    assert [row["submission_id"] for row in reviews] == refs
    result(workspace(write=True, **submit, reviewed_declines=refs))
    assert not result(workspace("history", **base)).get("decline_reviews")


def test_fresh_save_after_both_declines_does_not_inherit_closed_work(workspace, engineering, policies):
    publish(policies, quantity=2.75, assemblies=("ROOT",))
    first = bom(workspace, engineering)
    assert engineering("save", change(detail(engineering, "ROOT"), header_comment="Second edit"))[0] == 200
    second = submit_latest(workspace, engineering, "ROOT")
    for proposal in (first, second):
        result(workspace(write=True, **decline_bom(proposal)))
    restored = detail(engineering, "ROOT")
    assert restored["draft"] is None and restored["declined_through"] == 2
    fresh = change(restored, declined_through=2, header_comment="Start again from source")
    assert engineering("save", fresh)[0] == 200
    assert submit_latest(workspace, engineering, "ROOT")["expected_revision"] == 3


@pytest.mark.parametrize("closed", [False, True])
def test_copy_rechecks_preliminary_source_when_destination_is_saved(workspace, engineering, policies, closed):
    publish(policies, quantity=2.75)
    submission = bom(workspace, engineering)
    source = detail(engineering, "ROOT")
    target = detail(engineering, "UTLN-TEST")
    original = source["draft"]["lines"][0]
    copied = component(original["part_number"], original["quantity"])
    origin = dict(
        source_part_number="ROOT",
        source_revision=source["source_revision"],
        source_fingerprint=source["source_fingerprint"],
        preliminary_revision=source["draft"]["revision"],
        selected_line_ids=[original["line_id"]],
        target_line_ids=[copied["line_id"]],
        mode="replace",
    )
    request = change(target, lines=[copied], copy_origins=[origin])
    if closed:
        result(workspace(write=True, **decline_bom(submission)))
        assert detail(engineering, "ROOT")["draft"] is None
        assert engineering("save", request) == (409, {"error": "stale_bom"})
        assert detail(engineering, "UTLN-TEST")["draft"] == target["draft"]
    else:
        assert engineering("save", request)[0] == 200
        assert detail(engineering, "UTLN-TEST")["draft"]["lines"][0]["quantity"] == 7


@pytest.mark.parametrize("duplicate", [False, True])
def test_new_design_keeps_its_identity_across_interleaved_declines(workspace, engineering, policies, duplicate):
    publish(policies, quantity=2.75)
    number = "MOUNT-TRIAL"
    fields = dict(new_part_number=number, description="New mount")
    if duplicate:
        parent = detail(engineering, "ROOT")
        clone = dict(
            parent_part_number="ROOT",
            source_revision=parent["source_revision"],
            expected_revision=0,
            source_fingerprint=parent["source_fingerprint"],
        )
        result(workspace("duplicate", write=True, **fields, **clone))
    else:
        result(workspace("create_bom", write=True, unit="EA", **fields))
        assert engineering("save", change(detail(engineering, number), lines=[component("COMP")]))[0] == 200

    original = detail(engineering, number)
    first = submit_latest(workspace, engineering, number)
    assert engineering("save", change(original, header_comment="Next proposal"))[0] == 200
    second = submit_latest(workspace, engineering, number)
    result(workspace(write=True, **decline_bom(first)))
    third = change(detail(engineering, number), header_comment="Work in progress")
    assert engineering("save", third)[0] == 200
    result(workspace(write=True, **decline_bom(second)))

    reopened = detail(engineering, number)
    assert reopened["source_fingerprint"] == original["source_fingerprint"]
    assert reopened["description"] == fields["description"]
    assert reopened["draft"]["header_comment"] == "Work in progress"
    reviews = result(workspace("history", parent_part_number=number, source_revision=""))["decline_reviews"]
    assert [r["submission_id"] for r in reviews] == [second["submission_id"], first["submission_id"]]


@pytest.mark.parametrize("kind", ["P", "A"])
def test_fresh_bom_does_not_carry_a_declined_part_type(workspace, engineering, policies, kind):
    number = "LEAF"
    publish(policies, quantity=2, assemblies=("SUB", number) if kind == "A" else ("SUB",))
    current = result(workspace("part_detail", part_number=number))
    master = current["current"]
    assert master["part_kind"] == kind
    assert master["part_type"] != "FAB"
    create = dict(
        new_part_number=number,
        description=master["description"],
        unit=master["unit"],
        part_type="FAB",
        existing_source_fingerprint=current["source_fingerprint"],
    )
    result(workspace("create_bom", write=True, **create))
    assert engineering("save", change(detail(engineering, number), lines=[component("COMP")]))[0] == 200
    proposal = submit_latest(workspace, engineering, number)
    base = dict(parent_part_number=number, source_revision=proposal["source_revision"])
    assert result(workspace("review_detail", **base, revision=2))["after_part_type"] == "FAB"
    result(workspace(write=True, **decline_bom(proposal)))
    restored = detail(engineering, number)
    assert restored["draft"] is None and restored["declined_through"] == 2
    fresh = change(restored, lines=[component("COMP", 3)], declined_through=2)
    if kind == "P":
        # Saving directly must not authorize a conversion or strand an unreleasable draft.
        assert engineering("save", fresh) == (409, {"error": "invalid_bom_transition"})
        assert detail(engineering, number)["draft"] is None
        assert result(workspace("part_detail", part_number=number))["current"] == master
        restart = {key: value for key, value in create.items() if key != "part_type"}
        assert result(workspace("create_bom", write=True, **restart))["revision"] == 3
        fresh = change(detail(engineering, number), lines=[component("COMP", 3)])
    assert engineering("save", fresh)[0] == 200
    version = 4 if kind == "P" else 3
    assert submit_latest(workspace, engineering, number)["expected_revision"] == version
    review = result(workspace("review_detail", **base, revision=version))
    assert not review.get("after_part_type")
    assert review.get("after_part_kind") == ("A" if kind == "P" else None)


def test_another_submitted_revision_must_review_its_own_edits(workspace, engineering, policies):
    publish(policies, quantity=2.75, assemblies=("ROOT",))
    first = bom(workspace, engineering)
    later = []
    for quantity in (4, 5):
        edit = change(detail(engineering, "ROOT"))
        edit["lines"][0]["quantity"] = quantity
        assert engineering("save", edit)[0] == 200
        later.append(submit_latest(workspace, engineering, "ROOT"))
    result(workspace(write=True, **decline_bom(first)))
    refs = [first["submission_id"]]
    result(workspace(write=True, **later[0], reviewed_declines=refs))
    assert workspace(write=True, **later[1])[0] == 409
    result(workspace(write=True, **later[1], reviewed_declines=refs))


def test_new_part_at_a_closed_number_cannot_inherit_the_old_supplier_match(workspace, policies):
    publish(policies, quantity=2)
    saved = result(
        workspace(
            "save_part",
            write=True,
            mode="create",
            part_number="FRESH-ID",
            fields={"description": "Local gasket"},
            supplier_reference="WX-314",
        )
    )
    request = dict(part_number="FRESH-ID", expected_revision=1, proposal_id=saved["proposal_id"], reason=WHY)
    result(workspace("submit_part", write=True, **request))
    result(workspace("decline_part", write=True, **request))
    result(
        workspace(
            "save_part",
            write=True,
            mode="create",
            part_number="OTHER",
            fields={"description": "Spare washer"},
            supplier_reference="WX-314",
        )
    )
    fresh = dict(mode="create", part_number="FRESH-ID", fields={"description": "New connector"})
    assert not result(workspace("part_review", **fresh))["review"]["matches"]
    assert result(workspace("save_part", write=True, **fresh))["revision"] == 2
    explicit = result(workspace("part_review", **fresh, supplier_reference="wx314"))
    assert [m["part_number"] for m in explicit["review"]["matches"]] == ["OTHER"]


def test_closed_child_cannot_be_used_in_a_new_clone_or_live_preview(workspace, engineering, policies):
    publish(policies, quantity=2.75)
    root, child = detail(engineering, "ROOT"), detail(engineering, "SUB")
    assert engineering("save", change(child, lines=[component("COMP", 3)]))[0] == 200
    approval = submit_latest(workspace, engineering, "SUB")
    line_id = root["source_lines"][0]["line_id"]
    choose = dict(part_number="SUB", revision=1, occurrence_path=[line_id])
    report = dict(
        parent_part_number="ROOT",
        source_fingerprint=root["source_fingerprint"],
        mode="structure",
        as_of="2026-12-07",
        branch_choices=[choose],
    )
    assert engineering("analysis", report)[0] == 200
    result(workspace(write=True, **decline_bom(approval)))
    assert (
        workspace(
            "clone",
            write=True,
            parent_part_number="ROOT",
            source_revision=root["source_revision"],
            expected_revision=0,
            source_fingerprint=root["source_fingerprint"],
            line_id=line_id,
            component_fingerprint=child["source_fingerprint"],
            component_revision=1,
            variant_part_number="UTLN-TEST",
            reason="Serial only",
        )[0]
        == 409
    )
    assert engineering("analysis", report)[0] == 409
    assert (
        engineering(
            "analysis",
            dict(
                parent_part_number="SUB",
                source_fingerprint=child["source_fingerprint"],
                editor_revision=1,
                mode="structure",
                as_of="2026-12-07",
            ),
        )[0]
        == 409
    )
    assert detail(engineering, "UTLN-TEST")["draft"] is None
    assert detail(engineering, "ROOT")["draft"] is None
    assert len(archive(workspace)) == 1


@pytest.mark.parametrize("duplicate", [False, True])
def test_unreferenced_design_number_can_restart_without_reviving_its_old_identity(
    workspace, engineering, policies, duplicate
):
    publish(policies, quantity=2.75)
    number = "RESERVED-TEST"
    parent = detail(engineering, "ROOT")
    cloned = dict(
        parent_part_number="ROOT",
        source_revision=parent["source_revision"],
        expected_revision=0,
        source_fingerprint=parent["source_fingerprint"],
        new_part_number=number,
        description="New mount",
    )
    brand_new = dict(new_part_number=number, description="Original joint", unit="EA")

    def start():
        if duplicate:
            return result(workspace("duplicate", write=True, **cloned))
        return result(workspace("create_bom", write=True, **brand_new))

    first = start()
    assert first["revision"] == 1
    original = detail(engineering, number)
    edit = change(original, header_comment="Do not reuse", lines=[component("COMP")])
    assert engineering("save", edit)[0] == 200
    pending = submit_latest(workspace, engineering, number)
    result(workspace(write=True, **decline_bom(pending)))
    assert start()["revision"] == 3
    fresh = detail(engineering, number)
    assert fresh["source_fingerprint"] != original["source_fingerprint"]
    assert fresh["draft"]["header_comment"] != "Do not reuse"
    assert fresh["draft"]["lines"] == (parent["source_lines"] if duplicate else [])
    assert engineering("save", edit)[0] == 409
    assert workspace("create_bom", write=True, **brand_new)[0] == 409
    assert len(archive(workspace)) == 1
    assert not result(workspace("history", parent_part_number=number, source_revision="")).get("decline_reviews")
