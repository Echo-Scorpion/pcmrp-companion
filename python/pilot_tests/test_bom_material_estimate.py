"""A sealed planning scenario and dated supplier replies, without native files or order writes."""

import json
from dataclasses import replace
from datetime import UTC, datetime

import pytest

from book_builder.service import quote_values, users
from book_builder.service.bom_analysis import analysis, compare_materials
from book_builder.service.bom_analysis_values import BomAnalysisQuery
from book_builder.service.bom_editor import source_structure
from book_builder.service.bom_workspace import BomProblem, read_workspace
from book_builder.service.bom_workspace_values import WorkspaceQuery, WorkspaceReadResponse
from book_builder.service.store import Forbidden
from pcmrp.production_planning import BomLineSnapshot, DemandSnapshot, PartSnapshot
from pcmrp.purchase_sizing import PartOrderTerms
from pilot_tests.test_bom_supply_exposure import DAY, ConnectorScenario


class ReplaceFasteners(ConnectorScenario):
    def __init__(self):
        super().__init__()
        self.snapshot = replace(
            self.snapshot,
            parts=(
                PartSnapshot("FRAME", "A", "Frame", 0),
                PartSnapshot("STANDARD", "P", "Bolt", 0),
                PartSnapshot("SPECIAL", "P", "Special bolt", 0),
            ),
            bom_lines=(BomLineSnapshot("FRAME", "STANDARD", 4, "10"),),
            demands=(DemandSnapshot("sale-1", "SO-7", "FRAME", 1, "2026-12-20"),),
            purchase_supply=(),
        )
        self.parts = {p.part_number: {"DESCRIPT": p.description} for p in self.snapshot.parts}
        self.categories = {}
        self.conflict = False

    def parents_with_components(self, numbers):
        return set(numbers) & {"FRAME"}

    def material_lines(self, number):
        return source_structure(self, number, analysis_only=True)[1]

    def order_terms(self, numbers):
        return {n: PartOrderTerms(n, "EA", "EA", "1", None, None, self.conflict) for n in numbers}

    def compare_materials(self, lines, as_of):
        # The test reader has no SQLite terms table. Feed the planner the same edited component list.
        return compare_materials(self.snapshot, {"FRAME": (self.line,)}, as_of)

    def request(self):
        header, rows = source_structure(self, "FRAME", analysis_only=True)
        self.line = rows[0].model_copy(update={"part_number": "SPECIAL"})
        query = dict(
            mode="planning",
            parent_part_number="FRAME",
            source_fingerprint=header["source_fingerprint"],
            lines=[self.line.model_dump()],
            as_of=DAY,
        )
        command = BomAnalysisQuery.model_validate_json(json.dumps(query))
        status, report = analysis(self, None, {}, None, command)
        assert status == 200
        return WorkspaceQuery.model_validate_json(
            json.dumps(
                {"query": dict(action="material_estimate", analysis=query, expected=report["analysis"]["materials"])}
            )
        ).query


class Replies:
    def __init__(self):
        self.calls = 0
        self.activities = []
        self.requested_specification = None
        self.quantity = "4"
        self.unit = "EA"
        self.terms = dict(
            price="15.23",
            currency="USD",
            price_basis="pack",
            units_per_pack="10",
            valid_until=DAY,
            lead_days=8,
            discount_percent="10",
        )
        self.recorded = datetime(2026, 12, 1, tzinfo=UTC)

    def execute(self, sql, args):
        if "quote_events" in sql:
            assert "NOT EXISTS" in sql and "quote_replies" in sql and args == ([19],)
            return self.activities
        assert "quote_replies" in sql and "quote_requests" in sql and "SELECT" in sql
        self.calls += 1
        return self

    def fetchall(self):
        rows = []
        for n in ("STANDARD", "SPECIAL"):
            terms = (
                self.terms
                if n == "SPECIAL"
                else dict(price="1.27", price_basis="unit", currency="USD", units_per_pack="1", valid_until=DAY)
            )
            rows.append(
                dict(
                    request_id=19,
                    supplier_id="ID",
                    part_number=n,
                    revision=2,
                    recorded_at=self.recorded,
                    terms=json.dumps(terms),
                    suppliers=[{"supplier_id": "ID", "name": "Fixture supplier"}],
                    lines=[
                        dict(part_number=n, description=n, quantity=self.quantity, stock_unit=self.unit)
                        | (
                            {"specification": self.requested_specification}
                            if n == "SPECIAL" and self.requested_specification
                            else {}
                        )
                    ],
                )
            )
        return rows


