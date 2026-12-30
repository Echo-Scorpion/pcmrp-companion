"""Authenticated Engineering ECNs over an isolated database and a journaled native double."""

# ruff: noqa: F811
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, component, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def result(call):
    status, body = call
    assert status == 200, body
    return body["result"]


def test_part_draft_ecns_and_exact_recovery(workspace, policies, operations, engineering):
    publish(policies, quantity=2)
    number = "QA-NEW"
    key = str(uuid4())
    cmd = dict(
        part_number=number, mode="create", fields={"description": "Spare lever", "location": "A-2", "part_type": "FAB"}
    )
    saved = result(workspace("save_part", write=True, key=key, **cmd))
    assert result(workspace("save_part", write=True, key=key, **cmd)) == saved
    assert workspace("save_part", write=True, key=key, **(cmd | {"fields": {"description": "different"}}))[0] == 409
    assert workspace("save_part", write=True, **cmd)[0] == 409
    with pytest.raises(Rejected):
        workspace(
            "save_part", write=True, **(cmd | {"part_number": "EDGE", "fields": cmd["fields"] | {"unit": "1234567"}})
        )
    for invalid in ({"location": "x\n"}, {"description": "bad🙂"}):
        assert (
            workspace("save_part", write=True, **(cmd | {"part_number": "EDGE", "fields": cmd["fields"] | invalid}))[0]
            == 400
        )
    assert workspace("create_bom", write=True, new_part_number=number, description="Conflict")[0] == 409
    assert result(workspace("part_detail", part_number=number))["current"] is None
    assert result(workspace("part_ecns", stage="preliminary", query="Spare"))["rows"][0]["proposed"]["unit"] == "EA"

    # A saved component is available only to this Preliminary, never to planning or native release.
    parent = detail(engineering, "SUB")
    line = component(number, 0.095)
    assert engineering("save", change(parent, lines=[line]))[0] == 400
    assert engineering("open", {"parent_part_number": number})[0] == 404
    link = {"kind": "part", "proposal_id": saved["proposal_id"]}
    request = change(parent, lines=[line], component_requests={number: link})
    assert engineering("save", request)[0] == 200

    def dependency():
        return detail(engineering, "SUB")["draft"]["lines"][0]

    assert dependency()["component_request"] == link
    assert dependency()["component_requirement"] == "approval"
    assert dependency()["part_category"] == "FAB" and dependency()["part_kind"] == "P"
    assert dependency()["unit"] == "EA" and dependency()["quantity"] == 0.095
    parent_stage = dict(
        parent_part_number="SUB",
        source_revision=parent["source_revision"],
        expected_revision=1,
        source_fingerprint=parent["source_fingerprint"],
        effective_date="2026-12-01",
        reason="Fit lever",
    )
    assert workspace("submit", write=True, **parent_stage) == (409, {"error": "invalid_bom_component"})
    assert not result(workspace("part_detail", part_number=number))["has_bom_draft"]
    stage = dict(part_number=number, proposal_id=saved["proposal_id"], expected_revision=1, reason="Add spare")
    assert workspace("release_part", write=True, **stage)[0] == 409
    assert result(workspace("submit_part", write=True, **stage))["status"] == "submitted"
    assert workspace("approve_part", write=True, **(stage | {"proposal_id": str(uuid4())}))[0] == 409
    with pytest.raises(Forbidden):
        workspace("approve_part", write=True, sid=OPERATOR.sid, **stage)
    assert result(workspace("approve_part", write=True, **stage))["proposal_id"] == saved["proposal_id"]
    assert workspace("release_part", write=True, **stage)[0] == 409
    assert result(workspace("part_ecns", stage="approved"))["rows"][0]["submitted_by"]

    class Master:
        target_id = str(uuid4())
        label = "fixture"
        calls = []
        writes = 0

        def for_master(self, part_number, *, creating):
            assert part_number == number and creating
            with operations.bom_editor.store.transaction(write=True) as probe:
                probe.execute("SELECT singleton FROM companion_service.state WHERE singleton FOR UPDATE NOWAIT")
            return self

        def run(self, action, operation, part_number, *, expected=None, desired=None):
            self.calls.append(action)
            if action == "inspect_master":
                return {"status": "observed", "observed": self.actual}
            if action == "recover_master":
                return {"status": "already_applied"}
            assert action == "apply_master" and expected is None
            self.actual = desired
            self.writes += 1
            raise TimeoutError()

    writer = Master()
    operations.bom_editor.release_writer = writer
    assert result(workspace("part_detail", part_number=number))["release_available"]
    send = str(uuid4())
    assert result(workspace("release_part", write=True, key=send, **stage))["status"] == "not_confirmed"
    from book_builder.service.policy import Classification, ClassifyParts
    from pilot_tests.test_service_policy import ADMIN

    competing = ClassifyParts(
        command_id=uuid4(), expected_revision=1, parts=(Classification(part_number=number, ticket_type="CNC Plasma"),)
    )
    assert policies[0].classify(ADMIN, competing).reason == "part_type_in_use"
    compare = result(workspace("part_detail", part_number=number))
    assert workspace("return_part", write=True, **stage, source_fingerprint=compare["source_fingerprint"])[0] == 409
    released = result(workspace("release_part", write=True, key=send, **stage))
    assert released["status"] == "verified" and released["proposal_id"] == saved["proposal_id"]
    assert result(workspace("release_part", write=True, **stage)) == released
    assert writer.writes == 1 and writer.calls == ["apply_master", "recover_master", "inspect_master"]
    history = result(workspace("part_detail", part_number=number, proposal_id=saved["proposal_id"]))["draft"]
    assert history["verified_at"] and history["approved_by"] and history["operation_id"] == released["operation_id"]
    assert result(workspace("part_ecns", stage="approved"))["total"] == 0
    official_policy = (
        policies[3]
        .execute("SELECT payload FROM companion_service.policy_versions ORDER BY revision DESC LIMIT 1")
        .fetchone()[0]
    )
    assert next(v for v in official_policy["overrides"] if v["part_number"] == number)["ticket_type"] == "FAB"
    assert result(workspace("part_ecns", stage="verified"))["total"] == 1

    assert dependency()["component_requirement"] == "capture"
    assert workspace("submit", write=True, **parent_stage)[0] == 409
    master = {"PARTNO": number, "DESCRIPT": "Spare lever", "PART_ASSY": "P", "UNIT": "EA", "POUNIT": "EA", "PORATIO": 1}
    publish(policies, quantity=2, extra_parts=[master | {"UNIT": "FT"}])
    assert dependency()["component_requirement"] == "changed"
    assert workspace("submit", write=True, **parent_stage)[0] == 409
    publish(policies, quantity=2, extra_parts=[master])
    assert not dependency().get("component_requirement")
    assert result(workspace("submit", write=True, **parent_stage))["status"] == "submitted"
    publish(policies, quantity=2, extra_parts=[master | {"DESCRIPT": "Other"}])
    assert workspace("approve", write=True, **parent_stage)[0] == 409
    publish(policies, quantity=2, extra_parts=[master])
    assert result(workspace("approve", write=True, **parent_stage))["status"] == "approved"


