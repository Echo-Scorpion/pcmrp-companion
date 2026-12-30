"""Assembly copy through the authenticated Engineering API and an owned local PostgreSQL cluster."""
# ruff: noqa: F811

from datetime import date
from uuid import uuid4

import pytest

from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


@pytest.fixture(autouse=True)
def synthetic_accounts(monkeypatch):
    monkeypatch.setattr("book_builder.service.windows_accounts.name_for_sid", lambda _sid: None)


def family(
    policies,
    *,
    model="QA-MODEL",
    label="ES",
    usage=-2.25,
    alternate="LEAF",
    taken=None,
    deep=False,
    root_unit="EA",
    leaf_revision=None,
    label_model="",
    other_usage=1,
):
    rows = []

    def place(parent, item, child, quantity, **fields):
        rows.append(
            dict(
                BOMNO=parent,
                BOMDESCRI=parent,
                ITEMNO=item,
                PARTNO=child,
                QTY=quantity,
                PART_ASSY="A" if child == "SUB" else "P",
                KEYID=f"{len(rows) + 1:032X}",
                **fields,
            )
        )

    place("UJI99000001", 4, "SUB", 1, REFDESMEMO="Left", STAGEBIN="BIN1")
    place("UJI99000001", 4, "SUB", 2, REFDESMEMO="Right", SDATE=date(2099, 1, 1))
    place("UJI99000001", 7, "COMP", 3, EDATE=date(2001, 1, 1))
    place("UJI99000002", 1, "SUB", other_usage)
    place("SUB", 2, "COMP", usage, REFDESMEMO="Reference A", ALTPART1=alternate)
    place("SUB", 2, "COMP", 4, REFDESMEMO="Reference B")
    if deep:
        place("COMP", 1, "LEAF", 1)
    if leaf_revision is not None:
        place("SUB", 3, "PAD", 1)
    return publish(
        policies,
        quantity=1,
        assemblies=("SUB", "COMP") if deep else ("SUB",),
        native_rows=rows,
        extra_parts=[
            dict(
                PARTNO="UJI99000001",
                DESCRIPT="First aerial",
                PART_ASSY="A",
                MODELNO=model,
                REV_LEVEL="R4",
                UNIT=root_unit,
            ),
            dict(
                PARTNO="UJI99000002", DESCRIPT="Second aerial", PART_ASSY="A", MODELNO=model, REV_LEVEL="R4", UNIT="EA"
            ),
            dict(PARTNO="LABEL-ES", DESCRIPT=label, PART_ASSY="P", UNIT="EA", MODELNO=label_model),
            *(
                [dict(PARTNO="PAD", DESCRIPT="Pad", PART_ASSY="P", UNIT="EA", REV_LEVEL=leaf_revision)]
                if leaf_revision is not None
                else []
            ),
            dict(PARTNO="UJI-DESIGN", DESCRIPT="Model", PART_ASSY="A", UNIT="EA"),
            *([dict(PARTNO=taken, DESCRIPT="Existing", PART_ASSY="A", UNIT="EA")] if taken else []),
        ],
        routing=[dict(BOMNO="SUB", COMMENT1="Read both", COMMENT20="Final step")],
    )


def ok(response):
    status, body = response
    assert status == 200, body
    return body["result"]


def test_editor_reads_the_complete_captured_family_with_other_parents_and_exact_placements(
    policies,
    workspace,
    engineering,
):
    family(policies)
    root = detail(engineering, "UJI99000001")
    source = ok(workspace("copy_source", source_part_number="UJI99000001"))
    assert source["serial_eligible"] is True
    assert source["occurrence_count"] == 7
    parent, branch = source["assemblies"]
    assert (parent["part_number"], parent["model"], parent["revision"]) == ("UJI99000001", "QA-MODEL", "R4")
    assert parent["comments"] == []
    assert parent["lines"] == root["source_lines"]
    assert parent["lines"][0]["line_id"] != parent["lines"][1]["line_id"]
    assert parent["lines"][1]["effective_from"] == "2099-01-01"
    assert parent["lines"][2]["effective_to"] == "2001-01-01"
    assert branch["part_number"] == "SUB" and branch["revision"] == "R1"
    assert branch["parents"] == ["UJI99000001", "UJI99000002"]
    assert branch["comments"] == ["Read both", *([""] * 18), "Final step"]
    assert [(line["quantity"], line["unit"], line["reference"]) for line in branch["lines"]] == [
        (-2.25, "EA", "Reference A"),
        (4, "EA", "Reference B"),
    ]
    assert not ok(workspace("copy_source", source_part_number="SUB"))["serial_eligible"]


