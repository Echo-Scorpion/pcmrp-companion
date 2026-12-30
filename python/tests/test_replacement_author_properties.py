"""A replacement creator remains a preparer when another buyer submits the draft."""

import sqlite3
from contextlib import closing
from dataclasses import replace
from decimal import Decimal
from types import SimpleNamespace

import pytest

from book_builder.service import purchase_routing as routing
from book_builder.service.purchase_values import ApprovalSelection, PurchaseConflict


@pytest.mark.parametrize("role", ["Operator", "Administrator"])
@pytest.mark.parametrize("edits", [0, 2])
@pytest.mark.parametrize("own_order", [False, True])
@pytest.mark.parametrize(("sender", "target"), [("reviewer", "author"), ("author", "reviewer")])
def test_replacement_author_cannot_route_or_use_a_retained_substitution(
    monkeypatch, role, edits, own_order, sender, target
):
    monkeypatch.setattr(routing, "planning_as_of_date", lambda: "2030-04-01")
    monkeypatch.setattr(routing, "verified_fees", lambda *_: Decimal(0))
    people = [
        {
            "sid": sid,
            "name": sid,
            "enabled": True,
            "role": role if sid == "author" else "Operator",
            "purchasing": True,
            "approve_purchases": True,
            "access_revision": 1,
            "purchase_limit_amount": None,
        }
        for sid in ("author", "buyer", "reviewer", "backup")
    ]
    submitted = edits + 2
    row = {"order_id": 17, "revision": submitted, "issued_revision": None}
    document = SimpleNamespace(currency="USD", delivered_total="10", freight_review=False)
    with closing(sqlite3.connect(":memory:")) as history:
        history.row_factory = sqlite3.Row
        history.execute("ATTACH ':memory:' AS companion_service")
        history.execute("CREATE TABLE companion_service.purchase_revisions(order_id, revision, action, actor_sid)")
        history.executemany(
            "INSERT INTO companion_service.purchase_revisions VALUES (?, ?, ?, ?)",
            [
                (17, 1, "replacement", "author" if own_order else "buyer"),
                (18, 1, "replacement", "author"),
                *((17, n, "edit", "buyer") for n in range(2, submitted)),
                (17, submitted, "submit", "buyer"),
                (17, submitted + 1, "route_approval", sender),
            ],
        )

        def execute(statement, params):
            # Supply the eligible directory. Run the real history predicate with SQLite placeholders.
            if len(params) == 2:
                pair, _ = params
                return [person for person in people if pair is None or person["sid"] in pair]
            return history.execute(statement.replace("%s", "?"), params)

        connection = SimpleNamespace(execute=execute)
        pool = routing.ApprovalPool.read(connection, row, document)
        names = {person.name for person in pool.options("reviewer").people}
        assert names == ({"backup"} if own_order else {"backup", "author"})
        assert pool.options("author").unavailable == ("segregation" if own_order else None)

        # Recreate a selection and a retained assignment from a version that counted only the later buyer.
        legacy = replace(pool, prepared={"buyer"})
        person = next(p for p in legacy.options(sender).people if p.name == target)
        choice = ApprovalSelection(key=person.key, through=pool.today)
        evidence = legacy.assign(sender, choice)
        routed = row | {"action": "route_approval", "revision": submitted + 1, "evidence": evidence}
        actor = SimpleNamespace(sid=target)
        command = SimpleNamespace(acting_for=str(submitted + 1))
        if own_order:
            refusal = "approval_separation" if sender == "author" else "approval_route_changed"
            with pytest.raises(PurchaseConflict, match=refusal):
                pool.assign(sender, choice)
            with pytest.raises(PurchaseConflict, match="approval_route_changed"):
                routing.decision_assignment(connection, actor, routed, document, command)
        else:
            assert pool.assign(sender, choice) == evidence
            assert routing.decision_assignment(connection, actor, routed, document, command) == evidence
