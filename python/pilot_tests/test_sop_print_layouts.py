"""Publication choices belong to the same saved instruction as the reviewed steps."""

import base64

import pytest
from pydantic import ValidationError

from book_builder.service.lean_procedures import SaveProcedure
from book_builder.service.sop_copy_values import SopIssue
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import CONTEXT, procedure
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_lean_tasks import link, shift  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import users  # noqa: F401
from pilot_tests.test_sop_access import proposal
from pilot_tests.test_sop_copies import issue, sample
from pilot_tests.test_sop_rules import picture
from pilot_tests.test_source_publication import store  # noqa: F401


def test_keep_legacy_paper_bytes_and_reviewed_pdf_branding_on_reopen():
    assert procedure(paper={}).paper.model_dump_json() == (
        '{"orientation":"portrait","steps_per_page":4,"cover":false,'
        '"colour":"navy","watermark":null,"full_images":false}'
    )
    _, raw = picture()
    logo = {"mime": "image/png", "data": base64.b64encode(raw).decode(), "alt": "Depot mark"}
    paper = {
        "brand": {"name": "Depot", "logo": logo},
        "border_colour": "#173354",
        "header_colour": "#ffcc00",
        "header_text": "black",
        "footer_colour": "#004411",
        "footer_text": "white",
        "full_images": True,
        "steps_per_page": 6,
    }
    request = SaveProcedure(
        expected_context=CONTEXT, content=procedure(paper=paper), expected_revision="0", expected_status=None
    )
    restored = SaveProcedure.model_validate_json(request.model_dump_json())
    saved = restored.content.paper.model_dump(mode="json")
    assert {key: saved[key] for key in paper} == paper
    assert procedure(paper={"brand": {}}).paper.model_dump(mode="json")["brand"] == {}


@pytest.mark.parametrize(
    "invalid",
    [
        {"header_colour": "#fff"},
        {"border_colour": "url(https://example.invalid/)"},
        {"footer_colour": "#ffcc0012"},
        {"footer_text": "green"},
        {"brand": {"name": "x" * 49}},
        {"brand": {"name": "Acme\u202e"}},
        {"brand": {"logo": {"alt": "Company", "mime": "image/png", "data": "AAAA"}}},
        {"brand": {"logo": {"alt": "Company", "mime": "image/svg+xml", "data": "AAAA"}}},
        {"brand": {"url": "https://example.invalid/mark.png"}},
        {"cards": {"pending_note": "Alert\nNext step"}},
        {"cards": {"passed_label": "x" * 17}},
        {"cards": {"pending_colour": "red"}},
        {"cards": {"passed_text": "transparent"}},
    ],
)
def test_print_styles_are_closed_and_logo_bytes_must_decode(invalid):
    with pytest.raises(ValidationError):
        procedure(paper=invalid)


def test_copy_uses_only_the_authorized_layout_and_never_takes_a_logo_or_card_message_from_the_request():
    cards = {
        "passed_label": "Checked",
        "pending_label": "Not ready",
        "pending_note": "Ask the lead",
        "passed_colour": "#118833",
        "pending_colour": "#FFAA11",
        "passed_first": True,
        "pending_text": "#120300",
        "passed_text": "#FAFAFA",
    }
    assert procedure(paper={"cards": cards}).paper.model_dump(mode="json")["cards"] == cards
    fields = issue(sample()) | {"expected_context": CONTEXT}
    for change in ({"brand": {}}, {"brand": {"name": "Other site"}}, {"cards": cards}):
        with pytest.raises(ValidationError):
            SopIssue(**(fields | {"paper": change}))
    assert SopIssue(**(fields | {"paper": {"border_colour": "#3366cc"}})).paper.border_colour == "#3366cc"


def test_task_cards_follow_the_assigned_approval_and_current_output_privilege(shift):  # noqa: F811
    call, _, _, plan, _ = shift
    cards = {"pending_note": "Call the lead", "passed_colour": "#173368"}
    publish(call, "1", operation="Inspect", paper={"cards": cards})
    at = link(call, plan | {"revision": "2"})
    publish(call, "2", operation="Inspect", paper={"cards": {"pending_note": "Next shift"}})
    status, detail = call("task-detail", OPERATOR.sid, **at)
    assert status == 200 and detail["reader_print"] is True
    assert detail["item"]["revision"] == "2" and detail["item"]["current"] == "3"
    assert detail["cards"] == cards
    policy = {"reader_print": False, "groups": []}
    assert call("sop-set-access", **proposal(call, policy))[0] == 200
    status, restricted = call("task-detail", OPERATOR.sid, **at)
    assert status == 200 and restricted["reader_print"] is False
    assert restricted.get("cards") is None and restricted["item"]["worker_enabled"]
    status, admin = call("task-detail", **at)
    assert status == 200 and admin["reader_print"] is True and admin["cards"] == cards