def copy_request(workspace, mode="design"):
    source = ok(workspace("copy_source", source_part_number="UJI99000001"))
    by_number = {assembly["part_number"]: assembly for assembly in source["assemblies"]}
    root, sub = by_number["UJI99000001"], by_number["SUB"]
    child = [root["lines"][1]["line_id"]]
    occurrence = [*child, sub["lines"][0]["line_id"]]
    part = ok(workspace("part_detail", part_number="LABEL-ES", for_copy=True))
    return dict(
        mode=mode,
        serial_number=root["part_number"] if mode == "serial" else None,
        source_part_number=root["part_number"],
        source_fingerprint=source["source_fingerprint"],
        expected_revision=0,
        branches=[
            dict(occurrence_path=[], new_part_number="NEW-ROOT", description="Translated design"),
            dict(occurrence_path=child, new_part_number="NEW-SUB", description="New panel", part_type="FAB"),
        ],
        changes=[
            dict(
                occurrence_path=occurrence, replacement="LABEL-ES", replacement_fingerprint=part["source_fingerprint"]
            ),
        ],
    )


def test_reopen_a_reusable_copy_keeps_only_the_selected_placement_and_the_reviewed_content(
    policies,
    workspace,
    engineering,
):
    family(policies)
    originals = {n: detail(engineering, n) for n in ("UJI99000001", "UJI99000002", "SUB")}
    request = copy_request(workspace)
    key = str(uuid4())
    saved = ok(workspace("save_copy", write=True, key=key, **request))
    assert saved["status"] == "preliminary" and saved["revision"] == 1
    assert saved["parents"] == ["NEW-SUB", "NEW-ROOT"]
    assert ok(workspace("save_copy", write=True, key=key, **request)) == saved
    listing = ok(workspace("assembly_copies", query="new-root"))
    assert listing["total"] == 1 and listing["rows"][0]["proposal_id"] == saved["proposal_id"]

    def reopen():
        return ok(workspace("copy_detail", proposal_id=saved["proposal_id"]))["proposal"]

    draft = reopen()
    assert draft["mode"] == "design" and draft["serial_number"] is None and draft["serial_link"] is None
    assert draft["source"]["source_fingerprint"] == request["source_fingerprint"]
    assert draft["source"]["assemblies"][0]["comments"] == []
    assert draft["source"]["assemblies"][1]["comments"][-1] == "Final step"
    branch, root = draft["branches"]
    assert branch["occurrence_path"] == request["branches"][1]["occurrence_path"]
    assert branch["part_type"] == "FAB" and branch["description"] == "New panel"
    assert [r["part_number"] for r in root["lines"]] == ["SUB", "NEW-SUB", "COMP"]
    assert [r["part_number"] for r in branch["lines"]] == ["LABEL-ES", "COMP"]
    assert branch["lines"][0]["quantity"] == -2.25 and branch["lines"][0]["reference"] == "Reference A"
    assert root["lines"][1]["effective_from"] == "2099-01-01"
    assert root["lines"][1]["description"] == "New panel"
    request["branches"][1].update(description="Second draft", part_type="CNC Plasma")
    request.update(proposal_id=saved["proposal_id"], expected_revision=1)
    assert workspace("save_copy", write=True, key=key, **request) == (409, {"error": "changed_command"})
    assert ok(workspace("save_copy", write=True, **request))["revision"] == 2
    assert workspace("save_copy", write=True, **request)[0] == 409
    second = reopen()
    assert second["branches"][0]["part_type"] == "CNC Plasma"
    assert second["branches"][1]["lines"][1]["description"] == "Second draft"
    assert {n: detail(engineering, n) for n in originals} == originals


