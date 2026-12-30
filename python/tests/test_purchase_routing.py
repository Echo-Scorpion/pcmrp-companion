"""Routing names an existing approver without transferring any grant."""

from dataclasses import replace
from datetime import date, timedelta
from decimal import Decimal
from itertools import product
from types import SimpleNamespace

import pytest

from book_builder.service.purchase_routing import ApprovalPool
from book_builder.service.purchase_values import ApprovalSelection, PurchaseConflict


def person(name, *, cap="100.00", currency="USD", revision=1):
    return {
        "name": name,
        "access_revision": revision,
        "enabled": True,
        "role": "Operator",
        "purchasing": True,
        "approve_purchases": True,
        "purchase_limit_amount": Decimal(cap) if cap else None,
        "purchase_limit_currency": currency,
    }


@pytest.fixture
def pool():
    return ApprovalPool(
        order_id="31",
        revision="9",
        today=date(2026, 12, 24),
        extra=Decimal("2.05"),
        document=SimpleNamespace(currency="USD", delivered_total="97.95", freight_review=False),
        prepared={"prepared-id"},
        people={
            "review-id": person("Review", cap=None),
            "prepared-id": person("Prepared"),
            "backup-id": person("Backup"),
            "low-id": person("Low", cap="99.99"),
            "other-id": person("Other", currency="EUR"),
            "no-buy": person("Viewer") | {"purchasing": False},
            "no-approve": person("Buyer") | {"approve_purchases": False},
            "disabled": person("Inactive") | {"enabled": False},
            "first": person("Same"),
            "second": person("SAME"),
        },
    )


def test_choices_protect_identity_exclude_authors_and_count_every_verified_fee(pool):
    choices = pool.options("review-id")
    assert [entry.name for entry in choices.people] == ["Backup"]
    assert "-id" not in choices.model_dump_json()
    assert "99.99" not in choices.model_dump_json()
    assert pool.options("prepared-id").unavailable == "segregation"
    assert pool.options("low-id").unavailable == "authority"
    assert replace(pool, extra=Decimal("2.06")).options("review-id").unavailable == "none"
    pool.document.freight_review = True
    assert not pool.options("review-id").people
    pool.people["backup-id"]["purchase_limit_amount"] = None
    assert [entry.name for entry in pool.options("review-id").people] == ["Backup"]


def test_candidate_selection_expires_at_the_end_of_the_shop_day_and_cannot_be_reused(pool):
    key = pool.options("review-id").people[0].key
    selection = ApprovalSelection(key=key, through=pool.today)
    for changed in (replace(pool, order_id="32"), replace(pool, revision="10")):
        with pytest.raises(PurchaseConflict, match="approval_route_changed"):
            changed.assign("review-id", selection)
    evidence = pool.assign("review-id", selection)
    assert "-id" not in str(evidence["assignment"])
    assert evidence["assignment"]["substitute"] == "Backup"
    assert evidence["assignment"]["revision"] == "10"
    assert pool.check("backup-id", "10", evidence) == evidence
    with pytest.raises(PurchaseConflict, match="approval_route_changed"):
        pool.check("backup-id", None, evidence)
    tomorrow = replace(pool, today=pool.today + timedelta(days=1))
    with pytest.raises(PurchaseConflict, match="approval_route_expired"):
        tomorrow.check("backup-id", "10", evidence)
    with pytest.raises(PurchaseConflict, match="approval_route_expired"):
        tomorrow.assign("review-id", selection)
    pool.people["backup-id"]["access_revision"] += 1
    with pytest.raises(PurchaseConflict, match="approval_route_changed"):
        pool.assign("review-id", selection)


@pytest.mark.parametrize("sid", ("review-id", "backup-id"))
@pytest.mark.parametrize(
    "update",
    (
        {"access_revision": 2},
        {"enabled": False},
        {"approve_purchases": False},
        {"purchasing": False},
        {"purchase_limit_amount": Decimal("99.99")},
        {"purchase_limit_amount": Decimal("100"), "purchase_limit_currency": "EUR"},
    ),
)
def test_both_people_still_need_appropriate_access_and_currency_at_the_decision(pool, sid, update):
    choice = pool.options("review-id").people[0]
    evidence = pool.assign("review-id", ApprovalSelection(key=choice.key, through=pool.today))
    pool.people[sid].update(update)
    with pytest.raises(PurchaseConflict, match="approval_route_changed"):
        pool.check("backup-id", "10", evidence)


def test_routing_options_and_use_both_require_two_current_independent_approvers(pool):
    # Check both participants before and after selection. Adding an administrator
    # does not excuse a disabled account, a cost cap or involvement in preparation.
    for side, admin, enabled, buying, approve, prepared, amount in product(
        ("review-id", "backup-id"),
        (False, True),
        (False, True),
        (False, True),
        (False, True),
        (False, True),
        ("99.99", "100", "100.01"),
    ):
        people = {key: pool.people[key] for key in ("review-id", "backup-id")}
        initial = replace(pool, people=people)
        (option,) = initial.options("review-id").people
        selection = ApprovalSelection(key=option.key, through=initial.today)
        signed = initial.assign("review-id", selection)
        candidate = people[side] | {
            "role": "Administrator" if admin else "Operator",
            "enabled": enabled,
            "purchasing": buying,
            "approve_purchases": approve,
            "purchase_limit_amount": Decimal(amount),
        }
        changed = replace(initial, people=people | {side: candidate}, prepared={side} if prepared else set())
        allowed = enabled and (admin or (buying and approve)) and not prepared and Decimal(amount) >= 100
        assert bool(changed.options("review-id").people) == allowed
        if allowed:
            assert changed.check("backup-id", "10", signed) == signed
        else:
            with pytest.raises(PurchaseConflict, match="approval_route_changed"):
                changed.check("backup-id", "10", signed)
        # Even the same effective grants are a new decision once their revision advances.
        updated = candidate | {"access_revision": 2}
        newer = replace(changed, people=people | {side: updated})
        with pytest.raises(PurchaseConflict, match="approval_route_changed"):
            newer.check("backup-id", "10", signed)
