"""Opening a small Engineering BOM must not walk every unrelated assembly."""

from types import SimpleNamespace

from book_builder.service.bom_analysis import BomGraph, reverse_usage
from book_builder.service.bom_design import DesignSource
from book_builder.service.bom_editor import source_structure
from book_builder.service.bom_source import EngineeringSource
from book_builder.service.bom_workspace import catalog
from book_builder.service.bom_workspace_values import DiscoverBoms
from pilot_tests.test_service_policy import baseline
from pilot_tests.test_source_publication import generation


def test_find_boms_defers_category_projection_until_after_paging(tmp_path):
    root = tmp_path / "generations"
    root.mkdir()
    source = generation(root, stock=-2)
    db = SimpleNamespace(execute=lambda *args: [])
    with source.open_reader() as (reader, _):
        engineering = EngineeringSource(reader)
        engineering.select_policy(baseline())
        queries = []
        reader.snapshot.conn.set_trace_callback(queries.append)
        first = catalog(db, engineering, DiscoverBoms(action="discover", filter="inventory", limit=1))
        assert first["total"] == 2
        assert first["rows"][0]["part_number"] == "COMP"
        assert first["rows"][0]["part_category"] == "CNC Plasma"
        assert not [sql for sql in queries if "from bom" in sql.lower()]
        # The match falls after the first unfiltered page. Resolve only its
        # display badge if no type name can match the typed number.
        number = catalog(db, engineering, DiscoverBoms(action="discover", filter="inventory", query="UTLN*", limit=1))
        assert number["total"] == 1
        assert number["rows"][0]["part_number"] == "UTLN-TEST"
        assert number["rows"][0]["part_category"] == "ASSEMBLY"
        assert not [sql for sql in queries if "from bom" in sql.lower() and "where bomno" not in sql.lower()]
        for criteria in ({"query": "UTLN & ASSEMBLY"}, {"category": "assembly"}, {"offset": 1}):
            page = catalog(db, engineering, DiscoverBoms(action="discover", filter="inventory", **criteria))
            assert [row["part_number"] for row in page["rows"]] == ["UTLN-TEST"]
            assert page["rows"][0]["part_category"] == "ASSEMBLY"
        named = catalog(db, engineering, DiscoverBoms(action="discover", filter="inventory", query="*pla* & *nc*"))
        assert [row["part_number"] for row in named["rows"]] == ["COMP"]
        updated = baseline()
        engineering.select_policy(
            updated.model_copy(
                update={
                    "overrides": (updated.overrides[0].model_copy(update={"ticket_type": "Retained custom"}),),
                }
            )
        )
        custom = catalog(db, engineering, DiscoverBoms(action="discover", filter="inventory", query="*custom"))
        assert [row["part_number"] for row in custom["rows"]] == ["COMP"]
        design = DesignSource(engineering, {"NEW": {"DESCRIPT": "Aerial"}}, {"NEW": "Prototype"})
        newer = catalog(db, design, DiscoverBoms(action="discover", filter="inventory", query="aerial & proto*"))
        assert [row["part_number"] for row in newer["rows"]] == ["NEW"]
        original = catalog(db, design, DiscoverBoms(action="discover", filter="inventory", query="*custom"))
        assert [row["part_number"] for row in original["rows"]] == ["COMP"]


def test_analysis_reuses_only_native_occurrences_and_dated_edges_within_this_source(tmp_path):
    from datetime import date, timedelta

    root = tmp_path / "generations"
    root.mkdir()
    source = generation(root, stock=-2)
    day = date(2026, 12, 13)
    with source.open_reader() as (reader, _):
        engineering = EngineeringSource(reader)
        engineering.select_policy(baseline())
        reference, lines = source_structure(engineering, "UTLN-TEST")
        original = BomGraph(engineering, {}, {})
        received, projection = original.source("UTLN-TEST")
        assert received["source_fingerprint"] == reference["source_fingerprint"]
        assert list(projection) == lines
        first = reverse_usage(original, "COMP", day)
        assert first[0] and first[0][0]["line_id"] == lines[0].line_id
        queries = []
        reader.snapshot.conn.set_trace_callback(queries.append)
        # A Preliminary can hide a parent in this request only.
        overlay = BomGraph(engineering, {"UTLN-TEST": ()}, {})
        assert not reverse_usage(overlay, "COMP", day)[0]
        fresh = BomGraph(engineering, {}, {})
        assert reverse_usage(fresh, "COMP", day) == first
        assert fresh.source("UTLN-TEST")[0]["source_fingerprint"] == reference["source_fingerprint"]
        assert not any("from bom " in f"{sql.lower()} " or "from sales " in sql.lower() for sql in queries)
        reverse_usage(fresh, "COMP", day + timedelta(days=1))
        assert any("from bom" in sql.lower() for sql in queries)


