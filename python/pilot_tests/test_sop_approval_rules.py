"""Pure approval decisions. No service, operating system or database required."""

import pytest
from pydantic import ValidationError

from book_builder.service import sop_routing
from book_builder.service.sop_access import SopReadPolicy
from book_builder.service.sop_routing import SopApprovalPool, SopApprovalRule, SopRouteScope, plan, viable


def test_new_switches_do_not_change_existing_receipt_bytes():
    fixed = SopApprovalRule(name="Inspection", tags=("Tool",), required=("Ada", "Jo"))
    assert SopReadPolicy(routes=(fixed,)).model_dump(mode="json") == {
        "routes": [
            {"name": "Inspection", "tags": ["Tool"], "folders": [], "independent": True, "required": ["Ada", "Jo"]}
        ],
        "groups": [],
        "reader_print": True,
    }


@pytest.mark.parametrize(
    ("mode", "members"),
    [("all", ("A", "B", "C")), ("any", ()), ("any", ("A",)), ("any", ("A", "A")), ("any", tuple("ABCDEFGHI"))],
)
def test_rejects_ambiguous_or_oversized_group(mode, members):
    with pytest.raises(ValidationError):
        SopApprovalRule(name="Shift", tags=("Tool",), required=members, mode=mode)


LEFT = SopApprovalPool(name="Shift", members=("Ada", "Jo"))
RIGHT = SopApprovalPool(name="Inspection", members=("Jo", "Kay"))
PEOPLE = ("Ada", "Kay", "Jo", "Eli")


def test_single_approval_must_satisfy_every_matching_group():
    assert viable(1, PEOPLE, (), (LEFT, RIGHT)) == ("Jo",)
    assert not viable(1, PEOPLE, ("Ada",), (LEFT, RIGHT))
    assert not viable(1, ("Kay", "Ada"), (), (LEFT, RIGHT))


def test_alternates_must_leave_room_for_each_required_signature():
    assert viable(2, PEOPLE, ("Kay",), (LEFT,)) == ("Ada", "Jo", "Kay")
    assert viable(2, PEOPLE, ("Kay",), (LEFT,), ("Ada",)) == ("Kay",)
    assert not viable(2, PEOPLE, ("Kay",), (LEFT,), ("Eli",))
    assert not viable(2, PEOPLE, ("Kay",), (LEFT,), ("Ada", "Jo"))
    assert not viable(2, ("Ada", "Jo"), ("Kay",), (LEFT,), ("Kay",))
    assert not viable(2, PEOPLE, ("Kay",), (LEFT,), ("Kay", "Kay"))


def test_two_disjoint_pools_and_a_partial_signature():
    second = SopApprovalPool(name="Second", members=("Kay", "Eli"))
    assert viable(2, PEOPLE, (), (LEFT, second)) == ("Ada", "Eli", "Jo", "Kay")
    assert viable(2, PEOPLE, (), (LEFT, second), ("Jo",)) == ("Eli", "Kay")


def test_an_accepted_preview_cannot_move_between_instructions_tags_or_authors(monkeypatch):
    class EmptyHistory:
        @staticmethod
        def execute(*_args):
            return ()

    monkeypatch.setattr(sop_routing, "eligible", lambda _db: PEOPLE)
    rule = SopApprovalRule(name="Shift", tags=("Tool",), mode="any", required=("Ada", "Kay"))
    policy = SopReadPolicy(routes=(rule,))
    scope = SopRouteScope(procedure_id="GAUGE", tags=("Tool",))

    def preview(writer="Jo", **changes):
        return plan(EmptyHistory(), policy, scope.model_copy(update=changes), writer).pool_preview

    token = preview()
    assert token and preview() == token
    assert token != preview(procedure_id="CLAMP")
    assert token != preview(tags=("Tool", "Other"))
    assert token != preview(folder="Assembly")
    assert token != preview("Eli")
    assert token != preview(signoffs=2)


def test_visible_approval_count_needs_both_the_original_and_current_groups():
    left = SopApprovalRule(name="First", tags=("Tool",), required=("Ada", "Jo"), mode="any")
    right = SopApprovalRule(name="Second", tags=("Tool",), required=("Jo", "Kay"), mode="any")
    old = {
        "rules": ["First"],
        "independent": True,
        "required": [],
        "unavailable": [],
        "pools": [{"name": "First", "members": ["Ada", "Jo"]}],
        "pool_preview": "f" * 64,
    }
    row = {
        "procedure_id": "A",
        "revision": 2,
        "folder": "Inspection",
        "tags": ["Tool"],
        "signoffs": 1,
        "author": "Eli",
        "authors": ["Eli"],
        "first_signer": None,
        "assigned": ["Ada", "Jo"],
        "prior": [],
        "saved": old,
    }

    def allowed(who, rule=right, **changes):
        return sop_routing.ready_for_review(SopReadPolicy(routes=(rule,)), set(PEOPLE), who, row | changes)

    assert not allowed("Ada")
    assert allowed("Jo")
    assert not allowed("Kay")
    assert not allowed("Jo", authors=["Jo", "Eli"])
    assert not allowed("Jo", first_signer="Jo", signoffs=2)
    assert allowed("Ada", left)
    assert not allowed("Ada", first_signer="Kay", signoffs=2)
    assert not allowed("Jo", saved=None, assigned=[])
    assert not allowed("Eli", saved=None, assigned=[], tags=[], prior=["tag:tool"])


def test_detail_shows_a_disabled_fixed_signer_when_no_company_rule_matches():
    scope = SopRouteScope(procedure_id="A", signoffs=2)
    route = plan(None, SopReadPolicy(), scope, "Kay", assigned=("Ada", "Jo"), signed=("Ada",), available={"Jo", "Kay"})
    assert route and route.unavailable == ("Ada",)
    assert (
        plan(None, SopReadPolicy(), scope, "Kay", assigned=("Ada", "Jo"), signed=("Ada",), available=set(PEOPLE))
        is None
    )
