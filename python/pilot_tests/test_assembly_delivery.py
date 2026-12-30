"""Send a signed assembly ECN to a local double. No file, enrollment or company is touched."""

# ruff: noqa: F811

from copy import deepcopy
from uuid import UUID, uuid4, uuid5

import pytest

from book_builder.service.bom_direct_transport import PracticeWriter
from book_builder.service.store import Forbidden
from pilot_tests.test_assembly_copy import copy_request, family, ok, synthetic_accounts  # noqa: F401
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


class PracticeDouble(PracticeWriter):
    def __init__(self):
        self.target_id = str(uuid4())
        self.online = True
        self.actions = []
        self.attempts = []
        self.committed = None
        self.mode = "pass"

    def copy_target(self):
        return self.target_id if self.online else None

    def run_copy(self, action, operation, parent, payload):
        assert self.online
        assert parent == "NEW-ROOT"
        assert payload["target_id"] == self.target_id
        assert "serial_number" not in payload
        self.actions.append(action)
        if action == "create_design_set":
            self.attempts.append((operation, deepcopy(payload)))
            if self.mode == "busy":
                return dict(status="busy")
            if self.mode == "crash_before":
                raise TimeoutError()
            assert not self.committed, "A second create was attempted"
            self.committed = {}
            for branch in payload["branches"]:
                number = branch["parent"]
                assert branch["expected"] == dict(kind="A", revision="", rows=[], header=None)
                state = deepcopy(branch["expected"] | branch["desired"])
                for i, row in enumerate(state["rows"]):
                    assert row["KEYID"] == ""
                    row["KEYID"] = uuid5(UUID(branch["branch_id"]), str(i)).hex.upper()
                state["new_master"] = branch["new_master"]
                self.committed[number] = state
            if self.mode == "lost":
                raise TimeoutError()
            return dict(status="applied")
        assert action == "recover_design_set"
        if self.mode in ("conflict", "recovery_required"):
            return dict(status=self.mode, code="native_state_changed")
        if not self.committed:
            return dict(status="observed", code="rolled_back")
        observed = deepcopy(self.committed)
        if self.mode == "mismatch":
            observed["NEW-SUB"]["rows"][0]["STAGEBIN"] = "MUTATED"
        if self.mode == "wrong_key":
            observed["NEW-SUB"]["rows"][0]["KEYID"] = "B" * 32
        if self.mode == "missing_child":
            del observed["NEW-SUB"]
        return dict(status="already_applied", observed=observed)


def review(workspace, request):
    saved = ok(workspace("save_copy", write=True, **request))

    def reopen():
        return ok(workspace("copy_detail", proposal_id=saved["proposal_id"]))

    record = reopen()["proposal"]
    review_fields = dict(
        proposal_id=saved["proposal_id"],
        content_hash=record["content_hash"],
        expected_revision=saved["revision"],
    )
    ok(workspace("submit_copy", write=True, reason="Use the alternate decal", **review_fields))
    review_fields["submission_id"] = reopen()["proposal"]["submission_id"]
    return reopen, review_fields


def send_fields(approval, writer, attempt=0):
    return approval | dict(target_id=writer.target_id, expected_attempt=attempt)


def test_copy_keeps_blank_source_unit_and_original_classification_flags(
    policies, workspace, operations, synthetic_accounts
):
    family(policies, deep=True, root_unit="")
    writer = PracticeDouble()
    operations.bom_editor.release_writer = writer
    reopen, approval = review(workspace, copy_request(workspace))
    ok(workspace("approve_copy", write=True, reason="Preserve captured source", **approval))
    assert reopen()["proposal"]["branches"][-1]["unit"] == ""
    saved = ok(workspace("release_copy", write=True, **send_fields(approval, writer)))
    assert saved["status"] == "verified"
    payload = writer.attempts[0][1]
    masters = {m["number"]: m for m in payload["masters"]}
    assert masters["COMP"]["kind"] == "A"
    assert masters["UJI99000001"]["unit"] == ""
    assert writer.committed["NEW-ROOT"]["new_master"]["unit"] == ""
    assert [(r["PARTNO"], r["PART_ASSY"]) for r in writer.committed["NEW-SUB"]["rows"]] == [
        ("LABEL-ES", "P"),
        ("COMP", "P"),
    ]