def test_reusable_variant_keeps_three_explicit_decal_paths_together_and_leaves_the_other_panel_shared(
    policies,
    workspace,
    engineering,
):
    family(policies, label="Spanish decal")
    numbers = ("UJI99000001", "UJI99000002", "SUB")
    originals = {n: detail(engineering, n) for n in numbers}
    request = copy_request(workspace)
    root = originals[numbers[0]]["source_lines"]
    panel = originals["SUB"]["source_lines"]
    first = request["changes"][0]
    request["changes"].extend(
        [
            first | {"occurrence_path": [root[1]["line_id"], panel[1]["line_id"]]},
            first | {"occurrence_path": [root[2]["line_id"]]},
        ]
    )
    saved = ok(workspace("save_copy", write=True, **request))
    assert saved["parents"] == ["NEW-SUB", "NEW-ROOT"]
    identity = {"proposal_id": saved["proposal_id"]}
    draft = ok(workspace("copy_detail", **identity))["proposal"]
    basis = dict(**identity, expected_revision=1, content_hash=draft["content_hash"], write=True)
    ok(workspace("submit_copy", **basis, reason="Three specified decal positions"))
    submission = ok(workspace("copy_detail", **identity))["proposal"]
    ok(workspace("approve_copy", **basis, submission_id=submission["submission_id"], reason="Checked all paths"))
    final = ok(workspace("copy_detail", **identity))["proposal"]
    assert final["status"] == "approved"
    assert final["serial_number"] is None and final["serial_link"] is None
    assert [change["occurrence_path"] for change in final["changes"]] == [
        [root[1]["line_id"], panel[0]["line_id"]],
        [root[1]["line_id"], panel[1]["line_id"]],
        [root[2]["line_id"]],
    ]
    assert final["branches"] == draft["branches"]
    child, parent = final["branches"]
    assert parent["lines"][0] == root[0]
    assert [line["part_number"] for line in parent["lines"]] == ["SUB", "NEW-SUB", "LABEL-ES"]
    assert parent["lines"][2]["effective_to"] == "2001-01-01"
    assert [(line["part_number"], line["quantity"], line["unit"]) for line in child["lines"]] == [
        ("LABEL-ES", -2.25, "EA"),
        ("LABEL-ES", 4, "EA"),
    ]
    assert {n: detail(engineering, n) for n in numbers} == originals


def test_duplicate_and_copy_reject_the_same_retained_references_before_writing(policies, workspace, engineering):
    publish(
        policies,
        quantity=1,
        native_rows=[
            dict(BOMNO="ROOT", PARTNO="COMP", ITEMNO=1, QTY=1),
            dict(BOMNO="SUB", PARTNO="ORPHAN", ITEMNO=2, QTY=1, EDATE=date(2000, 1, 1)),
        ],
        routing=[dict(BOMNO="HELD", COMMENT1="Retained instruction")],
    )
    old = detail(engineering, "ROOT")
    for candidate in ("orphan", " Held "):
        assert ok(workspace("copy_numbers", numbers=[candidate]))["conflicts"] == [candidate.strip().upper()]
        assert workspace(
            "duplicate",
            write=True,
            parent_part_number="ROOT",
            source_revision=old["source_revision"],
            source_fingerprint=old["source_fingerprint"],
            expected_revision=0,
            new_part_number=candidate,
            description="New frame",
        ) == (409, {"error": "bom_number_exists"})
    assert detail(engineering, "ROOT") == old
    assert policies[3].execute("SELECT count(*) FROM companion_service.preliminary_bom_revisions").fetchone() == (0,)