@pytest.fixture
def scenario(monkeypatch):
    def authorize(_db, actor, permission):
        assert permission == "purchasing"
        if actor != "buyer":
            raise Forbidden("No purchase access")

    monkeypatch.setattr(users, "authorize_permission", authorize)
    source, replies = ReplaceFasteners(), Replies()

    def review(actor="buyer"):
        result = read_workspace(replies, source, source.request(), actor=actor)
        payload = dict(
            contract="companion-v1",
            context={"actor_sid": "S-1-5-21-1-2-3-1001", "instance_id": "11111111-1111-4111-8111-111111111111"},
            result=result,
        )
        return WorkspaceReadResponse.model_validate_json(json.dumps(payload)).result

    return source, replies, review


def test_replace_four_units_with_one_quoted_pack_reports_late_need_and_exact_discount(scenario):
    source, replies, review = scenario
    estimate = review()
    assert replies.calls == 1 and estimate.prices_visible
    special, standard = sorted(estimate.rows, key=lambda r: r.part_number)
    assert special.before.quantity == 0 and special.after.quantity == 4
    assert special.first_need == "2026-12-20" and special.demand[0].sales_order == "SO-7"
    [quote] = special.after.offers
    assert (quote.order_units, quote.stock_quantity, quote.extra) == ("1", "10", "6")
    assert quote.total == "13.707" and quote.days_late == 5 and quote.estimated_date == "2026-12-25"
    assert quote.request_id == "19" and quote.revision == "2"
    assert standard.before.offers[0].total == "5.08" and standard.after.quantity == 0
    assert source.snapshot.bom_lines[0].component_part_number == "STANDARD"


def test_unauthorized_review_does_not_read_or_return_any_supplier_data(scenario):
    _, replies, review = scenario
    estimate = review("operator")
    assert not estimate.prices_visible and replies.calls == 0
    assert all(not r.before.offers and not r.after.offers for r in estimate.rows)
    assert "Fixture supplier" not in estimate.model_dump_json() and "15.23" not in estimate.model_dump_json()


@pytest.mark.skipif(
    "award_block" not in quote_values.QuoteReply.model_fields, reason="Requires the integrated quote activity contract"
)
def test_latest_decline_and_wrong_specification_are_not_prices(scenario):
    _, replies, review = scenario

    def special():
        result = review()
        assert next(row for row in result.rows if row.part_number == "STANDARD").before.offers
        return next(row for row in result.rows if row.part_number == "SPECIAL").after

    assert special().offers
    replies.activities = [
        dict(
            request_id=19,
            part_number="SPECIAL",
            supplier_id="ID",
            event_id=6,
            reply_revision=2,
            kind="decline",
            counter_price=None,
        )
    ]
    declined = special()
    assert not declined.offers and "declined" in declined.reasons[0]
    assert "15.23" not in declined.model_dump_json()
    replies.activities = []
    spec = {"document": "S-33", "revision": "A"}
    replies.requested_specification = spec
    assert not special().offers
    replies.terms["specification"] = spec | {"revision": "B"}
    wrong = special()
    assert not wrong.offers and "specification" in wrong.reasons[0]
    assert "15.23" not in wrong.model_dump_json()
    replies.terms["specification"] = spec
    assert special().offers[0].total == "13.707"
    replies.activities = [
        dict(
            request_id=19,
            part_number="SPECIAL",
            supplier_id="ID",
            event_id=8,
            reply_revision=2,
            kind="counter",
            counter_price="1",
        )
    ]
    assert special().offers[0].price == "15.23"


@pytest.mark.parametrize("issue", ["expired", "undated", "quantity", "unit", "future", "conflict"])
def test_unknown_prices_are_never_zero_or_extrapolated(scenario, issue):
    source, replies, review = scenario
    if issue == "expired":
        replies.terms.update(valid_until="2026-12-16")
    elif issue == "undated":
        replies.terms.update(valid_until=None)
    elif issue == "quantity":
        replies.quantity = "500"
    elif issue == "unit":
        replies.unit = "BOX"
    elif issue == "future":
        replies.recorded = datetime(2026, 12, 18, tzinfo=UTC)
    else:
        source.conflict = True
    side = next(r for r in review().rows if r.part_number == "SPECIAL").after
    assert side.quantity == 4 and not side.offers and side.reasons


def test_unknown_customer_date_stays_unknown_and_changed_plan_rejects_old_comparison(scenario):
    source, replies, review = scenario
    demand = source.snapshot.demands[0]
    source.snapshot = replace(source.snapshot, demands=(replace(demand, need_by_date=None),))
    special = next(r for r in review().rows if r.part_number == "SPECIAL")
    assert special.first_need is None and special.after.offers[0].days_late is None
    request = source.request()
    source.snapshot = replace(source.snapshot, demands=(replace(demand, quantity=2),))
    with pytest.raises(BomProblem):
        read_workspace(replies, source, request, actor="buyer")