@pytest.mark.parametrize("mode", ["design", "serial"])
def test_copy_delivery_preserves_original_approval_and_recovers_without_reposting(
    policies, workspace, operations, mode, synthetic_accounts
):
    family(policies)
    writer = PracticeDouble()
    operations.bom_editor.release_writer = writer
    selected = copy_request(workspace, mode)
    reopen, approval = review(workspace, selected)
    fields = send_fields(approval, writer)
    assert reopen()["practice_target"] == writer.target_id
    assert workspace("release_copy", write=True, **fields)[0] == 409
    ok(workspace("approve_copy", write=True, reason="Reviewed", **approval))
    before = reopen()["proposal"]
    assert not writer.actions and not before.get("delivery")
    assert workspace("verify_copy", write=True, **fields)[0] == 409
    with pytest.raises(Forbidden):
        workspace("release_copy", write=True, sid=OPERATOR.sid, **fields)
    for alteration in (
        dict(content_hash="0" * 64),
        dict(target_id=str(uuid4())),
        dict(expected_revision=2),
        dict(submission_id=str(uuid4())),
        dict(expected_attempt=1),
    ):
        assert workspace("release_copy", write=True, **(fields | alteration))[0] == 409
    assert not writer.actions
    writer.mode = "lost"
    key = str(uuid4())
    result = ok(workspace("release_copy", write=True, key=key, **fields))
    assert result["status"] == "not_confirmed"
    assert result["parents"] == ["NEW-SUB", "NEW-ROOT"]
    assert result["proposal_id"] == before["proposal_id"]
    assert reopen()["proposal"]["delivery"]["status"] == "not_confirmed"
    assert len(writer.attempts) == 1
    operation, body = writer.attempts[0]
    assert result["operation_id"] == str(operation)
    assert body["submission_id"] == before["submission_id"]
    assert body["content_hash"] == before["content_hash"]
    sub, root = body["branches"]
    assert sub["source"] == "SUB" and root["source"] == "UJI99000001"
    assert sub["desired"]["rows"][0]["PARTNO"] == "LABEL-ES"
    assert sub["desired"]["rows"][0]["QTY"] == "-2.2500"
    assert sub["desired"]["rows"][0]["ALTPART1"] == "LEAF"
    assert sub["desired"]["header"][19] == "Final step"
    assert [row["PARTNO"] for row in root["desired"]["rows"]] == ["SUB", "NEW-SUB", "COMP"]
    assert body["sources"][0]["number"] in {"SUB", "UJI99000001"}
    assert any(m["number"] == "LABEL-ES" for m in body["masters"])
    assert workspace("release_copy", write=True, key=key, **(fields | {"expected_attempt": 1}))[0] == 409
    writer.mode = "mismatch"
    verify = send_fields(approval, writer, 1)
    assert ok(workspace("verify_copy", write=True, **verify))["status"] == "readback_mismatch"
    for writer.mode in ("missing_child", "wrong_key"):
        assert ok(workspace("verify_copy", write=True, **verify))["status"] == "readback_mismatch"
    writer.online = False
    assert not reopen().get("practice_target")
    assert workspace("verify_copy", write=True, **verify)[0] == 409
    writer.online = True
    writer.mode = "pass"
    recovered = ok(workspace("verify_copy", write=True, **verify))
    assert recovered["operation_id"] == result["operation_id"]
    assert recovered["status"] == "verified"
    after = reopen()["proposal"]
    assert after["delivery"]["status"] == "verified"
    assert after["serial_link"] == before["serial_link"]
    assert after["branches"] == before["branches"] and after["content_hash"] == before["content_hash"]
    assert ok(workspace("release_copy", write=True, key=key, **fields))["status"] == "verified"
    assert len(writer.attempts) == 1


def test_old_helper_and_production_only_allow_approval(policies, workspace, operations, synthetic_accounts):
    family(policies)
    reopen, approval = review(workspace, copy_request(workspace))
    ok(workspace("approve_copy", write=True, reason="Reviewed", **approval))
    fields = send_fields(approval, PracticeDouble())

    class Production:
        def for_parent(self, *_):
            raise AssertionError("Assembly copies must never open a production enrollment")

        def copy_target(self):
            raise AssertionError("No practice operations on another kind of writer")

    for target in (None, Production()):
        operations.bom_editor.release_writer = target
        assert not reopen().get("practice_target")
        assert workspace("release_copy", write=True, **fields) == (409, {"error": "bom_release_unavailable"})


