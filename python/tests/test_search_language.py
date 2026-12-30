"""Use the same acceptance examples as the desktop search fields."""

import json
from pathlib import Path

import pytest

from pcmrp.search import SearchQuery

CASES = json.loads((Path(__file__).resolve().parents[2] / "contracts/search-examples.json").read_text(encoding="utf8"))


@pytest.mark.parametrize(("query", "fields", "expected"), CASES)
def test_operator_search_examples(query, fields, expected):
    assert SearchQuery(query).matches(*fields) is expected
