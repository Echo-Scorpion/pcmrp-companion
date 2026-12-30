import hashlib
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest

from book_builder.service import practice_source as practice
from pcmrp.source_capture import CaptureError


def test_detached_preview_cannot_use_the_regular_practice_cluster(tmp_path):
    home = tmp_path / "PCMRPCompanion/Rehearsals/Companion-Preview/Home"
    assert practice.practice_port(home) == 15443
    for path in (tmp_path, home.parent, tmp_path / "Companion-Preview/Home"):
        assert practice.practice_port(path) == 15442


def test_source_is_the_whole_named_company_and_preserves_bytes(tmp_path, monkeypatch):
    monkeypatch.setattr(practice, "local_path", lambda p, **_: p)
    company = tmp_path / "UTEM-Practice"
    copied = tmp_path / "capture"
    company.mkdir()
    copied.mkdir()
    for table in practice.TABLES:
        (company / f"{table}.DBF").write_bytes(table.encode())
    (company / "BOM.FPT").write_bytes(b"component instructions")
    (company / "UNRELATED.DBF").write_bytes(b"outside the selected set")
    observed = practice._observe(company)
    assert practice._observe(company, copied) == observed
    assert {entry["name"] for entry in observed} == {f"{table}.DBF" for table in practice.TABLES} | {"BOM.FPT"}
    for entry in observed:
        assert hashlib.sha256((copied / entry["name"]).read_bytes()).hexdigest().upper() == entry["sha256"]


@pytest.mark.parametrize(
    ("projection", "expected_error"),
    [
        (practice.PARTMAST_PROJECTION, "changed between reads"),
        ("partmast-stock-targets-v2", "Copied practice files differ"),
        (None, "Copied practice files differ"),
    ],
)
def test_changed_second_read_keeps_the_published_revision(tmp_path, monkeypatch, projection, expected_error):
    monkeypatch.setattr(practice, "local_path", lambda p, **_: p)
    (tmp_path / "generations").mkdir()
    database = SimpleNamespace(source_instance=uuid4(), instance_id=uuid4())
    prior = Mock()
    prior.metadata.return_value = {"receipt": {"files": [{"name": "BOM.DBF", "sha256": "A"}]}}
    if projection is not None:
        prior.metadata.return_value["partMasterProjection"] = projection
    publications = Mock()
    publications.current.return_value = SimpleNamespace(generation=prior)
    monkeypatch.setattr(practice, "SourcePublications", lambda *args, **kwargs: publications)
    monkeypatch.setattr(practice, "_observe", Mock(side_effect=[[{"name": "BOM.DBF", "sha256": "A"}], []]))
    with pytest.raises(CaptureError, match=expected_error):
        practice._refresh(database, "operator", tmp_path, tmp_path)
    publications.publish.assert_not_called()
    assert list((tmp_path / "generations").iterdir()) == []


@pytest.mark.parametrize("failure", ["seal", "publish"])
def test_only_private_unpublished_capture_can_be_cleaned_up(tmp_path, monkeypatch, failure):
    monkeypatch.setattr(practice, "local_path", lambda p, **_: p)
    generations = tmp_path / "generations"
    retained = generations / "retained"
    retained.mkdir(parents=True)
    (retained / "source.txt").write_bytes(b"old")
    publications = Mock()
    publications.current.return_value = None
    publications.publish.side_effect = RuntimeError("publication outcome uncertain")
    monkeypatch.setattr(practice, "SourcePublications", lambda *args, **kwargs: publications)

    def observe(_company, destination=None):
        if destination is not None:
            (destination / "PARTMAST.DBF").write_bytes(b"x")
        return [{"name": "PARTMAST.DBF", "bytes": 1}]

    def seal(target, *_args, **_kwargs):
        (target / "snapshot.db").write_bytes(b"incomplete")
        if failure == "seal":
            raise RuntimeError("seal failed")
        return Mock()

    monkeypatch.setattr(practice, "_observe", observe)
    monkeypatch.setattr(practice, "_seal_reviewed_source", seal)
    db = SimpleNamespace(source_instance=uuid4(), instance_id=uuid4())
    with pytest.raises(RuntimeError, match="publication outcome uncertain|seal failed"):
        practice._refresh(db, "operator", tmp_path, tmp_path)
    assert (retained / "source.txt").read_bytes() == b"old"
    assert len(list(generations.iterdir())) == (2 if failure == "publish" else 1)


def test_repeat_capture_failures_back_off_without_skipping_a_new_request():
    assert [practice.retry_after_failure(n) for n in (1, 2, 3, 4, 5, 1000)] == [15, 60, 300, 900, 1800, 1800]
    assert practice.retry_after_failure(0) == 1800