def test_each_manual_number_is_reserved_across_engineering_and_released_on_renumber_or_discard(
    policies,
    workspace,
    engineering,
):
    family(policies)
    request = copy_request(workspace)
    branch = request["branches"][1]
    branch["new_part_number"] = " sub "
    assert workspace("save_copy", write=True, **request) == (409, {"error": "bom_number_exists"})
    branch["new_part_number"] = "new-root"
    assert workspace("save_copy", write=True, **request) == (409, {"error": "bom_number_exists"})
    assert ok(workspace("assembly_copies"))["total"] == 0
    branch["new_part_number"] = "new-sub"
    saved = ok(workspace("save_copy", write=True, **request))
    request["branches"][0]["new_part_number"] = "ANOTHER"
    assert workspace("save_copy", write=True, **request) == (409, {"error": "bom_number_exists"})
    assert (
        workspace("save_part", write=True, mode="create", part_number="NEW-SUB", fields={"description": "Clash"})[0]
        == 409
    )
    original = detail(engineering, "SUB")
    assert (
        workspace(
            "duplicate",
            write=True,
            parent_part_number="SUB",
            source_revision="R1",
            source_fingerprint=original["source_fingerprint"],
            expected_revision=0,
            description="Clash",
            new_part_number="NEW-SUB",
        )[0]
        == 409
    )
    assert workspace("request_part", write=True, part_number="NEW-SUB", reason="Clash")[0] == 409
    request.update(expected_revision=1, proposal_id=saved["proposal_id"])
    branch["new_part_number"] = "DIFFERENT"
    updated = ok(workspace("save_copy", write=True, **request))
    assert updated["revision"] == 2
    ok(workspace("create_bom", write=True, new_part_number="NEW-ROOT", description="Available"))
    assert (
        workspace("discard_copy", write=True, proposal_id=saved["proposal_id"], expected_revision=1, reason="Stale")[0]
        == 409
    )
    ok(
        workspace(
            "discard_copy", write=True, proposal_id=saved["proposal_id"], expected_revision=2, reason="Wrong drawing"
        )
    )
    assert ok(workspace("assembly_copies"))["total"] == 0
    ok(workspace("create_bom", write=True, new_part_number="DIFFERENT", description="Available"))


def test_identify_conflicts_without_reserving_then_recheck_once_on_save_and_submission(policies, workspace):
    family(policies)
    request = copy_request(workspace)
    choices = ["NEW-ROOT", "NEW-SUB", "SUB", "OTHER", "PENDING"]
    ok(workspace("request_part", write=True, part_number="PENDING", reason="Requested"))

    def check(**kwargs):
        return ok(workspace("copy_numbers", numbers=choices, **kwargs))["conflicts"]

    assert check() == ["SUB", "PENDING"]
    saved = ok(workspace("save_copy", write=True, **request))
    assert check() == ["NEW-ROOT", "NEW-SUB", "SUB", "PENDING"]
    assert check(proposal_id=saved["proposal_id"]) == ["SUB", "PENDING"]
    # A new capture takes one proposed number outside Companion.
    family(policies, taken="NEW-SUB")
    detail = ok(workspace("copy_detail", proposal_id=saved["proposal_id"]))
    assert not detail["source_changed"]
    assert detail["conflicts"] == ["NEW-SUB"]
    submit = dict(
        proposal_id=saved["proposal_id"],
        expected_revision=1,
        content_hash=detail["proposal"]["content_hash"],
        reason="Test conflicting capture",
    )
    assert workspace("submit_copy", write=True, **submit) == (409, {"error": "bom_number_exists"})
    assert ok(workspace("ecn_queue"))["total"] == 0
    request.update(expected_revision=1, proposal_id=saved["proposal_id"])
    request["branches"][1]["new_part_number"] = "OTHER"
    assert ok(workspace("save_copy", write=True, **request))["revision"] == 2
    assert not ok(workspace("copy_detail", proposal_id=saved["proposal_id"]))["conflicts"]