@pytest.mark.parametrize(
    ("native", "outcome", "reserved"),
    [("conflict", "conflict", False), ("recovery_required", "readback_mismatch", True)],
)
def test_lost_copy_reply_distinguishes_occupied_number_from_unresolved_write(
    policies, workspace, operations, synthetic_accounts, native, outcome, reserved
):
    from book_builder.service.bom_direct_release import has_unresolved

    family(policies)
    writer = PracticeDouble()
    operations.bom_editor.release_writer = writer
    reopen, approval = review(workspace, copy_request(workspace))
    ok(workspace("approve_copy", write=True, reason="Approved", **approval))
    writer.mode = "crash_before"
    assert ok(workspace("release_copy", write=True, **send_fields(approval, writer)))["status"] == "not_confirmed"
    writer.mode = native
    assert ok(workspace("verify_copy", write=True, **send_fields(approval, writer, 1)))["status"] == outcome
    assert reopen()["proposal"]["delivery"]["status"] == outcome
    assert writer.actions == ["create_design_set", "recover_design_set"]
    with operations.bom_editor.store.transaction() as db:
        for number in ("NEW-SUB", "NEW-ROOT"):
            assert has_unresolved(db, number) is reserved


def test_copy_rollback_requires_a_separate_explicit_attempt(policies, workspace, operations, synthetic_accounts):
    family(policies)
    writer = PracticeDouble()
    operations.bom_editor.release_writer = writer
    reopen, approval = review(workspace, copy_request(workspace))
    ok(workspace("approve_copy", write=True, reason="Approved", **approval))
    initial = send_fields(approval, writer)
    writer.mode = "crash_before"
    key = str(uuid4())
    assert ok(workspace("release_copy", write=True, key=key, **initial))["status"] == "not_confirmed"
    second = send_fields(approval, writer, 1)
    assert workspace("release_copy", write=True, **second)[0] == 409
    assert ok(workspace("verify_copy", write=True, **second))["status"] == "rolled_back"
    writer.mode = "pass"
    assert ok(workspace("release_copy", write=True, key=key, **initial))["status"] == "rolled_back"
    assert workspace("release_copy", write=True, **initial)[0] == 409
    assert len(writer.attempts) == 1
    result = ok(workspace("release_copy", write=True, **second))
    assert result["status"] == "verified"
    assert writer.actions == ["create_design_set", "recover_design_set", "create_design_set", "recover_design_set"]
    assert len(writer.attempts) == 2 and writer.attempts[0] == writer.attempts[1]
    assert reopen()["proposal"]["delivery"]["attempt"] == 2


def test_copy_release_revalidates_hidden_source_before_queueing(policies, workspace, operations, synthetic_accounts):
    family(policies)
    writer = PracticeDouble()
    operations.bom_editor.release_writer = writer
    reopen, approval = review(workspace, copy_request(workspace))
    ok(workspace("approve_copy", write=True, reason="Approved", **approval))
    family(policies, alternate="LABEL-ES")
    assert reopen()["source_changed"]
    assert workspace("release_copy", write=True, **send_fields(approval, writer))[0] == 409
    assert not writer.actions


def test_approval_binds_retained_and_replacement_masters(policies, workspace, operations, synthetic_accounts):
    family(policies, leaf_revision="B")
    writer = PracticeDouble()
    operations.bom_editor.release_writer = writer
    reopen, approval = review(workspace, copy_request(workspace))
    ok(workspace("approve_copy", write=True, reason="Approved", **approval))
    for master_change in (dict(leaf_revision="C"), dict(leaf_revision="B", label_model="ALT")):
        family(policies, **master_change)
        assert reopen()["source_changed"], master_change
        assert workspace("release_copy", write=True, **send_fields(approval, writer))[0] == 409
        assert not writer.actions
    family(policies, leaf_revision="B")
    assert not reopen()["source_changed"]
    assert ok(workspace("release_copy", write=True, **send_fields(approval, writer)))["status"] == "verified"


