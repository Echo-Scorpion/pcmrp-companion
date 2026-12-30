"""Tag access is an explicit reader limit. A mailbox form cannot authorize it."""

import pytest
from pydantic import ValidationError

from book_builder.service.employee_entry import RedeemWorkCode, RequestWorkCode
from book_builder.service.sop_access import SopReadGroup, SopReadPolicy
from book_builder.service.sop_site_values import SopSite
from book_builder.service.sop_sites import Sites
from pilot_tests.test_sop_site_rules import ed


def site(**changes):
    info = dict(
        name="Mill",
        members=("learner", "full"),
        tags=("Weld", "Fixture", "Night"),
        reader_tags=({"sid": "learner", "tags": ("Weld",)},),
    )
    return SopSite(**(info | changes))


def test_the_chosen_tag_must_match_each_release_and_other_restrictions_and_children_still_apply():
    def item(key, *tags, rev=1, children=()):
        return ed(key, "Mill / Work", rev, children) | dict(selectors=tuple("tag:" + t for t in tags))

    policy = SopReadPolicy(
        sites=(site(),), groups=(SopReadGroup(name="Shift", site="Mill", tags=("Night",), members=("full",)),)
    )
    view = Sites(
        policy,
        {"admin"},
        [
            item("ONE", "weld"),
            item("MIXED", "fixture", "weld"),
            item("OTHER", "fixture"),
            item("EMPTY"),
            item("PROTECTED", "weld", "night"),
            item("PARENT", "weld", children=["OTHER"]),
            item("OLD", "fixture"),
            item("OLD", "weld", rev=2),
            item("NEW", "weld"),
            item("NEW", "fixture", rev=2),
            ed("ELSEWHERE", "Warehouse") | {"selectors": ("tag:weld",)},
        ],
    )
    assert view.blocked("learner", False) == {"OTHER", "EMPTY", "PROTECTED", "PARENT", "OLD", "NEW", "ELSEWHERE"}
    assert view.blocked("full", False) == {"ELSEWHERE"}
    assert view.blocked("admin", True) == set()


def test_omission_preserves_legacy_json_and_is_distinct_from_clearing_scope():
    previous = SopSite(name="Mill", members=("reader",))
    assert "reader_tags" not in previous.model_dump(mode="json")
    assert site(reader_tags=()).model_dump(mode="json")["reader_tags"] == []
    for item in (
        dict(sid="learner", tags=()),
        dict(sid="other", tags=("Weld",)),
        dict(sid="learner", tags=("Weld", "Weld")),
        dict(sid="learner", tags=("Paint",)),
    ):
        with pytest.raises(ValidationError):
            site(reader_tags=(item,))
    with pytest.raises(ValidationError):
        site(reader_tags=({"sid": "learner", "tags": ("Weld",)}, {"sid": "learner", "tags": ("Night",)}))


def test_public_signup_and_redemption_can_never_supply_procedure_rights():
    fields = dict(email="worker@example.invalid", procedure_access=dict(site="Mill", tags=["Weld"], reviewed="d" * 64))
    with pytest.raises(ValidationError):
        RequestWorkCode(action="join", display_name="Practice", **fields)
    with pytest.raises(ValidationError):
        RedeemWorkCode(action="activate", code="a" * 32, new_password="Synthetic-Test-Only-06", **fields)
