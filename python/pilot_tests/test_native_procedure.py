"""Run the real Rust integration client against the signed synthetic service."""

import base64
import os

import pytest

from pilot_tests.native_integration import native_client
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_procedure_tracking import proposal
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_rules import picture
from pilot_tests.test_sop_service import review
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_trusted_integrations import sample

pytestmark = pytest.mark.skipif(
    not os.environ.get("PCMRP_TEST_PILOT_CLIENT"), reason="Set PCMRP_TEST_PILOT_CLIENT to the Rust library test binary"
)


def test_native_draft_requires_review_and_recovers_the_same_signed_receipt(lean, operations, admitted, signing_key):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    draft = sample("procedure") | {"approvers": [OTHER]}
    key = draft["procedure_id"]
    with native_client(operations, admitted, signing_key) as client:
        prepared = client.prepare({"action": "procedure", "fields": draft}, initial=True)
        assert prepared["change"]["fields"]["title"] == draft["title"]
        assert not call("procedures", show="pending")[1]["items"]
        assert client.submit(lose_reply=True) == {"error": "Unconfirmed"}
        assert client.submit() == {"outcome": "draft", "revision": "1", "reference": key}
        assert not call("procedures", OPERATOR.sid, show="approved")[1]["items"]
        (pending,) = call("procedures", show="pending")[1]["items"]
        assert pending["revision"] == "1" and pending["status"] == "draft"
        enable("procedures", off=True)
        assert client.submit() == {"error": "Denied"}


def illustrated():
    def example(colour, role, alt):
        _, raw = picture(colour)
        return {"mime": "image/png", "role": role, "alt": alt, "data": base64.b64encode(raw).decode("ascii")}

    source = sample("procedure") | {
        "expected_revision": "0",
        "approvers": [OTHER],
        "handoff": {"contributors": [OTHER], "note": "Check the Spanish version."},
        "paper": {"orientation": "landscape", "cover": True, "cards": {"pending_label": "Check"}},
        "thumbnail": {"step": 1, "attachment": 1},
        "tracking": proposal(OPERATOR.sid),
        "translations": [
            {
                "language": "es",
                "title": "Inspección de la muestra",
                "steps": [
                    {
                        "title": "Compare",
                        "instruction": "Compare las marcas azules.",
                        "expected": "Las dos marcas coinciden.",
                        "warning": "Use solo la muestra.",
                        "captions": ["Alineadas", "Desalineadas"],
                        "fields": [{"label": "Motivo", "text": "Evitar errores."}],
                    },
                    {"title": "Anote", "instruction": "Anote la medida.", "expected": "De 3 a 5 mm."},
                ],
            }
        ],
    }
    source["steps"][0].update(
        media=[example("blue", "good", "Aligned"), example("orange", "bad", "Misaligned")],
        fields=[{"label": "Why", "text": "Avoid errors."}],
        check={"kind": "pass"},
        require_photo=True,
        critical=True,
        planned_seconds=12,
    )
    source["steps"].append(
        {
            "title": "Record",
            "instruction": "Record the measurement.",
            "expected": "3 through 5 mm.",
            "check": {"kind": "measure", "unit": "mm", "minimum": "3", "maximum": "5"},
        }
    )
    return {"action": "draft_procedure", "fields": source}


def amendments(key, expected="1", status="draft"):
    return {
        "action": "draft_procedure",
        "fields": {
            "procedure_id": key,
            "expected_revision": expected,
            "expected_status": status,
            "steps": [{"position": 2, "seconds_per_part": 6}],
            "paper": {"steps_per_page": 2},
            "revision_note": "Include timing for the second check",
        },
    }