def test_engineering_reads_only_the_requested_parents_and_invalidates_on_a_new_policy(tmp_path):
    root = tmp_path / "generations"
    root.mkdir()
    source = generation(root, stock=-2)
    with source.open_reader() as (reader, _):
        catalog = EngineeringSource(reader)
        queries = []
        reader.snapshot.conn.set_trace_callback(queries.append)
        policy = baseline()
        catalog.select_policy(policy)
        assert catalog.categories.get("COMP") == "CNC Plasma"
        assert catalog.categories.get("UNKNOWN", "") == ""
        assert not [sql for sql in queries if "from bom" in sql.lower()]
        assert catalog.categories["UTLN-TEST"] == "ASSEMBLY"
        assert catalog.categories["UTLN-TEST"] == "ASSEMBLY"
        edges = [sql for sql in queries if "from bom" in sql.lower()]
        assert len(edges) == 1 and "where bomno" in edges[0].lower()

        forced = policy.overrides[0].model_copy(update={"is_raw_material": True})
        catalog.select_policy(policy.model_copy(update={"overrides": (forced,)}))
        assert catalog.categories.get("UTLN-TEST") == "FAB"
        assert catalog.categories.get("COMP") == "CNC Plasma"
        assert len([sql for sql in queries if "from bom" in sql.lower()]) == 2


def test_default_assembly_page_reads_descriptions_only_for_visible_matching_revisions():
    described = []

    class Master(dict):
        def get(self, key, default=None):
            if key == "DESCRIPT":
                described.append(self["PARTNO"])
            return super().get(key, default)

    parts = {
        number: Master(PARTNO=number, PART_ASSY=kind, REV_LEVEL="A", DESCRIPT=number)
        for number, kind in (("P0", "P"), ("A1", "A"), ("P2", "P"), ("A3", "A"))
    }
    reader = SimpleNamespace(
        parts=parts,
        categories={},
        parents_with_components=lambda _: {"A1", "A3"},
    )

    def rows(statement, *_):
        if "max(revision)" in statement:
            return [
                {"parent_part_number": "P0", "source_revision": "OLD", "revision": 1},
                {"parent_part_number": "P2", "source_revision": "A", "revision": 2},
            ]
        return []

    db = SimpleNamespace(execute=rows)
    for descending, offset, expected in ((False, 1, "A3"), (True, 2, "A1")):
        described.clear()
        page = catalog(
            db,
            reader,
            DiscoverBoms(action="discover", filter="assemblies", limit=1, offset=offset, descending=descending),
        )
        assert page["total"] == 3
        assert [row["part_number"] for row in page["rows"]] == [expected]
        assert described == [expected]

    draft = catalog(db, reader, DiscoverBoms(action="discover", filter="assemblies", descending=True, limit=1))
    assert draft["rows"][0]["part_number"] == "P2"
    assert draft["rows"][0]["draft_revision"] == 2