def test_serial_approval_is_one_exact_ecn_and_cannot_submit_or_release_individual_branches(
    policies,
    workspace,
    engineering,
):
    from book_builder.service.store import Forbidden
    from pilot_tests.test_service_policy import OPERATOR

    family(policies)
    originals = {n: detail(engineering, n) for n in ("UJI99000001", "UJI99000002", "SUB")}
    request = copy_request(workspace, "serial")
    for scope in [None, "UJI99000002", "UJI99000001, UJI99000002"]:
        assert workspace("save_copy", write=True, **(request | {"serial_number": scope}))[0] == 400
    assert workspace("save_copy", write=True, **(request | {"mode": "design"}))[0] == 400
    assert workspace("save_copy", write=True, **(request | {"changes": []}))[0] == 400
    saved = ok(workspace("save_copy", write=True, **request))

    def reopen():
        return ok(workspace("copy_detail", proposal_id=saved["proposal_id"]))["proposal"]

    draft = reopen()
    assert draft["serial_link"] is None
    review = dict(
        proposal_id=saved["proposal_id"],
        expected_revision=saved["revision"],
        content_hash=draft["content_hash"],
        reason="Check both assemblies",
    )
    submitted = ok(workspace("submit_copy", write=True, **review))
    assert submitted["status"] == "submitted"
    assert (
        workspace("save_copy", write=True, **(request | {"proposal_id": saved["proposal_id"], "expected_revision": 1}))[
            0
        ]
        == 409
    )
    queue = ok(workspace("ecn_queue", kind="copy"))
    assert queue["total"] == queue["submitted_count"] == 1
    assert ok(workspace("ecn_queue"))["submitted_count"] == 1
    assert queue["rows"][0]["serial_scope"] == "UJI99000001"
    assert queue["rows"][0]["part_number"] == "NEW-ROOT"
    assert ok(workspace("review_queue"))["total"] == 0
    review.update(submission_id=reopen()["submission_id"])
    with pytest.raises(Forbidden):
        workspace("approve_copy", write=True, sid=OPERATOR.sid, **review)
    for diff in [dict(submission_id=str(uuid4())), dict(content_hash="f" * 64), dict(expected_revision=2)]:
        assert workspace("approve_copy", write=True, **(review | diff))[0] == 409
    for number in saved["parents"]:
        blocked = dict(
            parent_part_number=number,
            source_revision="",
            expected_revision=1,
            source_fingerprint=draft["content_hash"],
            effective_date="2025-01-01",
            reason="Bypass",
        )
        for action in ("submit", "approve", "release"):
            assert workspace(action, write=True, **blocked)[0] in (404, 409)
    key = str(uuid4())
    approval = ok(workspace("approve_copy", write=True, key=key, **review))
    assert approval["status"] == "approved"
    assert ok(workspace("approve_copy", write=True, key=key, **review)) == approval
    assert workspace("approve_copy", write=True, **review)[0] == 409
    assert reopen()["serial_link"] == {"serial_number": "UJI99000001", "root_part_number": "NEW-ROOT"}
    delivery = ok(workspace("ecn_queue", stage="approved"))
    assert delivery["total"] == delivery["approved_count"] == 0
    assert ok(workspace("ecn_queue", kind="copy", stage="approved"))["total"] == 1
    assert ok(workspace("ecn_queue", stage="verified"))["total"] == 0
    assert {n: detail(engineering, n) for n in originals} == originals


def test_hidden_native_change_blocks_approval_and_returning_preserves_the_reviewed_design(policies, workspace):
    family(policies)
    request = copy_request(workspace)
    saved = ok(workspace("save_copy", write=True, **request))

    def reopen():
        return ok(workspace("copy_detail", proposal_id=saved["proposal_id"]))

    detail = reopen()["proposal"]
    review = dict(
        proposal_id=saved["proposal_id"], expected_revision=1, content_hash=detail["content_hash"], reason="New design"
    )
    ok(workspace("submit_copy", write=True, **review))
    old = reopen()["proposal"]
    first = review | dict(submission_id=old["submission_id"])
    family(policies, alternate="LABEL-ES")
    assert workspace("approve_copy", write=True, **first) == (409, {"error": "stale_bom"})
    stale = reopen()
    assert stale["source_changed"] and stale["proposal"] == old
    ok(workspace("return_copy", write=True, **(first | {"reason": "Review alternate"})))
    assert reopen()["proposal"]["review_note"] == "Review alternate"
    assert workspace("submit_copy", write=True, **review)[0] == 409
    fresh = ok(workspace("copy_source", source_part_number="UJI99000001"))
    request.update(
        proposal_id=saved["proposal_id"], expected_revision=1, source_fingerprint=fresh["source_fingerprint"]
    )
    ok(workspace("save_copy", write=True, **request))
    revised = reopen()["proposal"]
    review.update(expected_revision=2, content_hash=revised["content_hash"])
    ok(workspace("submit_copy", write=True, **review))
    assert workspace("approve_copy", write=True, **(review | {"submission_id": old["submission_id"]}))[0] == 409
    ok(workspace("approve_copy", write=True, **(review | {"submission_id": reopen()["proposal"]["submission_id"]})))
    assert reopen()["proposal"]["serial_link"] is None


