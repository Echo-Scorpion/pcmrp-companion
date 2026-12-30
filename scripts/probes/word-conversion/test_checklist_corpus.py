"""Retained canary corpus has exact, stable admission decisions."""

from dataclasses import replace

import pytest
from checklist_canaries import fixtures
from docx_envelope import AdmissionError, Limits
from docx_transform import replace_admitted


@pytest.mark.parametrize("fixture", list(fixtures()), ids=lambda value: value.name)
def test_corpus_reasons(fixture, monkeypatch):
    calls = []
    monkeypatch.setattr("docx.Document", lambda *_: calls.append("parser"))
    with pytest.raises(AdmissionError, match=f"^{fixture.reason}$"):
        replace_admitted(fixture.data, (("{{SERIAL}}", "TEST-742"),), limits=replace(Limits(), **fixture.limits))
    assert calls == []


def test_corpus_keeps_prior_artifact_and_input_bytes(tmp_path):
    import json

    from checklist_corpus import run

    (tmp_path / "out").mkdir()
    run(tmp_path, {"test": True})
    result = json.loads((tmp_path / "corpus-result.json").read_text())
    assert result["outcome"] == "passed"
    assert result["generalParserCalls"] == 0
    assert result["priorArtifactPreserved"] and result["outputDirectoryEmpty"]
    assert len(result["fixtures"]) == 74
