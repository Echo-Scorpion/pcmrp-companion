"""Catalog owns lookup composition without changing canonical Planning."""

import pytest

from book_builder.main import IPCHandler
from pcmrp.db import LocalDB
from tests.test_document_publication import publication_backends  # noqa: F401
from tests.test_production_planning_baseline import planning_handler  # noqa: F401


def _drawings(folder, *names):
    folder.mkdir()
    for name in names:
        (folder / name).write_bytes(b"synthetic metadata-only PDF fixture")
    return str(folder)


@pytest.mark.parametrize("source_number", [" CANON-ASM", "CANON-ASM ", "canon-asm", " CaNoN-AsM "])
def test_assembly_lookup_uses_canonical_identity_without_changing_source(planning_handler, source_number):  # noqa: F811
    handler = planning_handler
    handler.snapshot.conn.execute(
        "INSERT INTO partmast (partno, descript, part_assy, parttype, raw_parttype, onhand, area2qty) "
        "VALUES (?, 'Synthetic assembly', 'A', 'ASSEMBLY', 'ASSEMBLY', 3, 2)",
        (source_number,),
    )
    handler.snapshot.conn.commit()
    handler.db.set_override("CANON-ASM", ticket_type="WELD")
    catalog = handler._production_catalog
    before = catalog.query_inventory({"search": "CANON-ASM"})
    rows = catalog.search_assemblies({"query": "canon-asm", "limit": 0})
    assert len(rows) == 1
    assert rows[0]["partno"] == "CANON-ASM"
    assert rows[0]["parttype"] == "WELD"
    assert (rows[0]["onhand"], rows[0]["area2qty"]) == (3, 2)
    assert catalog.query_inventory({"search": "CANON-ASM"}) == before
    assert (
        handler.snapshot.conn.execute("SELECT partno FROM partmast WHERE partno = ?", (source_number,)).fetchone()[0]
        == source_number
    )


def test_drawing_path_change_replaces_cached_membership(planning_handler, tmp_path):  # noqa: F811
    handler = planning_handler
    for index, part in enumerate(("BUY-BOLT", "BUY-PANEL")):
        folder = _drawings(tmp_path / f"drawings-{index}", f"{part}.pdf")
        handler.handle_set_config({"key": "drawings_path", "value": folder})
        rows = handler.handle_query_inventory({"search": "BUY*"})["items"]
        assert {row["partno"] for row in rows if row["has_drawing"]} == {part}


def test_query_paging_keeps_full_filtered_totals(planning_handler):  # noqa: F811
    catalog = planning_handler._production_catalog
    result = catalog.query_inventory({"search": "BUY*", "sort_dir": "desc", "limit": 1})
    assert [row["partno"] for row in result["items"]] == ["BUY-PANEL"]
    assert result["total"] == 2
    assert result["aggregates"]["onhand"] == 3
    assert result["aggregates"]["area2qty"] == 3
    # The unpaged result covers both shortages, including the two stock minimums.
    assert result["aggregates"]["to_make"] == 10 + 3
    assert result["planning"]["writes_permitted"] is False
    result["items"][0]["to_make"] = 999
    again = catalog.query_inventory({"search": "BUY*", "offset": 1, "limit": 1})
    assert (again["items"][0]["partno"], again["items"][0]["to_make"]) == ("BUY-PANEL", 3)


def test_distinct_values_remove_only_their_own_filter(planning_handler):  # noqa: F811
    catalog = planning_handler._production_catalog
    params = {
        "column": "locate",
        "search": "BUY*",
        "column_filters": {
            "locate": {"type": "set", "values": ["PAINT"]},
            "to_make": {"type": "numeric", "min": 4},
        },
    }
    assert catalog.filter_values(params) == ["BIN-BOLT"]
    assert params["column_filters"]["locate"]["values"] == ["PAINT"]
    assert catalog.filter_values({"column": "not_a_field"}) == []


def test_detail_and_structural_usage_keep_distinct_quantities(planning_handler):  # noqa: F811
    catalog = planning_handler._production_catalog
    detail = catalog.part_planning({"part_number": " buy-bolt "})
    # Four bolts for orders plus ten for the shelf target, less four in stock.
    assert (detail["system_demand"], detail["on_hand"], detail["net_needed"]) == (14, 4, 10)
    assert catalog.where_used({"part_number": "buy-bolt"}) == [
        {"part_number": "ASSY-FRAME", "description": "WELDED FRAME"}
    ]
    assert catalog.aerials_using_part({"part_number": "buy-bolt"}) == [
        {"aerial_id": "UTLN1000", "model": "BASELINE MULTI LEVEL UNIT", "qty_required": 6},
        {"aerial_id": "UTLN2000", "model": "BASELINE COMPETING UNIT", "qty_required": 2},
    ]
    with pytest.raises(ValueError, match="Part not found: MISSING"):
        catalog.part_planning({"part_number": "missing"})