def test_unverified_copy_protects_all_numbers_and_matching_classifications(
    policies, workspace, operations, synthetic_accounts
):
    from book_builder.service.bom_direct_release import has_unresolved
    from book_builder.service.policy import Classification, ClassifyParts
    from pilot_tests.test_service_policy import ADMIN

    family(policies)
    writer = PracticeDouble()
    editor = operations.bom_editor
    editor.release_writer = writer
    request = copy_request(workspace)
    reopen, approval = review(workspace, request)
    ok(workspace("approve_copy", write=True, reason="Approved", **approval))
    writer.mode = "lost"
    assert ok(workspace("release_copy", write=True, **send_fields(approval, writer)))["status"] == "not_confirmed"
    # A new capture can see the committed child while the service still needs
    # to check the root. It must not open an editing path around the reservation.
    family(policies, taken="NEW-SUB")
    part = ok(workspace("part_detail", part_number="NEW-SUB"))
    edit = dict(
        mode="edit",
        part_number="NEW-SUB",
        source_fingerprint=part["source_fingerprint"],
        fields=part["current"] | {"location": "QA"},
    )
    policy = policies[0]
    verify = send_fields(approval, writer, 1)
    for status in ("not_confirmed", "readback_mismatch"):
        assert reopen()["proposal"]["delivery"]["status"] == status
        assert workspace("save_part", write=True, **edit)[0] == 409
        for number in ("NEW-SUB", "NEW-ROOT"):
            with editor.store.transaction() as db:
                assert has_unresolved(db, number)
                assert has_unresolved(db, number, include_part=False)
                assert not has_unresolved(db, "SUB")
            cmd = ClassifyParts(
                command_id=uuid4(),
                expected_revision=1,
                parts=(Classification(part_number=number, ticket_type="FAB"),),
            )
            assert policy.classify(ADMIN, cmd).reason == "part_type_in_use"
        if status == "not_confirmed":
            writer.mode = "mismatch"
            assert ok(workspace("verify_copy", write=True, **verify))["status"] == "readback_mismatch"
    writer.mode = "pass"
    assert ok(workspace("verify_copy", write=True, **verify))["status"] == "verified"
    with editor.store.transaction() as db:
        assert not any(has_unresolved(db, n) for n in ("NEW-SUB", "NEW-ROOT"))
        values = policy._read_values(db, editor.store.state(db)["policy_revision"])
        assigned = {p.part_number: p.ticket_type for p in values.overrides}
        assert assigned["NEW-SUB"] == "FAB" and "NEW-ROOT" not in assigned


def test_pending_delivery_reserves_types_and_is_visible_to_a_second_approver(
    policies, workspace, operations, synthetic_accounts
):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    from book_builder.service.policy import Classification, ClassifyParts
    from pilot_tests.test_service_policy import ADMIN

    started, complete = Event(), Event()

    class SlowPractice(PracticeDouble):
        def run_copy(self, action, *args):
            if action == "create_design_set":
                started.set()
                assert complete.wait(25)
            return super().run_copy(action, *args)

    family(policies)
    policy, _, _, _ = policies
    writer = SlowPractice()
    operations.bom_editor.release_writer = writer
    request = copy_request(workspace)
    request["branches"][0]["part_type"] = "CNC Plasma"
    reopen, approval = review(workspace, request)
    ok(workspace("approve_copy", write=True, reason="Approved", **approval))
    fields = send_fields(approval, writer)
    key = str(uuid4())
    blocked = ClassifyParts(
        command_id=uuid4(),
        expected_revision=1,
        parts=(Classification(part_number="NEW-SUB", ticket_type="CNC Plasma"),),
    )
    with ThreadPoolExecutor(max_workers=1) as pool:
        sending = pool.submit(workspace, "release_copy", write=True, key=key, **fields)
        try:
            assert started.wait(15)
            assert ok(workspace("release_copy", write=True, key=key, **fields))["status"] == "not_confirmed"
            assert workspace("release_copy", write=True, **fields)[0] == 409
            assert workspace("verify_copy", write=True, **send_fields(approval, writer, 1))[0] == 409
            assert policy.classify(ADMIN, blocked).reason == "part_type_in_use"
            assert reopen()["proposal"]["delivery"]["status"] == "not_confirmed"
            assert ok(workspace("ecn_queue", stage="approved"))["total"] == 1
        finally:
            complete.set()
        result = ok(sending.result(timeout=15))
    assert result["status"] == "verified"
    assert len(writer.attempts) == 1
    for kind in ("all", "copy"):
        assert ok(workspace("ecn_queue", kind=kind, stage="approved"))["total"] == 0
        page = ok(workspace("ecn_queue", kind=kind, stage="verified"))
        assert page["total"] == page["verified_count"] == 1
        assert page["rows"][0]["proposal_id"] == fields["proposal_id"]
        assert page["rows"][0]["verified_at"] == reopen()["proposal"]["delivery"]["recorded_at"]
    with operations.bom_editor.store.transaction() as db:
        state = operations.bom_editor.store.state(db)
        values = policy._read_values(db, state["policy_revision"])
        assignments = {p.part_number: p.ticket_type for p in values.overrides}
        assert assignments["NEW-SUB"] == "FAB" and assignments["NEW-ROOT"] == "CNC Plasma"
        assert state["policy_revision"] == 3
    assert (
        policy.classify(ADMIN, blocked.model_copy(update={"command_id": uuid4(), "expected_revision": 3})).status
        == "applied"
    )