def test_native_illustrated_edit_before_approval(lean, operations, admitted, signing_key):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    change = illustrated()
    key = change["fields"]["procedure_id"]
    attachment = {
        "op": "procedure_attachment",
        "source": {"procedure_id": key, "revision": "2"},
        "step": 1,
        "attachment": 2,
    }
    with native_client(operations, admitted, signing_key) as client:
        # A new revision still needs an explicit creation precondition. A malformed
        # message cannot leave a previous submission in the review slot.
        missing = {k: v for k, v in change["fields"].items() if k != "expected_revision"}
        assert client.prepare(change | {"fields": missing}) == {"error": "InvalidInput"}
        assert client.submit() == {"error": "InvalidInput"}
        plan = client.prepare(change)
        assert "before" in plan, plan.get("error")
        assert plan["before"]["proposed_workers"] and plan["before"]["proposed_contributors"]
        assert not call("procedures", show="pending")[1]["items"]
        assert client.submit(lose_reply="/lean/sop-upload") == {"error": "Unconfirmed"}
        assert not call("procedures", show="pending")[1]["items"]
        assert client.submit(lose_reply=True) == {"error": "Unconfirmed"}
        assert client.submit() == {"outcome": "draft", "reference": key, "revision": "1"}
        before = client.prepare(amendments(key))["before"]
        assert before["steps"][0]["critical"] and before["steps"][0]["require_photo"]
        assert "sha256" not in str(before) and "data" not in before["steps"][0]["media"][0]
        assert client.submit() == {"outcome": "draft", "reference": key, "revision": "2"}
        assert client.prepare(amendments(key)) == {"error": "Conflict"}
        assert client.ask(attachment) == {"error": "Conflict"}
        assert not call("procedures", OPERATOR.sid, show="approved")[1]["items"]
        assert not call("task-board", view="all")[1]["items"]
        current = call("procedure", procedure_id=key, revision="2")[1]
        assert current["handoff"]["contributors"][0]["sid"] == OTHER
        assert current["approvers"][0]["sid"] == OTHER
        assert current["content"]["paper"]["cards"]["pending_label"] == "Check"
        assert current["content"]["paper"]["steps_per_page"] == 2
        assert current["content"]["thumbnail_sha256"] == current["content"]["steps"][0]["media"][0]["sha256"]
        assert current["content"]["steps"][1]["seconds_per_part"] == 6
        assert current["content"]["translations"][0]["steps"][0]["captions"] == ["Alineadas", "Desalineadas"]
        check = dict(procedure_id=key, revision="2", reviewed_tracking=current["tracking"]["confirmation"])
        assert review(call, OTHER, **check)[0] == 409
        assert review(call, OTHER, **check, reviewed_languages=["en", "es"])[1]["outcome"] == "approved"
        assert client.ask(attachment) == change["fields"]["steps"][0]["media"][1]
        assert len(call("task-board", view="all")[1]["items"]) == 2
        next_change = amendments(key, "2", "approved")
        next_change["fields"]["steps"][0]["seconds_per_part"] = 8
        assert client.prepare(next_change)["before"]["approved_revision"] == "2"
        assert client.submit()["revision"] == "3"
        assert call("procedure", OPERATOR.sid, procedure_id=key)[1]["content"]["steps"][1]["seconds_per_part"] == 6
        assert "tracking" not in call("procedure", procedure_id=key, revision="3")[1]


def test_native_rechecks_grants_links_and_competing_edits(lean, operations, admitted, signing_key):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    change = illustrated()
    key = change["fields"]["procedure_id"]
    with native_client(operations, admitted, signing_key) as client:
        change["fields"]["steps"][1]["link"] = {"procedure_id": "MISSING", "revision": "1"}
        assert client.prepare(change) == {"error": "Conflict"}
        del change["fields"]["steps"][1]["link"]
        assert "command_id" in client.prepare(change)
        enable("procedures", off=True)
        assert client.submit() == {"error": "Denied"}
        enable("procedures", supervisors=[OTHER])
        assert client.submit()["revision"] == "1"
        assert "command_id" in client.prepare(amendments(key))
        with native_client(operations, admitted, signing_key, sid=OTHER) as colleague:
            assert "command_id" in colleague.prepare(amendments(key))
            assert colleague.submit()["revision"] == "2"
        assert client.submit() == {"error": "Conflict"}
        (pending,) = call("procedures", show="pending")[1]["items"]
        assert pending["revision"] == "2"