def test_direct_serial_edit_requires_one_new_root_and_one_active_link(policies, workspace, engineering):
    family(policies)
    request = copy_request(workspace, "serial")
    original = detail(engineering, "UJI99000001")
    line = original["source_lines"][2]
    request["changes"] = [dict(occurrence_path=[line["line_id"]], quantity=6, reference="New instruction")]
    assert workspace("save_copy", write=True, **request)[0] == 400  # no spare child copy
    del request["branches"][1:]

    def save_and_submit():
        saved = ok(workspace("save_copy", write=True, **request))
        proposal = ok(workspace("copy_detail", proposal_id=saved["proposal_id"]))["proposal"]
        assert len(proposal["branches"]) == 1
        rows = proposal["branches"][0]["lines"]
        assert rows[:2] == original["source_lines"][:2]
        assert rows[2] == line | {"quantity": 6, "reference": "New instruction"}
        review = dict(
            proposal_id=saved["proposal_id"],
            expected_revision=1,
            content_hash=proposal["content_hash"],
            reason="One serial only",
        )
        return review, workspace("submit_copy", write=True, **review)

    review, result = save_and_submit()
    ok(result)
    submission = ok(workspace("copy_detail", proposal_id=review["proposal_id"]))["proposal"]["submission_id"]
    ok(workspace("approve_copy", write=True, **review, submission_id=submission))
    request["branches"][0]["new_part_number"] = "SECOND-ROOT"
    assert save_and_submit()[1][0] == 409
    assert detail(engineering, "UJI99000001") == original


def test_replacement_model_and_descendants_are_bound_at_selection(policies, workspace):
    family(policies)
    request = copy_request(workspace)
    before = ok(workspace("part_detail", part_number="LABEL-ES"))
    family(policies, label_model="ALT")
    # Ordinary Part ECNs have no model change. This is specific to copying.
    assert before == ok(workspace("part_detail", part_number="LABEL-ES"))
    assert workspace("save_copy", write=True, **request)[0] == 409
    number = "UJI99000002"
    component = ok(workspace("part_detail", part_number=number, for_copy=True))
    change = request["changes"][0]
    change.update(replacement=number, replacement_fingerprint=component["source_fingerprint"])
    family(policies, other_usage=3)
    assert (
        request["source_fingerprint"]
        == ok(workspace("copy_source", source_part_number="UJI99000001"))["source_fingerprint"]
    )
    assert workspace("save_copy", write=True, **request)[0] == 409
    selected = ok(workspace("part_detail", part_number=number, for_copy=True))
    change.update(replacement_fingerprint=selected["source_fingerprint"])
    saved = ok(workspace("save_copy", write=True, **request))
    assert not ok(workspace("copy_detail", proposal_id=saved["proposal_id"]))["source_changed"]


def test_replacement_must_be_selected_and_usage_confirmed_and_edits_can_share_an_ancestor(policies, workspace):
    family(policies)
    request = copy_request(workspace)
    edit = request["changes"][0]
    confirmed = dict(from_unit="EA", to_unit="FT", quantity=1.25)
    stock = ok(workspace("part_detail", part_number="LEAF", for_copy=True))
    edit.update(replacement="LEAF")
    assert workspace("save_copy", write=True, **request)[0] == 409
    edit.update(replacement_fingerprint=stock["source_fingerprint"])
    assert workspace("save_copy", write=True, **request) == (400, {"error": "bom_unit_confirmation"})
    edit.update(quantity=2, unit_confirmation=confirmed)
    assert workspace("save_copy", write=True, **request)[0] == 400
    edit.update(quantity=1.25)
    request["changes"].append(dict(occurrence_path=request["branches"][1]["occurrence_path"], quantity=7))
    saved = ok(workspace("save_copy", write=True, **request))
    child, root = ok(workspace("copy_detail", proposal_id=saved["proposal_id"]))["proposal"]["branches"]
    assert (root["lines"][1]["part_number"], root["lines"][1]["quantity"]) == ("NEW-SUB", 7)
    assert [(r["part_number"], r["quantity"], r["unit"]) for r in child["lines"]] == [
        ("LEAF", 1.25, "FT"),
        ("COMP", 4, "EA"),
    ]


