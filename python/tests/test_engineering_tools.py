"""Synthetic knowledge-base queries must stay bounded and preserve exact filters."""

from types import SimpleNamespace

import pytest

from kb_builder.split_chapters import find_heading_in_markdown, split_markdown


def test_short_headings_and_section_numbers_split_at_the_actual_heading():
    markdown = "Preamble\n# Intro\nfirst\n## 14.7 Stock\nsecond\n"
    assert find_heading_in_markdown(markdown, "Intro") == markdown.index("# Intro")
    assert find_heading_in_markdown(markdown, "14.7 Different wording") == markdown.index("## 14.7")
    result = split_markdown(
        markdown, [{"title": "Intro", "filename": "intro.md"}, {"title": "14.7 Stock", "filename": "stock.md"}]
    )
    assert result == {"intro.md": "# Intro\nfirst\n", "stock.md": "## 14.7 Stock\nsecond\n"}


@pytest.fixture
def engineering_server():
    pytest.importorskip("mcp", reason="Optional engineering dependency is not installed")
    from mcp_server import server

    return server


def test_query_stops_parsing_after_requested_matches(engineering_server):
    consumed = []

    class Source:
        fields = [SimpleNamespace(name="ID")]

        def __iter__(self):
            for number in range(10000):
                consumed.append(number)
                yield {"ID": number}

    rows = engineering_server._query_records(Source(), "ID", ">=", "3", 2)
    assert rows == [{"ID": 3}, {"ID": 4}]
    assert consumed == [0, 1, 2, 3, 4]


def test_query_compares_large_integers_exactly_and_matches_blank_fields(engineering_server):
    class Source:
        fields = [SimpleNamespace(name="QTY")]

        def __iter__(self):
            return iter([{"QTY": 9007199254740993}, {"QTY": None}])

    assert engineering_server._query_records(Source(), "QTY", ">", "9007199254740992", 20) == [
        {"QTY": 9007199254740993}
    ]
    assert engineering_server._query_records(Source(), "QTY", "==", "", 20) == [{"QTY": None}]


def test_reloading_knowledge_base_does_not_duplicate_sections_or_faq(engineering_server, tmp_path, monkeypatch):
    server = engineering_server
    chapters = tmp_path / "chapters"
    chapters.mkdir()
    (chapters / "synthetic.md").write_text("# Synthetic\nInventory drawing\n")
    faq = tmp_path / "faq.md"
    faq.write_text("### Q: Synthetic question\nA: Synthetic answer\nRef: synthetic.md\n")
    monkeypatch.setattr(server, "CHAPTERS_DIR", chapters)
    monkeypatch.setattr(server, "FAQ_PATH", faq)
    monkeypatch.setattr(server, "SCHEMA_PATH", tmp_path / "missing-schema.md")
    monkeypatch.setattr(server, "INDEX_PATH", tmp_path / "missing-index.md")
    server.load_data()
    first = server.pcmrp_search("inventory")
    server.load_data()
    assert len(server.search_index) == len(server.faq_entries) == 1
    assert server.pcmrp_search("inventory") == first
    assert server.schema_text == server.index_text == ""