def test_nested_lookups_keep_captured_inputs_until_next_operation(planning_handler):  # noqa: F811
    handler = planning_handler
    catalog = handler._production_catalog
    with handler._production_planning.operation():
        before = catalog.query_inventory({"search": "BUY-BOLT"})
        next(row for row in handler.reader._tables["PARTMAST"] if row["PARTNO"] == "BUY-BOLT")["ONHAND"] = 0
        handler.handle_refresh_data({})
        handler.db.set_override("BUY-BOLT", ticket_type="FAB")
        during = catalog.query_inventory({"search": "BUY-BOLT"})
        assert during == before
        assert catalog.part_planning({"part_number": "BUY-BOLT"})["net_needed"] == 10
    after = catalog.query_inventory({"search": "BUY-BOLT"})
    assert after["items"][0]["onhand"] == 0
    assert after["items"][0]["parttype"] == "FAB"
    assert after["items"][0]["to_make"] == 13


def test_drawing_browse_preserves_flat_paged_and_match_contract(planning_handler, tmp_path):  # noqa: F811
    catalog = planning_handler._production_catalog
    folder = _drawings(tmp_path / "drawings", "ASSY-FRAME-Page 2.pdf", "ASSY-FRAME.pdf", "unknown.pdf")
    params = {"drawings_path": folder, "query": "assy-frame"}
    flat = catalog.list_drawings(params)
    assert [row["filename"] for row in flat] == ["ASSY-FRAME-Page 2.pdf", "ASSY-FRAME.pdf"]
    assert all(row["matched_part"] == "ASSY-FRAME" for row in flat)
    assert catalog.list_drawings({**params, "limit": 1, "offset": 1}) == {"items": [flat[1]], "total": 2}
    assert catalog.list_drawings({"drawings_path": folder, "query": "unknown"})[0]["matched"] is False
    with pytest.raises(RuntimeError, match="not a directory"):
        catalog.list_drawings({"drawings_path": str(tmp_path / "missing")})


def test_backend_change_rebinds_catalog_policy_and_drawing_root(planning_handler, tmp_path):  # noqa: F811
    handler = planning_handler
    first = _drawings(tmp_path / "first", "BUY-BOLT.pdf")
    second = _drawings(tmp_path / "second", "BUY-PANEL.pdf")
    handler.db.set_config("drawings_path", first)
    handler.handle_query_inventory({"search": "BUY*"})
    replacement = LocalDB(str(tmp_path / "replacement.db"))
    replacement.set_config("drawings_path", second)
    replacement.set_override("BUY-PANEL", ticket_type="FAB")
    handler._replace_backend(replacement)
    rows = handler.handle_query_inventory({"search": "BUY*"})["items"]
    assert [(row["partno"], row["has_drawing"], row["parttype"]) for row in rows] == [
        ("BUY-BOLT", False, "PURCHASED"),
        ("BUY-PANEL", True, "FAB"),
    ]


def test_empty_source_and_missing_drawings_are_explicit(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    handler = IPCHandler(db_path=str(tmp_path / "state.db"))
    catalog = handler._production_catalog
    assert catalog.query_inventory({})["items"] == []
    assert catalog.search_assemblies({}) == []
    assert catalog.aerials_using_part({"part_number": ""}) == []
    with pytest.raises(RuntimeError, match="Drawings path not configured"):
        catalog.list_drawings({})


def test_external_drawing_root_edit_is_visible_on_both_backends(planning_handler, publication_backends, tmp_path):  # noqa: F811
    handler = planning_handler
    active, external = publication_backends
    handler._replace_backend(active)
    for index, part in enumerate(("BUY-BOLT", "BUY-PANEL")):
        folder = _drawings(tmp_path / f"shared-drawings-{index}", f"{part}.pdf")
        external.set_config("drawings_path", folder)
        rows = handler.handle_query_inventory({"search": "BUY*"})["items"]
        assert {row["partno"] for row in rows if row["has_drawing"]} == {part}


def test_catalog_reads_last_good_after_source_failure(planning_handler, monkeypatch):  # noqa: F811
    handler = planning_handler
    before = handler._production_catalog.query_inventory({"search": "BUY*"})

    def unavailable(_name):
        raise FileNotFoundError("Synthetic source offline")

    monkeypatch.setattr(handler.reader, "_load_table", unavailable)
    assert handler.handle_refresh_data({})["offline"] is True
    assert handler._production_catalog.query_inventory({"search": "BUY*"}) == before
    assert handler._production_catalog.part_planning({"part_number": "BUY-BOLT"})["freshness"]["offline"] is True