def test_component_link_requires_its_own_ecn_and_respects_existing_usage_confirmation(engineering, workspace, policies):
    publish(policies, quantity=2)
    number = "PLATE-NEW"
    fields = {"description": "Steel plate", "unit": "EA"}
    cmd = dict(part_number=number, mode="create", fields=fields)
    saved = result(workspace("save_part", write=True, **cmd))
    parent = detail(engineering, "ROOT")
    replacement = change(parent)
    row = replacement["lines"][0]
    row.update(part_number=number, quantity=0.095)
    link = {"kind": "part", "proposal_id": saved["proposal_id"]}
    replacement["component_requests"] = {number: link}
    assert engineering("save", replacement) == (400, {"error": "bom_unit_confirmation"})
    replacement["unit_confirmations"] = {row["line_id"]: {"from_unit": "FT", "to_unit": "EA", "quantity": 0.095}}
    for invalid in ({"kind": "bom"}, dict(link, proposal_id=str(uuid4()))):
        assert engineering("save", replacement | {"component_requests": {number: invalid}})[0] in (400, 409)
    assert engineering("save", replacement)[0] == 200
    assert detail(engineering, "ROOT")["draft"]["lines"][1]["part_number"] == "SUB"
    result(
        workspace(
            "duplicate",
            write=True,
            parent_part_number="ROOT",
            source_revision=parent["source_revision"],
            source_fingerprint=parent["source_fingerprint"],
            expected_revision=1,
            new_part_number="QA-COPY",
            description="Independent copy",
        )
    )
    linked = detail(engineering, "QA-COPY")["draft"]["lines"][0]
    assert linked["component_request"] == link
    assert linked["component_requirement"] == "approval"
    result(workspace("save_part", write=True, **(cmd | {"expected_revision": 1, "fields": fields | {"unit": "FT"}})))
    stale = detail(engineering, "ROOT")
    assert stale["draft"]["lines"][0]["component_requirement"] == "changed"
    assert engineering("save", change(stale))[0] == 409
    assert engineering("save", change(stale, lines=[component("COMP")]))[0] == 200


