"""Tests for search_assemblies IPC method."""

from pcmrp.snapshot import SnapshotManager


def _captured_matches_sqlite(query):
    from types import SimpleNamespace

    from pcmrp.snapshot_reader import SnapshotReader

    reader = SnapshotReader(":memory:")
    reader.snapshot.init_schema()
    records = [
        ("ASM-100", "Component Assembly *?[] Ééİi\nFrame", "A", "ASSEMBLY"),
        ("PUR-200", "Purchased Bolt", "P", "PURCHASED"),
        ("ASM-300", "A_A% bracket[!z] literal\\", "A", "ASSEMBLY"),
    ]
    reader.snapshot.conn.executemany(
        "INSERT INTO partmast (partno, descript, part_assy, parttype) VALUES (?, ?, ?, ?)", records
    )
    reader.snapshot.conn.commit()
    expected = reader.search_assemblies(query)
    capture = SimpleNamespace(
        bom_records=(),
        part_records={
            row[0]: dict(zip(("PARTNO", "DESCRIPT", "PART_ASSY", "PARTTYPE"), row, strict=True))
            | {"ONHAND": 0.0, "AREA2QTY": 0.0}
            for row in records
        },
    )
    try:
        with reader.use_capture(capture):
            assert reader.search_assemblies(query) == expected
    finally:
        reader.snapshot.conn.close()


def test_captured_assembly_patterns_preserve_sqlite_like_case_wildcards_and_literals():
    for query in (
        "",
        "   ",
        "component",
        "comp%assy",
        "comp%assembly",
        "A_A",
        "%",
        "_",
        "_a%",
        "*",
        "?",
        "[",
        "]",
        "[!z]",
        "\\",
        "É",
        "é",
        "İ",
        "i",
        "\nFrame",
        "PUR",
    ):
        _captured_matches_sqlite(query)


def test_captured_assembly_wildcards_complete_without_exponential_backtracking():
    import subprocess
    import sys

    script = (
        "from tests.test_search_assemblies import _captured_matches_sqlite; "
        "[_captured_matches_sqlite(q) for q in ['%'*24+'Z', '%A'*24+'Z', '_'*256, '%'*256]]"
    )
    result = subprocess.run([sys.executable, "-c", script], capture_output=True, timeout=2, check=False)
    assert result.returncode == 0, result.stderr.decode(errors="replace")


def test_search_assemblies_returns_only_assemblies():
    """search_assemblies should only return parts where part_assy = 'A'."""
    sm = SnapshotManager(":memory:")
    sm.init_schema()
    sm.conn.execute(
        "INSERT INTO partmast (partno, descript, part_assy, parttype) VALUES (?, ?, ?, ?)",
        ("ASM-100", "Test Assembly", "A", "ASSEMBLY"),
    )
    sm.conn.execute(
        "INSERT INTO partmast (partno, descript, part_assy, parttype) VALUES (?, ?, ?, ?)",
        ("PUR-200", "Purchased Bolt", "P", "PURCHASED"),
    )
    sm.conn.commit()

    results = sm.search_assemblies("100")
    assert len(results) == 1
    assert results[0]["partno"] == "ASM-100"

    results = sm.search_assemblies("PUR")
    assert len(results) == 0


def test_search_assemblies_empty_query_returns_all():
    """Empty query returns all assemblies (for loading full list on mount)."""
    sm = SnapshotManager(":memory:")
    sm.init_schema()
    sm.conn.execute(
        "INSERT INTO partmast (partno, descript, part_assy, parttype) VALUES (?, ?, ?, ?)",
        ("ASM-100", "Test Assembly", "A", "ASSEMBLY"),
    )
    sm.conn.execute(
        "INSERT INTO partmast (partno, descript, part_assy, parttype) VALUES (?, ?, ?, ?)",
        ("PUR-200", "Purchased Bolt", "P", "PURCHASED"),
    )
    sm.conn.commit()

    results = sm.search_assemblies("")
    assert len(results) == 1
    assert results[0]["partno"] == "ASM-100"


def test_search_assemblies_searches_description():
    sm = SnapshotManager(":memory:")
    sm.init_schema()
    sm.conn.execute(
        "INSERT INTO partmast (partno, descript, part_assy, parttype) VALUES (?, ?, ?, ?)",
        ("XYZ-999", "Weld Frame Assembly", "A", "WELD"),
    )
    sm.conn.commit()

    results = sm.search_assemblies("Weld Frame")
    assert len(results) == 1
    assert results[0]["partno"] == "XYZ-999"


def test_search_assemblies_respects_limit():
    """search_assemblies should respect the limit parameter."""
    sm = SnapshotManager(":memory:")
    sm.init_schema()
    for i in range(10):
        sm.conn.execute(
            "INSERT INTO partmast (partno, descript, part_assy, parttype) VALUES (?, ?, ?, ?)",
            (f"ASM-{i:03d}", f"Assembly {i}", "A", "ASSEMBLY"),
        )
    sm.conn.commit()

    results = sm.search_assemblies("ASM", limit=3)
    assert len(results) == 3


def test_search_assemblies_whitespace_query_returns_all():
    """Whitespace-only queries return all assemblies (same as empty)."""
    sm = SnapshotManager(":memory:")
    sm.init_schema()
    sm.conn.execute(
        "INSERT INTO partmast (partno, descript, part_assy, parttype) VALUES (?, ?, ?, ?)",
        ("ASM-100", "Test Assembly", "A", "ASSEMBLY"),
    )
    sm.conn.commit()

    results = sm.search_assemblies("   ")
    assert len(results) == 1
