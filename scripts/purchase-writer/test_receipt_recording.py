"""Exercise complete receiving observations in an isolated temporary Windows profile."""

import hashlib
import json
import os
import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta

import pytest
import receipt_recording as recording
from receipt_qualification import QualificationError, compare
from test_order_revisions import check as compare_edits
from test_order_revisions import observed as revision_steps
from test_receipt_qualification import LINE, capture, inspection

pytestmark = pytest.mark.skipif(os.name != "nt", reason="Windows-only practice enrollment")


@pytest.fixture
def enrolled(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    company = "trial01"
    home = tmp_path / "PCMRPCompanion"
    root = home / "Rehearsals/PO305" / company
    data = root / "UTEM-Practice"
    data.mkdir(parents=True)
    (home / "ReleaseValidation").mkdir()
    events, rows = inspection()
    cuts = [capture(tmp_path, i, row) for i, row in enumerate(rows)]
    for name, image in cuts[0].tables.items():
        (data / f"{name}.DBF").write_bytes(image)
    (data / "PCMRP.EXE").write_bytes(b"fixture, never executed")
    files = {p.name: [p.stat().st_size, hashlib.sha256(p.read_bytes()).hexdigest()] for p in data.iterdir()}
    proof = json.dumps(dict(complete=True, independentFiles=True, files=files)).encode()
    (root / "verified-working-copy.json").write_bytes(proof)
    times = iter(datetime(2026, 12, 17, 15, tzinfo=UTC) + timedelta(minutes=i) for i in range(20))
    monkeypatch.setattr(recording, "_now", lambda: next(times))
    rec = recording.Recording(company, hashlib.sha256(proof).hexdigest(), "inspection1")
    return rec, data, cuts, events


def _install(data, cut):
    for name, image in cut.tables.items():
        (data / f"{name}.DBF").write_bytes(image)


@pytest.mark.parametrize("case", ["folder", "owner", "file", "missing", "journal", "unreadable"])
def test_unprotected_existing_archive_refused_before_open(enrolled, monkeypatch, case):
    import win32security as security

    rec, data, cuts, _ = enrolled
    if case == "folder":
        rec.path.parent.mkdir(mode=0o700)
        previous = None
        target = rec.path.parent
    else:
        previous = rec.record(None)
        _install(data, cuts[1])
        target = rec.path
        if case == "journal":
            target = rec.path.with_name(rec.path.name + "-journal")
            target.touch()
    original = security.GetFileSecurity
    before = {p: p.read_bytes() for p in rec.path.parent.iterdir()}

    def unsafe(path, flags):
        # Only modify the in-memory descriptor, never access on disk.
        descriptor = original(path, flags)
        if os.fspath(path) == os.fspath(target):
            if case == "unreadable":
                raise security.error(5, "GetFileSecurity", "Access denied")
            everyone = security.CreateWellKnownSid(security.WinWorldSid)
            if case == "owner":
                descriptor.SetSecurityDescriptorOwner(everyone, False)
            elif case == "missing":
                descriptor.SetSecurityDescriptorDacl(True, None, False)
            else:
                acl = descriptor.GetSecurityDescriptorDacl()
                acl.AddAccessAllowedAce(security.ACL_REVISION, 1, everyone)
                descriptor.SetSecurityDescriptorDacl(True, acl, False)
        return descriptor

    monkeypatch.setattr(security, "GetFileSecurity", unsafe)
    with pytest.raises(QualificationError, match="archive_permissions"):
        rec.record(previous)
    if previous:
        with pytest.raises(QualificationError, match="archive_permissions"):
            with rec.replay(previous) as images:
                next(images)
    assert {p: p.read_bytes() for p in rec.path.parent.iterdir()} == before


def test_captures_replay_with_original_numbers_and_no_source_edits(enrolled):
    rec, data, cuts, events = enrolled
    expected = None
    for cut in cuts:
        _install(data, cut)
        before = {p: (p.read_bytes(), p.stat().st_mtime_ns) for p in data.iterdir()}
        expected = rec.record(expected)
        assert before == {p: (p.read_bytes(), p.stat().st_mtime_ns) for p in data.iterdir()}
    assert rec.head() == expected
    with rec.replay(expected) as images:
        actual = compare(LINE, events, images)
    assert (actual.receipts, actual.transfers, actual.corrections, actual.debits) == (2, 1, 1, 1)
    assert (actual.usable, actual.held, actual.rejected, actual.on_order) == (4, 0, 2, 0)
    assert actual.receipt_freight == 8 and actual.freight_difference == 0
    assert not actual.refresh_matched
    with rec.replay(expected) as images:
        for i, image in enumerate(images):
            assert all(image.tables[name].readonly for name in image.tables)
            assert {name: bytes(v) for name, v in image.tables.items()} == cuts[i].tables
    with closing(sqlite3.connect(rec.path)) as db:
        assert db.execute("SELECT count(*) FROM chunks").fetchone()[0] < len(cuts) * 4


def test_unchanged_observation_and_stale_operator_reply_do_not_extend_history(enrolled):
    rec, data, cuts, _ = enrolled
    first = rec.record(None)
    with pytest.raises(QualificationError, match="unchanged"):
        rec.record(first)
    _install(data, cuts[1])
    with pytest.raises(QualificationError, match="predecessor"):
        rec.record(None)
    with pytest.raises(QualificationError, match="predecessor"):
        rec.record("0" * 64)
    assert rec.head() == first
    second = rec.record(first)
    with pytest.raises(QualificationError, match="predecessor"):
        rec.record(first)
    assert second != first and rec.head() == second


@pytest.mark.parametrize("bad", ["partial", "missing", "changed", "full", "linked", "clock"])
def test_failed_capture_preserves_the_verified_predecessor(enrolled, monkeypatch, bad):
    rec, data, cuts, _ = enrolled
    first = rec.record(None)
    _install(data, cuts[1])
    file = data / "RECEIVE.DBF"
    if bad == "partial":
        file.write_bytes(file.read_bytes()[:-4])
    if bad == "missing":
        file.unlink()
    if bad == "linked":
        os.link(file, data / "linked-copy")
    if bad == "clock":
        monkeypatch.setattr(recording, "_now", lambda: datetime(2026, 12, 16, tzinfo=UTC))
    if bad in ("changed", "full"):
        original = recording._save_table

        def interfere(db, path):
            table = original(db, path)
            if path == file:
                if bad == "full":
                    raise OSError("synthetic out of space")
                file.write_bytes(cuts[2].tables["RECEIVE"])
            return table

        monkeypatch.setattr(recording, "_save_table", interfere)
    with pytest.raises((ValueError, OSError)):
        rec.record(first)
    assert rec.head() == first
    with rec.replay(first) as images:
        assert [bytes(c.tables["RECEIVE"]) for c in images] == [cuts[0].tables["RECEIVE"]]


@pytest.mark.parametrize(
    "case", ["wrong_pin", "wrong_key", "missing_row", "wrong_body", "damaged", "lost", "wrong_head"]
)
def test_replay_refuses_an_incomplete_or_unpinned_recording(enrolled, case):
    rec, data, cuts, _ = enrolled
    first = rec.record(None)
    _install(data, cuts[1])
    end = rec.record(first)
    if case == "wrong_pin":
        marker = data.parent / "verified-working-copy.json"
        marker.write_bytes(marker.read_bytes() + b" ")
        with pytest.raises(QualificationError, match="copy_seal"):
            rec.record(end)
        return
    if case == "wrong_key":
        other = recording.Recording(rec.company, rec.pin, "other")
        other.path.write_bytes(rec.path.read_bytes())
        rec = other
    elif case == "wrong_head":
        end = first
    else:
        with closing(sqlite3.connect(rec.path)) as conn, conn:
            conn.execute(
                {
                    "missing_row": "DELETE FROM observations WHERE seq=1",
                    "wrong_body": "UPDATE observations SET body=zeroblob(32) WHERE seq=1",
                    "damaged": "UPDATE chunks SET payload=x'00'",
                    "lost": "DELETE FROM chunks",
                }[case]
            )
    with pytest.raises(QualificationError):
        with rec.replay(end) as images:
            for _ in images:
                pass


@pytest.mark.parametrize("name", ["..", "D:/unknown", "x/y", "a:b", "a.b", "trial01 ", "", "NUL", "wrong\\folder"])
def test_no_arbitrary_destination_or_source(enrolled, name):
    rec, *_ = enrolled
    with pytest.raises(QualificationError):
        recording.Recording(name, rec.pin, rec.series)
    with pytest.raises(QualificationError):
        recording.Recording(rec.company, rec.pin, name)


def test_corrupt_predecessor_does_not_heal_itself_on_the_next_observation(enrolled):
    rec, data, cuts, _ = enrolled
    first = rec.record(None)
    _install(data, cuts[1])
    old = hashlib.sha256(cuts[0].tables["RECEIVE"]).hexdigest()
    with closing(sqlite3.connect(rec.path)) as db, db:
        db.execute("DELETE FROM chunks WHERE digest = ?", (old,))
    with pytest.raises(QualificationError, match="missing_chunk"):
        rec.record(first)
    assert rec.head() == first


def test_truncated_history_cannot_restart_through_a_lost_reply(enrolled):
    rec, data, cuts, _ = enrolled
    first = rec.record(None)
    _install(data, cuts[1])
    with closing(sqlite3.connect(rec.path)) as db, db:
        db.execute("DELETE FROM observations")
    with pytest.raises(QualificationError, match="missing_observations"):
        rec.record(None)
    with pytest.raises(QualificationError, match="missing_observations"):
        rec.head()
    with pytest.raises(QualificationError):
        with rec.replay(first) as images:
            next(images)


def test_noncurrent_proof_cannot_enroll_an_unrelated_native_program(enrolled):
    rec, data, *_ = enrolled
    (data / "PCMRP.EXE").write_bytes(b"different synthetic executable")
    with pytest.raises(QualificationError, match="wrong_program"):
        rec.record(None)
    assert not rec.path.exists()


def test_release_check_does_not_require_the_source_to_remain_present(enrolled):
    rec, data, cuts, _ = enrolled
    head = rec.record(None)
    data.rename(data.parent / "offline")
    with rec.replay(head) as images:
        saved = next(images)
        assert bytes(saved.tables["PURCHASE"]) == cuts[0].tables["PURCHASE"]
    with pytest.raises(ValueError):
        bytes(saved.tables["PURCHASE"])


def test_readback_includes_deleted_records_and_checks_all_blocks(enrolled, monkeypatch):
    rec, data, cuts, _ = enrolled
    monkeypatch.setattr(recording, "_BLOCK", 256)
    image = bytearray(cuts[1].tables["RECEIVE"])
    image[int.from_bytes(image[8:10], "little")] = 42
    (data / "RECEIVE.DBF").write_bytes(image)
    head = rec.record(None)
    with rec.replay(head) as images:
        assert bytes(next(images).tables["RECEIVE"]) == bytes(image)
    with closing(sqlite3.connect(rec.path)) as db, db:
        last = hashlib.sha256(image[-(len(image) % 256 or 256) :]).hexdigest()
        assert db.execute("UPDATE chunks SET payload=zeroblob(1) WHERE digest=?", (last,)).rowcount == 1
    with pytest.raises(QualificationError, match="invalid_chunk"):
        with rec.replay(head) as images:
            next(images)


def test_two_collectors_cannot_both_claim_same_saved_step(enrolled, monkeypatch):
    rec, data, cuts, _ = enrolled
    first = rec.record(None)
    _install(data, cuts[1])
    original = recording._save_table
    blocked = []

    def contend(db, path):
        if not blocked:
            with pytest.raises(sqlite3.OperationalError, match="locked"):
                rec.record(first)
            blocked.append(True)
        return original(db, path)

    monkeypatch.setattr(recording, "_save_table", contend)
    second = rec.record(first)
    with rec.replay(second) as images:
        assert [c.capture_id for c in images] == [first, second]
    assert blocked == [True]


def test_cli_recovers_the_last_id_without_an_extra_step(enrolled, monkeypatch, capsys):
    rec, data, cuts, _ = enrolled
    arguments = ["receipt_recording", "--company", rec.company, "--pin", rec.pin, "--series", rec.series]

    def run(*args):
        monkeypatch.setattr("sys.argv", [*arguments, *args])
        recording.main()
        return capsys.readouterr().out.strip()

    assert run("--first") == f"Saved observation {rec.head()}"
    first = rec.head()
    _install(data, cuts[1])
    assert run("--after", first) == f"Saved observation {rec.head()}"
    second = rec.head()
    with pytest.raises(SystemExit):
        run("--after", first)
    assert "unexpected_predecessor" in capsys.readouterr().err
    assert run("--head") == f"Last saved observation {second}"
    assert run("--verify", second) == "Complete observations checked 2"


@pytest.mark.parametrize("mode", ["drop_last", "swap", "change"])
def test_changed_history_cannot_be_mistaken_for_an_earlier_commit(enrolled, mode):
    rec, data, cuts, _ = enrolled
    first = rec.record(None)
    _install(data, cuts[1])
    second = rec.record(first)
    with closing(sqlite3.connect(rec.path)) as db, db:
        if mode == "drop_last":
            db.execute("DELETE FROM observations WHERE seq=2")
        elif mode == "swap":
            db.execute("UPDATE observations SET seq=-seq")
            db.execute("UPDATE observations SET seq=seq+3")
        else:
            db.execute("UPDATE observations SET body=zeroblob(1) WHERE seq=2")
    with pytest.raises(QualificationError):
        rec.head()
    with pytest.raises(QualificationError):
        with rec.replay(second) as images:
            next(images)
    with pytest.raises(QualificationError):
        rec.record(first)


def test_condensed_capture_is_bound_to_private_lab_and_independent_files(enrolled):
    rec, data, *_ = enrolled
    marker = data.parent / "verified-working-copy.json"
    proof = json.loads(marker.read_bytes())
    proof["independentFiles"] = False
    raw = json.dumps(proof).encode()
    marker.write_bytes(raw)
    with pytest.raises(QualificationError, match="unverified_copy"):
        recording.Recording(rec.company, hashlib.sha256(raw).hexdigest(), rec.series).record(None)
    assert not rec.path.exists()


def test_closed_amendment_history_preserves_the_saved_receiver(enrolled, tmp_path):
    rec, data, *_ = enrolled
    steps = tmp_path / "amendments"
    steps.mkdir()
    head = None
    for cut in revision_steps(steps):
        _install(data, cut)
        head = rec.record(head)
    with rec.replay(head) as images:
        assert compare_edits(images) == (4, 8, 0)