def test_number_pages_reuse_source_order_but_always_overlay_current_engineering_work(tmp_path):
    class CountMasterPasses(dict):
        scans = 0

        def __iter__(self):
            self.scans += 1
            return super().__iter__()

    root = tmp_path / "generations"
    root.mkdir()
    source = generation(root, stock=-2)
    drafts = []
    events = []

    def rows(statement, *_):
        if "max(revision)" in statement:
            return drafts
        if "action=ANY" in statement:
            return events
        return []

    def page(reader, scope="assemblies", **criteria):
        query = DiscoverBoms(action="discover", filter=scope, **criteria)
        return catalog(SimpleNamespace(execute=rows), reader, query)

    with source.open_reader() as (reader, _):
        engineering = EngineeringSource(reader)
        engineering.parts["COMP"]["PART_ASSY"] = "P"
        engineering.select_policy(baseline())
        master = engineering.parts = CountMasterPasses(engineering.parts)
        assert page(engineering)["total"] == 1
        assert page(engineering, "inventory")["total"] == 2
        assert page(engineering, "all")["total"] == 1
        master.scans = 0
        series = master["COMP"]["REV_LEVEL"] or ""
        drafts.append(dict(parent_part_number="COMP", source_revision="other", revision=1))
        assert page(engineering)["total"] == 1
        drafts.append(dict(parent_part_number="COMP", source_revision=series, revision=2))
        drafts.append(dict(parent_part_number="DOES-NOT-EXIST", source_revision="", revision=1))
        events.append(
            dict(parent_part_number="COMP", source_revision=series, revision=2, status="approved", action="approve")
        )
        events.append(
            dict(parent_part_number="REQ", source_revision="", revision=0, status="requested", action="request_part")
        )
        overlay = DesignSource(engineering, {"NEW": {"PART_ASSY": "A"}}, {"NEW": "Prototype"})
        result = page(overlay)
        assert result["total"] == 3
        assert [r["part_number"] for r in result["rows"]] == ["COMP", "NEW", "UTLN-TEST"]
        assert result["rows"][0]["draft_revision"] == 2
        assert result["rows"][0]["status"] == "approved"
        assert result["rows"][1]["part_category"] == "Prototype"
        assert page(overlay, offset=1, descending=True, limit=1)["rows"] == result["rows"][1:2]
        assert page(overlay, offset=3, descending=True)["rows"] == []
        assert [r["part_number"] for r in page(overlay, "inventory")["rows"]] == ["COMP", "NEW", "REQ", "UTLN-TEST"]
        assert [r["part_number"] for r in page(overlay, "all")["rows"]] == [
            "COMP",
            "DOES-NOT-EXIST",
            "REQ",
            "UTLN-TEST",
        ]
        events.clear()
        drafts.clear()
        assert page(engineering)["total"] == 1
        assert page(engineering, "inventory")["total"] == 2
        assert page(engineering, "all")["total"] == 1
        assert master.scans == 0


def test_new_designs_merge_into_large_number_pages_without_resorting_the_master(tmp_path):
    class IndexedOrder:
        def __init__(self, values):
            self.values = values
            self.visits = 0

        def __len__(self):
            return len(self.values)

        def __getitem__(self, i):
            self.visits += 1
            return self.values[i]

    root = tmp_path / "generations"
    root.mkdir()
    source = generation(root, stock=-2)
    db = SimpleNamespace(execute=lambda *args: [])
    with source.open_reader() as (reader, _):
        engineering = EngineeringSource(reader)
        engineering.parts.update({f"P{i:04d}": {"PART_ASSY": "A"} for i in range(800)})
        engineering.select_policy(baseline())
        overlay = DesignSource(engineering, {n: {"PART_ASSY": "A"} for n in ("p0312", "P0312A", "P0312B")}, {})
        original = DiscoverBoms(action="discover", filter="assemblies", offset=313, limit=6)
        catalog(db, engineering, original)
        order = engineering.assembly_order = IndexedOrder(engineering.assembly_order)
        page = catalog(db, overlay, original)
        assert [r["part_number"] for r in page["rows"]] == ["P0312", "p0312", "P0312A", "P0312B", "P0313", "P0314"]
        assert order.visits < 60
        assert catalog(db, engineering, original)["total"] == page["total"] - 3


def test_merged_number_windows_match_full_sort_at_page_edges():
    from book_builder.service.bom_workspace import _number_window

    order = ("A", "B", "Z")
    candidates = {"0", "a", "AA", "B", "C", "D", "Z1"}
    for descending in (False, True):
        reference = sorted(set(order) | candidates, key=lambda n: (n.casefold(), n), reverse=descending)
        for limit in (1, 2, 5, 20):
            for offset in range(len(reference) + 2):
                query = SimpleNamespace(offset=offset, limit=limit, descending=descending)
                page, total = _number_window(order, candidates, query)
                assert total == len(reference)
                assert page == reference[offset : offset + limit]