def test_each_edited_grandchild_uses_its_own_path_under_the_repeated_parent(policies, workspace):
    family(policies, deep=True)
    source = ok(workspace("copy_source", source_part_number="UJI99000001"))
    root, sub, component = source["assemblies"]
    branches = [dict(occurrence_path=[], new_part_number="ROOT-NEW", description="New root")]
    changes = []
    for index, line in enumerate(root["lines"][:2]):
        sub_path = [line["line_id"]]
        component_path = sub_path + [sub["lines"][index]["line_id"]]
        for name, path in (("SUB", sub_path), ("PANEL", component_path)):
            branches.append(dict(occurrence_path=path, new_part_number=f"{name}-{index}", description=f"New {name}"))
        changes.append(dict(occurrence_path=component_path + [component["lines"][0]["line_id"]], quantity=index + 2))
    request = dict(
        mode="design",
        source_part_number=root["part_number"],
        source_fingerprint=source["source_fingerprint"],
        expected_revision=0,
        branches=branches,
        changes=changes,
    )
    for invalid in (
        dict(changes=changes + [changes[0]]),
        dict(branches=branches[:-1]),
        dict(branches=branches + [branches[1]]),
    ):
        assert workspace("save_copy", write=True, **(request | invalid))[0] == 400
    missing_parent = changes[0] | {"occurrence_path": changes[0]["occurrence_path"][1:]}
    assert workspace("save_copy", write=True, **(request | {"changes": [missing_parent]}))[0] == 409
    assert ok(workspace("assembly_copies"))["total"] == 0
    saved = ok(workspace("save_copy", write=True, **request))
    assert saved["parents"][-1] == "ROOT-NEW"
    proposal = ok(workspace("copy_detail", proposal_id=saved["proposal_id"]))["proposal"]
    groups = {b["new_part_number"]: b["lines"] for b in proposal["branches"]}
    assert len(groups) == 5
    assert [r["part_number"] for r in groups["ROOT-NEW"]] == ["SUB-0", "SUB-1", "COMP"]
    assert [r["part_number"] for r in groups["SUB-0"]] == ["PANEL-0", "COMP"]
    assert [r["part_number"] for r in groups["SUB-1"]] == ["COMP", "PANEL-1"]
    assert [groups[f"PANEL-{i}"][0]["quantity"] for i in (0, 1)] == [2, 3]
    assert ok(workspace("assembly_copies", query="PANEL-1"))["rows"][0]["root_part_number"] == "ROOT-NEW"


def test_a_reusable_nonserial_root_round_trips_the_wire_contract_and_exact_resubmission(policies, workspace):
    import json

    from book_builder.service.bom_workspace_values import WorkspaceReadResponse, WorkspaceWriteResponse

    def typed(action, *, write=False, **fields):
        status, envelope = workspace(action, write=write, **fields)
        assert status == 200
        model = WorkspaceWriteResponse if write else WorkspaceReadResponse
        return model.model_validate_json(json.dumps(envelope)).result

    family(policies)
    source = typed("copy_source", source_part_number="SUB")
    assert not source.serial_eligible
    request = dict(
        source_part_number="SUB",
        source_fingerprint=source.source_fingerprint,
        expected_revision=0,
        branches=[dict(new_part_number="PANEL-NEW", description="Reusable panel", occurrence_path=[])],
        changes=[],
    )
    assert workspace("save_copy", write=True, mode="serial", serial_number="SUB", **request)[0] == 400
    saved = typed("save_copy", write=True, mode="design", **request)
    page = typed("assembly_copies", query="PANEL-NEW")
    assert page.total == 1 and page.rows[0].proposal_id == saved.proposal_id
    assert typed("copy_numbers", numbers=["PANEL-NEW"]).conflicts == ("PANEL-NEW",)

    def reopen():
        return typed("copy_detail", proposal_id=saved.proposal_id).proposal

    proposal = reopen()
    assert proposal.branches[0].lines == source.assemblies[0].lines
    assert proposal.serial_number is None and proposal.serial_link is None
    review = dict(
        proposal_id=saved.proposal_id, expected_revision=1, content_hash=proposal.content_hash, reason="Review"
    )
    typed("submit_copy", write=True, **review)
    queue = typed("ecn_queue", kind="copy")
    first = queue.rows[0].copy_submission_id
    assert first == reopen().submission_id and queue.rows[0].serial_scope == ""
    typed("return_copy", write=True, submission_id=first, **review)
    typed("submit_copy", write=True, **review)
    second = reopen().submission_id
    assert second != first
    assert workspace("approve_copy", write=True, submission_id=first, **review)[0] == 409
    approved = typed("approve_copy", write=True, submission_id=second, **review)
    assert approved.parents == ("PANEL-NEW",) and reopen().serial_link is None
    assert typed("ecn_queue", kind="copy", stage="approved").rows[0].copy_submission_id == second