def test_new_component_boms_do_not_bypass_their_own_review(engineering, workspace, policies):
    publish(policies, quantity=2)
    result(workspace("create_bom", write=True, new_part_number="NEW-BOM", description="Joint", unit="EA"))
    sub = detail(engineering, "SUB")
    result(
        workspace(
            "create_bom",
            write=True,
            new_part_number="SUB",
            description=sub["description"],
            unit=sub["unit"],
            existing_source_fingerprint=result(workspace("part_detail", part_number="SUB"))["source_fingerprint"],
        )
    )
    parent = detail(engineering, "LEAF")
    lines = [component("NEW-BOM"), component("SUB")]
    refs = {line["part_number"]: {"kind": "bom"} for line in lines}
    request = change(parent, lines=lines, component_requests=refs)
    assert engineering("save", request)[0] == 200
    current = detail(engineering, "LEAF")
    assert all(row.get("component_requirement") == "approval" for row in current["draft"]["lines"])
    assert (
        workspace(
            "submit",
            write=True,
            parent_part_number="LEAF",
            source_revision=parent["source_revision"],
            source_fingerprint=parent["source_fingerprint"],
            expected_revision=1,
            effective_date="2026-12-01",
            reason="Use joint",
        )[0]
        == 409
    )
    # Existing graph guard still applies when an engineer edits a new subassembly.
    joint = detail(engineering, "NEW-BOM")
    assert engineering("save", change(joint, lines=[component("LEAF")])) == (400, {"error": "recursive_bom"})


def test_duplicate_and_edit_use_captured_source_and_governed_fields(workspace, policies):
    publish(policies, quantity=2)
    src = result(workspace("part_detail", part_number="ROOT"))
    fields = src["current"]
    clone = dict(
        part_number="QA-COPIED",
        mode="duplicate",
        source_part_number="ROOT",
        source_fingerprint=src["source_fingerprint"],
        fields=fields | {"description": "Variant", "part_type": ""},
    )
    assert workspace("save_part", write=True, **(clone | {"source_fingerprint": "0" * 64}))[0] == 409
    assert result(workspace("save_part", write=True, **clone))["status"] == "preliminary"
    assert workspace("save_part", write=True, **(clone | {"part_number": "LEAF"}))[0] == 409
    edit = dict(part_number="ROOT", mode="edit", source_fingerprint=src["source_fingerprint"], fields=fields)
    assert workspace("save_part", write=True, **edit)[0] == 400
    assert workspace("save_part", write=True, **(edit | {"fields": fields | {"part_type": "BOGUS"}}))[0] == 400
    with pytest.raises(Forbidden):
        workspace("save_part", write=True, sid=OPERATOR.sid, **(edit | {"fields": fields | {"location": "B"}}))
    one = result(workspace("save_part", write=True, **(edit | {"fields": fields | {"location": "B"}})))
    two = result(
        workspace("save_part", write=True, **(edit | {"expected_revision": 1, "fields": fields | {"location": "C"}}))
    )
    assert one["proposal_id"] != two["proposal_id"]
    assert (
        result(workspace("part_detail", part_number="ROOT", proposal_id=one["proposal_id"]))["draft"]["proposed"][
            "location"
        ]
        == "B"
    )
    assert result(workspace("part_detail", part_number="ROOT"))["current"] == fields
    assert result(workspace("part_ecns", stage="preliminary"))["total"] == 2
    assert result(workspace("history", parent_part_number="ROOT", source_revision="R1"))["total"] == 0


