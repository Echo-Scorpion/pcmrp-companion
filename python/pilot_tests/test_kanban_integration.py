"""Public input checks for supervisor card lookups, using synthetic records only."""

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from book_builder.service.lean_kanban import CardsQuery, KanbanCard
from book_builder.service.lean_values import stored

CONTEXT = {"instance_id": "11111111-1111-4111-8111-111111111111", "actor_sid": "S-1-5-21-1-2-3-1001"}


def example(name):
    folder = Path(__file__).resolve().parents[2] / "apps/aerial-book-builder/src/service/integrations"
    return json.loads((folder / "kanbanExamples.json").read_text(encoding="utf-8"))[name]["fields"]


def demo_card():
    fields = example("create")
    data = {k: fields[k] for k in ("card_id", "part_number", "stock_unit")} | fields["changes"]
    data["supplier"] = data.pop("replace_supplier")
    return data


def test_an_item_use_is_searchable_separately_from_the_description_without_changing_legacy_body_bytes():
    data = demo_card()
    card = stored(KanbanCard, data)
    assert card.used_for == "Fixture assembly"
    assert card.description == "Practice clip"
    assert card.design.item_code == "SUP-07"
    assert card.supplier.carriage == "3.00"
    del data["used_for"]
    assert "used_for" not in stored(KanbanCard, data).model_dump()
    with pytest.raises(ValidationError):
        stored(KanbanCard, data | {"used_for": " "})


def test_catalog_filters_accept_utc_days_and_bounded_sorts_without_overriding_other_workflows():
    base = dict(expected_context=CONTEXT, summary_only=True)
    assert "catalog" not in stored(CardsQuery, base).model_dump()
    detail = dict(expected_context=CONTEXT, card_ids=["DEMO-BIN-07"], catalog={})
    assert stored(CardsQuery, detail).catalog.per_page == 20
    catalog = dict(
        created_from="2026-01-01",
        created_to="2026-01-01",
        updated_to="2026-12-31",
        created_by="Alex",
        part_description="_%",
        sort="supplier_part_number",
        direction="desc",
        per_page=100,
    )
    query = stored(CardsQuery, base | {"catalog": catalog})
    assert query.catalog.model_dump(mode="json", exclude_none=True) == catalog
    for change in [
        dict(created_to="2025-12-31"),
        dict(updated_from="2027-01-01"),
        dict(per_page=0),
        dict(per_page=101),
        dict(sort="email"),
        dict(direction="mixed"),
        dict(created_by="  "),
        dict(part_description="X" * 51),
        dict(price="1.20"),
        dict(created_from="1900-02-29"),
    ]:
        with pytest.raises(ValidationError):
            stored(CardsQuery, base | {"catalog": catalog | change})
    for query in [
        dict(catalog={}, summary_only=False),
        dict(catalog={}, group_by="tag"),
        dict(catalog={}, summary_only=False, card_ids=["A", "B"]),
    ]:
        with pytest.raises(ValidationError):
            stored(CardsQuery, base | query)