def test_reject_a_copy_too_large_to_reopen_before_reserving_any_number(policies, workspace, monkeypatch):
    import json

    from book_builder.service import assembly_copy_workspace

    family(policies)
    request = copy_request(workspace)
    query = dict(source_part_number=request["source_part_number"])
    source = ok(workspace("copy_source", **query))
    size = len(json.dumps(source, separators=(",", ":")))
    limited = (409, {"error": "bom_analysis_limit"})
    with monkeypatch.context() as settings:
        settings.setattr(assembly_copy_workspace, "MAX_COPY_BYTES", size)
        assert ok(workspace("copy_source", **query)) == source
        assert workspace("save_copy", write=True, **request) == limited
        assert ok(workspace("assembly_copies"))["total"] == 0
        assert not ok(workspace("copy_numbers", numbers=["NEW-ROOT", "NEW-SUB"]))["conflicts"]
        settings.setattr(assembly_copy_workspace, "MAX_COPY_BYTES", size - 1)
        assert workspace("copy_source", **query) == limited
    assert ok(workspace("save_copy", write=True, **request))["revision"] == 1


def test_two_simultaneous_proposals_cannot_share_a_new_child_and_loser_keeps_no_reservations(policies, workspace):
    from concurrent.futures import ThreadPoolExecutor

    family(policies)
    request = copy_request(workspace)

    def create(root):
        first, second = request["branches"]
        result = workspace(
            "save_copy", write=True, **(request | {"branches": [first | {"new_part_number": root}, second]})
        )
        return root, result

    with ThreadPoolExecutor(max_workers=2) as pool:
        attempts = dict(pool.map(create, ("ROOT-A", "ROOT-B")))
    assert sorted(response[0] for response in attempts.values()) == [200, 409]
    saved = ok(workspace("assembly_copies"))
    assert saved["total"] == 1
    winner = saved["rows"][0]["root_part_number"]
    (loser,) = attempts.keys() - {winner}
    assert attempts[loser][1] == {"error": "bom_number_exists"}
    assert ok(workspace("copy_numbers", numbers=[loser, winner, "NEW-SUB"]))["conflicts"] == [winner, "NEW-SUB"]


def test_copy_preserves_stock_unit_spelling_and_distinguishes_missing_comment_capture_from_no_comments(tmp_path):
    from book_builder.service.assembly_copy import copy_source
    from book_builder.service.bom_source import EngineeringSource
    from pilot_tests.test_engineering_bom import source
    from pilot_tests.test_service_policy import baseline

    root = tmp_path / "generations"
    root.mkdir()

    def captured(routing):
        generation = source(
            root,
            quantity=2,
            assemblies=("ROOT", "SUB"),
            stock_units={"ROOT": "Ea", "SUB": "SqFt", "LEAF": "Ft"},
            routing=routing,
        )
        with generation.open_reader() as (snapshot, _):
            reader = EngineeringSource(snapshot, generation.directory / "source" / "BOM.DBF")
            reader.select_policy(baseline())
            return copy_source(reader, "ROOT")

    legacy = captured(None)
    current = captured([])
    assert legacy["assemblies"][0]["comments"] is None
    parent = current["assemblies"][0]
    assert parent["comments"] == []
    assert current["source_fingerprint"] != legacy["source_fingerprint"]
    assert parent["unit"] == "Ea"
    assert [line["unit"] for line in parent["lines"]] == ["SqFt", "SqFt", "Ft"]