def test_blank_bom_reserves_number_and_requires_first_component(engineering, policies, workspace):
    publish(policies, quantity=2)
    command = dict(new_part_number="QA-ASSEMBLY", description="Frame assembly", unit="EA")
    assert result(workspace("create_bom", write=True, **command))["revision"] == 1
    assert workspace("create_bom", write=True, **command)[0] == 409
    assert (
        workspace("save_part", write=True, part_number="QA-ASSEMBLY", mode="create", fields={"description": "Part"})[0]
        == 409
    )
    initial = detail(engineering, "QA-ASSEMBLY")
    assert initial["new_design"] and initial["part_kind"] == "A" and initial["draft"]["lines"] == []
    stage = dict(
        parent_part_number="QA-ASSEMBLY",
        source_revision="",
        expected_revision=1,
        source_fingerprint=initial["source_fingerprint"],
        effective_date="2025-01-01",
        reason="New assembly",
    )
    assert workspace("submit", write=True, **stage)[0] == 409
    assert engineering("save", change(initial, lines=[component("COMP")]))[0] == 200
    assert result(workspace("submit", write=True, **(stage | {"expected_revision": 2})))["status"] == "submitted"


def test_new_bom_releases_assembly_and_publishes_its_type_after_readback(engineering, policies, workspace, operations):
    from copy import deepcopy

    from pilot_tests.test_bom_direct_release import NativeDouble, stage

    stage(engineering, workspace, policies, assemblies=("SUB",))
    number = "FIRST-BOM"
    result(
        workspace("create_bom", write=True, new_part_number=number, description="Test jig", unit="EA", part_type="FAB")
    )
    design = detail(engineering, number)
    assert design["part_category"] == "FAB"
    assert engineering("save", change(design, lines=[component("COMP", 2.25)]))[0] == 200
    request = dict(
        parent_part_number=number,
        source_revision="",
        expected_revision=2,
        source_fingerprint=design["source_fingerprint"],
        effective_date="2025-01-01",
        reason="First bill",
    )
    result(workspace("submit", write=True, **request))
    result(workspace("approve", write=True, **request))

    class Writer(NativeDouble):
        def run(self, action, operation, parent, **payload):
            assert parent == number
            if action == "inspect_design":
                return dict(status="observed", observed=self.observed)
            assert action == "apply" and payload["expected"]["rows"] == []
            assert payload["new_master"] == {"description": "Test jig", "unit": "EA"}
            assert [row["QTY"] for row in payload["desired"]["rows"]] == ["2.2500"]
            self.observed = deepcopy(payload["expected"] | payload["desired"] | {"new_master": payload["new_master"]})
            self.observed["rows"][0]["KEYID"] = uuid4().hex
            return {"status": "applied"}

    owner = policies[3]

    def types():
        payload = owner.execute(
            "SELECT payload FROM companion_service.policy_versions ORDER BY revision DESC LIMIT 1"
        ).fetchone()[0]
        return {r["part_number"]: r["ticket_type"] for r in payload["overrides"]}

    assert number not in types()
    operations.bom_editor.release_writer = Writer()
    assert result(workspace("release", write=True, **request))["status"] == "verified"
    assert types()[number] == "FAB"


def test_return_requires_exact_review_and_preserves_concurrent_official_field(workspace, policies):
    from book_builder.service.policy import Classification, ClassifyParts
    from pilot_tests.test_service_policy import ADMIN

    publish(policies, quantity=2)
    source = result(workspace("part_detail", part_number="ROOT"))
    proposed = source["current"] | {"part_type": "FAB", "location": "FIRST"}
    saved = result(
        workspace(
            "save_part",
            write=True,
            part_number="ROOT",
            mode="edit",
            fields=proposed,
            source_fingerprint=source["source_fingerprint"],
        )
    )
    review = dict(part_number="ROOT", expected_revision=1, proposal_id=saved["proposal_id"], reason="Move to new shelf")
    result(workspace("submit_part", write=True, **review))
    assert (
        policies[0]
        .classify(
            ADMIN,
            ClassifyParts(
                command_id=uuid4(),
                expected_revision=1,
                parts=(Classification(part_number="ROOT", ticket_type="CNC Plasma"),),
            ),
        )
        .status
        == "applied"
    )
    fresh = result(workspace("part_detail", part_number="ROOT"))
    assert fresh["current"]["part_type"] == "CNC Plasma"
    assert workspace("approve_part", write=True, **review)[0] == 409
    assert workspace("return_part", write=True, **review, source_fingerprint=source["source_fingerprint"])[0] == 409
    returned = result(workspace("return_part", write=True, **review, source_fingerprint=fresh["source_fingerprint"]))
    assert returned["revision"] == 2 and returned["proposal_id"] != saved["proposal_id"]
    assert any("part type" in w for w in returned["warnings"])
    draft = result(workspace("part_detail", part_number="ROOT"))["draft"]
    assert draft["before"]["part_type"] == draft["proposed"]["part_type"] == "CNC Plasma"
    assert draft["proposed"]["location"] == "FIRST" and draft["status"] == "preliminary"
    old = result(workspace("part_detail", part_number="ROOT", proposal_id=saved["proposal_id"]))["draft"]
    assert old["status"] == "returned" and old["proposed"] == proposed
    assert not result(workspace("part_ecns", stage="submitted"))["rows"]
    assert workspace("return_part", write=True, **review, source_fingerprint=fresh["source_fingerprint"])[0] == 409
    result(
        workspace(
            "submit_part",
            write=True,
            part_number="ROOT",
            expected_revision=2,
            reason="Revised shelf",
            proposal_id=draft["proposal_id"],
        )
    )