def test_recovery_stays_bound_to_the_first_target_and_sealed_payload_after_refresh(
    policies, workspace, operations, synthetic_accounts
):
    family(policies)
    writer = PracticeDouble()
    operations.bom_editor.release_writer = writer
    reopen, approval = review(workspace, copy_request(workspace))
    ok(workspace("approve_copy", write=True, reason="Approved", **approval))
    writer.mode = "lost"
    assert ok(workspace("release_copy", write=True, **send_fields(approval, writer)))["status"] == "not_confirmed"
    original = writer.target_id
    writer.target_id = str(uuid4())
    assert not reopen().get("practice_target")
    assert workspace("verify_copy", write=True, **send_fields(approval, writer, 1))[0] == 409
    writer.target_id = original
    family(policies, alternate="LABEL-ES")
    assert reopen()["source_changed"]
    writer.mode = "pass"
    assert ok(workspace("verify_copy", write=True, **send_fields(approval, writer, 1)))["status"] == "verified"
    assert writer.actions == ["create_design_set", "recover_design_set"]


def test_user_with_release_but_no_classification_right_cannot_send_a_typed_copy(
    policies, workspace, operations, synthetic_accounts
):
    family(policies)
    _, _, _, owner = policies
    writer = PracticeDouble()
    operations.bom_editor.release_writer = writer
    reopen, approval = review(workspace, copy_request(workspace))
    ok(workspace("approve_copy", write=True, reason="Approved", **approval))
    owner.execute(
        "UPDATE companion_service.principals SET release_boms=true,assign_part_types=false WHERE sid=%s",
        (OPERATOR.sid,),
    )
    assert not ok(workspace("copy_detail", sid=OPERATOR.sid, proposal_id=approval["proposal_id"])).get(
        "practice_target"
    )
    with pytest.raises(Forbidden):
        workspace("release_copy", write=True, sid=OPERATOR.sid, **send_fields(approval, writer))
    assert reopen()["practice_target"] == writer.target_id and not writer.actions


def test_release_only_user_can_approve_send_and_verify_untyped_copy(
    policies, workspace, operations, synthetic_accounts
):
    family(policies)
    writer = PracticeDouble()
    operations.bom_editor.release_writer = writer
    request = copy_request(workspace)
    for branch in request["branches"]:
        branch.pop("part_type", None)
    _, approval = review(workspace, request)
    policies[3].execute(
        "UPDATE companion_service.principals SET release_boms=true,assign_part_types=false WHERE sid=%s",
        (OPERATOR.sid,),
    )
    assert (
        ok(workspace("copy_detail", sid=OPERATOR.sid, proposal_id=approval["proposal_id"]))["practice_target"]
        == writer.target_id
    )
    ok(workspace("approve_copy", write=True, sid=OPERATOR.sid, reason="Approved", **approval))
    writer.mode = "lost"
    opts = dict(write=True, sid=OPERATOR.sid)
    assert ok(workspace("release_copy", **opts, **send_fields(approval, writer)))["status"] == "not_confirmed"
    writer.mode = "pass"
    assert ok(workspace("verify_copy", **opts, **send_fields(approval, writer, 1)))["status"] == "verified"
    assert len(writer.attempts) == 1
