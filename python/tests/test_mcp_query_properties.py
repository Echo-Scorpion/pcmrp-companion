"""Regression properties for the older engineering read helper. Never open data or start a transport."""

from importlib.util import find_spec, module_from_spec
from itertools import product
from types import SimpleNamespace

import pytest


@pytest.fixture
def legacy_reader(tmp_path):
    pytest.importorskip("mcp")
    # The legacy entry point indexes manuals relative to __file__ on import. Load an
    # isolated module with an empty synthetic root and leave the normal module cache alone.
    spec = find_spec("mcp_server.server")
    module = module_from_spec(spec)
    module.__file__ = str(tmp_path / "python" / "mcp_server" / "server.py")
    spec.loader.exec_module(module)
    assert module.REPO_ROOT == tmp_path and not module.chapters
    return module


def test_engineering_numeric_reads_stop_at_the_exact_matching_prefix(legacy_reader):
    # Work in integer thousandths independently of the production decimal parser.
    scale = 2**53 * 1000
    values = (-scale - 1, -scale, -1, 0, 1, scale - 1, scale, scale + 1)

    def label(n):
        units, fraction = divmod(abs(n), 1000)
        return ("-" if n < 0 else "") + f"{units}.{fraction:03}"

    class Rows:
        fields = [SimpleNamespace(name="Qty")]

        def __init__(self, source):
            self.source = source
            self.count = 0

        def __iter__(self):
            for item in self.source:
                self.count += 1
                yield item

    comparisons = {">": int.__gt__, "<": int.__lt__, ">=": int.__ge__, "<=": int.__le__}
    for order, test, threshold, limit in product((values, values[::-1]), comparisons, values, (1, 2, 4, 9)):
        sequence = [{"Qty": label(qty), "position": i} for i, qty in enumerate(order)]
        wanted = [i for i, qty in enumerate(order) if comparisons[test](qty, threshold)][:limit]
        source = Rows(sequence)
        actual = legacy_reader._query_records(source, "qty", test, label(threshold), limit)
        assert actual == [sequence[index] for index in wanted]
        assert source.count == (wanted[-1] + 1 if len(wanted) == limit else len(sequence))


def test_engineering_manual_reloads_only_show_the_current_synthetic_shelf(legacy_reader, tmp_path):
    root = tmp_path / "data" / "knowledge-base"
    for version, mask in enumerate((7, 0, 5, 2, 4, 3, 6, 1, 0), 1):
        shelf = root / str(version)
        shelf.mkdir(parents=True)
        legacy_reader.CHAPTERS_DIR = shelf / "chapters"
        legacy_reader.SCHEMA_PATH = shelf / "schema.md"
        legacy_reader.INDEX_PATH = shelf / "index.md"
        legacy_reader.FAQ_PATH = shelf / "faq.md"
        word = "fixture" + str(version)
        if mask & 1:
            legacy_reader.CHAPTERS_DIR.mkdir()
            (legacy_reader.CHAPTERS_DIR / "guide.md").write_text("# Guide\n" + word, encoding="utf-8")
        if mask & 2:
            legacy_reader.SCHEMA_PATH.write_text(word, encoding="utf-8")
            legacy_reader.INDEX_PATH.write_text(word, encoding="utf-8")
        if mask & 4:
            legacy_reader.FAQ_PATH.write_text("### Q: " + word + "\nA: Example\nRef: Guide", encoding="utf-8")
        for _ in range(2):
            legacy_reader.load_data()
            assert list(legacy_reader.chapters.values()) == (["# Guide\n" + word] if mask & 1 else [])
            assert [text.strip() for _, _, text in legacy_reader.search_index] == ([word] if mask & 1 else [])
            assert legacy_reader.schema_text == legacy_reader.index_text == (word if mask & 2 else "")
            assert [entry["q"] for entry in legacy_reader.faq_entries] == ([word] if mask & 4 else [])