def test_concurrent_creates_reserve_one_identity(workspace, policies):
    from concurrent.futures import ThreadPoolExecutor

    publish(policies, quantity=2)

    def make(i):
        return workspace(
            "save_part", write=True, part_number="ECN-RACE", mode="create", fields={"description": f"Design {i}"}
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(make, range(2)))
    assert sorted(r[0] for r in results) == [200, 409]
    assert result(workspace("part_ecns", stage="preliminary"))["total"] == 1


def test_return_occupied_new_number_keeps_official_part_and_reopens_at_an_unused_number(workspace, policies):
    from book_builder.service.part_ecn_values import PartDetailResult

    initial = result(workspace("part_detail", part_number="COMP"))
    assert PartDetailResult.model_validate(initial).current.description == ""
    assert result(workspace("part_detail", part_number="LEAF"))["current"] is None
    new = result(
        workspace("save_part", write=True, part_number="LEAF", mode="create", fields={"description": "Designed lever"})
    )
    review = dict(part_number="LEAF", expected_revision=1, proposal_id=new["proposal_id"], reason="Check number")
    publish(policies, quantity=2)
    assert result(workspace("submit_part", write=True, **review))["warnings"]
    latest = result(workspace("part_detail", part_number="LEAF"))
    assert latest["current"]["description"] == "LEAF"
    assert not latest["release_available"] and "source has changed" in latest["release_notice"]
    returning = dict(**review, source_fingerprint=latest["source_fingerprint"])
    assert workspace("return_part", write=True, **returning)[0] == 409
    assert workspace("return_part", write=True, replacement_part_number="ROOT", **returning)[0] == 409
    opened = result(workspace("return_part", write=True, replacement_part_number="QA-LEVER", **returning))
    assert opened["parents"] == ["QA-LEVER"] and opened["revision"] == 1
    preserved = result(workspace("part_detail", part_number="LEAF"))
    assert preserved["current"] == latest["current"] and preserved["draft"]["status"] == "returned"
    assert (
        result(workspace("part_detail", part_number="QA-LEVER"))["draft"]["proposed"]["description"] == "Designed lever"
    )


@pytest.mark.parametrize(("kind", "legacy_unit"), [("P", True), ("P", False), ("A", False)])
def test_existing_parent_first_bom_guarded_release(
    kind, legacy_unit, engineering, policies, workspace, operations, monkeypatch
):
    from copy import deepcopy

    from pilot_tests.test_bom_direct_release import NativeDouble, stage

    number = "LEAF"
    stage(engineering, workspace, policies, assemblies=("SUB", number) if kind == "A" else ("SUB",))
    observed = result(workspace("part_detail", part_number=number))
    assert not observed["has_bom"] and not observed["has_bom_draft"]
    before = observed["current"]
    assert before["part_kind"] == kind
    create = dict(
        new_part_number=number,
        description=before["description"],
        unit=before["unit"],
        part_type="FAB",
        existing_source_fingerprint=observed["source_fingerprint"],
    )
    assert workspace("create_bom", write=True, **(create | {"existing_source_fingerprint": "9" * 64}))[0] == 409
    assert workspace("create_bom", write=True, **(create | {"unit": "BAD"}))[0] == 409
    result(workspace("create_bom", write=True, **create))
    assert workspace("create_bom", write=True, **create)[0] == 409
    reopened = result(workspace("part_detail", part_number=number))
    assert reopened["has_bom_draft"] and not reopened["has_bom"] and reopened["current"] == before
    blank = detail(engineering, number)
    request = dict(
        parent_part_number=number,
        source_revision=blank["source_revision"],
        expected_revision=1,
        source_fingerprint=blank["source_fingerprint"],
        effective_date="2025-01-01",
        reason="First BOM",
    )
    assert workspace("submit", write=True, **request)[0] == 409
    assert engineering("save", change(blank, lines=[component("COMP", 3)]))[0] == 200
    request["expected_revision"] = 2
    result(workspace("submit", write=True, **request))
    review = result(
        workspace("review_detail", parent_part_number=number, source_revision=blank["source_revision"], revision=2)
    )
    assert review["before_part_kind"] == ("P" if kind == "P" else None)
    assert review["after_part_kind"] == ("A" if kind == "P" else None)
    assert review["before_part_type"] == before["part_type"] and review["after_part_type"] == "FAB"
    result(workspace("approve", write=True, **request))

    editor = operations.bom_editor
    monkeypatch.setattr(
        type(editor._reader), "normalized_master_units", {number: before["unit"]} if legacy_unit else {}
    )
    native_master = dict(kind=kind, unit=before["unit"], description=before["description"], location=before["location"])
    if legacy_unit:
        native_master["unit"] = native_master["unit"].lower()

    class Writer(NativeDouble):
        def run(self, action, operation, parent, **payload):
            assert parent == number
            self.calls.append(action)
            if action == "inspect_master":
                return dict(status="observed", observed=self.master.copy())
            if action == "inspect":
                return dict(status="observed", observed=self.observed)
            if action == "recover":
                assert payload["convert_master"] == native_master
                return dict(status="already_applied")
            assert action == "apply" and payload["expected"]["rows"] == []
            assert "new_master" not in payload
            if kind == "P":
                assert payload["convert_master"] == self.master == native_master
                self.master = self.master | {"kind": "A"}
            else:
                assert "convert_master" not in payload
            self.observed = deepcopy(payload["expected"] | payload["desired"] | {"kind": "A"})
            self.observed["rows"][0]["KEYID"] = uuid4().hex
            if kind == "P":
                raise TimeoutError("Lost native reply after commit")
            return dict(status="applied")

    writer = Writer()
    editor.release_writer = writer
    if kind == "P":
        writer.master = native_master | {"location": "MOVED"}
        assert workspace("release", write=True, **request) == (409, {"error": "stale_bom"})
        if not legacy_unit:
            writer.master = native_master | {"unit": native_master["unit"].lower()}
            assert workspace("release", write=True, **request) == (409, {"error": "stale_bom"})
        assert set(writer.calls) == {"inspect_master"}
        assert (
            not policies[-1]
            .execute(
                "SELECT 1 FROM companion_service.bom_workspace_events WHERE parent_part_number=%s AND action='release_queued'",
                (number,),
            )
            .fetchone()
        )
        writer.calls.clear()
        writer.master = native_master.copy()
        assert result(workspace("release", write=True, **request))["status"] == "not_confirmed"
    assert result(workspace("release", write=True, **request))["status"] == "verified"
    assert writer.calls == (
        ["inspect_master", "apply", "recover", "inspect", "inspect_master"] if kind == "P" else ["apply", "inspect"]
    )
    assert result(workspace("part_detail", part_number=number))["current"]["part_type"] == "FAB"


def test_stock_unit_and_assembly_status_are_reviewed_changes(workspace, policies):
    publish(policies, quantity=2, assemblies=("ROOT",))
    observed = result(workspace("part_detail", part_number="ROOT"))
    assert observed["has_bom"] and observed["current"]["part_kind"] == "A"
    fields = observed["current"] | {"part_kind": "P", "unit": "EA", "description": "Converted shop item"}
    draft = result(
        workspace(
            "save_part",
            write=True,
            mode="edit",
            part_number="ROOT",
            fields=fields,
            source_fingerprint=observed["source_fingerprint"],
        )
    )
    proposal = dict(
        part_number="ROOT", expected_revision=1, proposal_id=draft["proposal_id"], reason="Defer requirements"
    )
    result(workspace("submit_part", write=True, **proposal))
    result(workspace("approve_part", write=True, **proposal))
    review = result(workspace("part_detail", part_number="ROOT", proposal_id=draft["proposal_id"]))
    assert review["current"] == observed["current"] and review["draft"]["proposed"] == fields
