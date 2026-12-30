"""Exercise the read-only source and append-only engineering revisions through the signed service API."""

import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from hashlib import sha256
from uuid import uuid4

import psycopg
import pytest

from book_builder.service.bom_values import EngineeringBomLine
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, context, operations  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from tests.test_source_generation import prepare, receipt, source_files, write_table


@pytest.fixture
def engineering(operations, signing_key):  # noqa: F811
    def send(action, body, *, sid=ADMIN.sid, key=None):
        if action == "save":
            body = {"expected_context": context(operations, sid=sid), **body}
        return call(
            operations,
            signing_key,
            "/engineering/bom/" + action,
            body,
            sid=sid,
            command_id=(key or str(uuid4())) if action == "save" else "",
        )

    return send


def detail(send, parent, **kwargs):
    status, response = send("open", {"parent_part_number": parent}, **kwargs)
    assert status == 200
    return response["bom"]


def change(bom, **updates):
    original = bom["draft"] or {"revision": 0, "lines": bom["source_lines"]}
    return {
        "parent_part_number": bom["parent_part_number"],
        "expected_revision": original["revision"],
        "source_fingerprint": bom["source_fingerprint"],
        "lines": [{key: line[key] for key in EngineeringBomLine.model_fields} for line in original["lines"]],
        **updates,
    }


def component(part, quantity=1):
    return dict(
        line_id=uuid4().hex,
        part_number=part,
        item_number="001",
        quantity=quantity,
        reference="",
        effective_from=None,
        effective_to=None,
    )


def source(
    root,
    *,
    quantity,
    stock=0,
    revision="R1",
    captured_now=False,
    native_rows=None,
    routing=None,
    assemblies=(),
    stock_units=None,
    extra_parts=(),
):
    folder = root.parent / uuid4().hex
    files = source_files(folder, stock=stock)
    extra = folder / "engineering"
    extra.mkdir()
    units = {"COMP": "EA", **(stock_units or {})}
    write_table(
        extra,
        "PARTMAST",
        "PARTNO C(20); DESCRIPT C(30); PART_ASSY C(1); "
        "ONHAND N(12,2); ONORDER N(12,2); AREA2QTY N(12,2); REV_LEVEL C(6); UNIT C(6); POUNIT C(6); PORATIO N(12,4); MODELNO C(15)",
        [
            {
                "PARTNO": number,
                "PART_ASSY": "A" if number in assemblies else "P",
                "DESCRIPT": number,
                "REV_LEVEL": revision,
                "UNIT": units.get(number, "FT"),
                "POUNIT": units.get(number, "FT"),
                "PORATIO": 1,
                "ONHAND": stock,
            }
            for number in ("ROOT", "SUB", "LEAF", "COMP", "UTLN-TEST")
        ]
        + list(extra_parts),
    )
    native_fields = (
        "BOMNO C(20); BOMDESCRI C(40); PARTNO C(20); ITEMNO N(4,0); QTY N(12,4); PART_ASSY C(1); "
        "REFDESMEMO C(40); SDATE D; EDATE D; ALTPART1 C(20); STAGEBIN C(15); KEYID C(32)"
    )
    write_table(
        extra,
        "BOM",
        native_fields
        if native_rows is not None
        else "BOMNO C(20); PARTNO C(20); ITEMNO C(4); QTY N(12,2); REFDESMEMO C(40); SDATE C(10); EDATE C(10)",
        native_rows
        if native_rows is not None
        else [
            dict(BOMNO="root", PARTNO="Sub", ITEMNO="001", QTY=quantity, REFDESMEMO="Cut to length"),
            dict(BOMNO="root", PARTNO="SUB", ITEMNO="001", QTY=-1.5, SDATE="2027-01-01"),
            dict(BOMNO="root", PARTNO="LEAF", ITEMNO="009", QTY=2, EDATE="2020-01-01"),
        ],
    )
    if routing is not None:
        import dbf

        fields = "; ".join(["BOMNO C(31)"] + [f"COMMENT{i} C(78)" for i in range(1, 21)])
        with dbf.Table(str(extra / "RTMPLATE.DBF"), fields, codepage="cp1252") as table:
            for row in routing:
                table.append(row)
        # The fixture DBF writer strips leading spaces. Emit the actual fixed-width field bytes.
        with (extra / "RTMPLATE.DBF").open("r+b") as fixture:
            fixture.seek(8)
            start = int.from_bytes(fixture.read(2), "little")
            width = int.from_bytes(fixture.read(2), "little")
            for index, row in enumerate(routing):
                for slot in range(1, 21):
                    fixture.seek(start + index * width + 32 + (slot - 1) * 78)
                    fixture.write(row.get(f"COMMENT{slot}", "").encode("cp1252").ljust(78, b" "))
    files.update({path.name: path.read_bytes() for path in extra.iterdir()})
    capture = uuid4().hex
    encoded = json.loads(receipt(files, capture=capture))
    if captured_now:
        encoded["capturedAtUtc"] = datetime.now(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")
    return prepare(root / uuid4().hex, files, capture=capture, encoded=json.dumps(encoded).encode())


def publish(enrollment, **kwargs):
    _, sources, generations, _ = enrollment
    generation = source(generations, **kwargs)
    sources.publish(generation, expected_generation=sources.current().generation.generation_id)
    return generation


def test_warm_bom_open_uses_one_live_transaction(engineering, operations, policies, monkeypatch):  # noqa: F811
    publish(policies, quantity=1)
    first = detail(engineering, "ROOT")
    editor = operations.bom_editor
    transaction = editor.store.transaction
    reads = []

    def count(*args, **kwargs):
        reads.append(kwargs.get("write", False))
        return transaction(*args, **kwargs)

    monkeypatch.setattr(editor.store, "transaction", count)
    assert detail(engineering, "ROOT", sid=OPERATOR.sid) == first
    assert reads == [False]
    policies[3].execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (OPERATOR.sid,))
    with pytest.raises(Forbidden):
        detail(engineering, "ROOT", sid=OPERATOR.sid)
    assert reads == [False, False]
    publish(policies, quantity=2)
    assert detail(engineering, "ROOT")["source_lines"][0]["quantity"] == 2


@pytest.mark.parametrize("scenario", ["open", "twice", "save", "access_revoked"])
def test_bom_open_reselects_once_when_publication_wins(engineering, operations, policies, monkeypatch, scenario):  # noqa: F811
    first = publish(policies, quantity=1)
    old = detail(engineering, "ROOT")
    editor = operations.bom_editor
    load = editor._load_reader
    attempts = []

    def publish_between_selection_and_read(generation_id):
        reader = load(generation_id)
        attempts.append(generation_id)
        # Publish through an independent database connection after the reader
        # opens, before the request rechecks the current generation.
        if len(attempts) == 1 or (scenario == "twice" and len(attempts) == 2):
            publish(policies, quantity=len(attempts) + 1)
        elif scenario == "access_revoked" and len(attempts) == 2:
            policies[3].execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (OPERATOR.sid,))
        return reader

    monkeypatch.setattr(editor, "_load_reader", publish_between_selection_and_read)
    if scenario == "save":
        assert engineering("save", change(old)) == (409, {"error": "stale_bom"})
        assert attempts == [first.generation_id]
    elif scenario == "access_revoked":
        with pytest.raises(Forbidden):
            detail(engineering, "ROOT", sid=OPERATOR.sid)
        assert len(set(attempts)) == len(attempts) == 2
    else:
        status, result = engineering("open", {"parent_part_number": "ROOT"}, sid=OPERATOR.sid)
        if scenario == "open":
            assert status == 200 and result["bom"]["source_lines"][0]["quantity"] == 2
            assert result["bom"]["source_fingerprint"] != old["source_fingerprint"]
        else:
            assert (status, result) == (409, {"error": "stale_bom"})
        assert len(set(attempts)) == len(attempts) == 2
    assert policies[3].execute("SELECT count(*) FROM companion_service.preliminary_bom_revisions").fetchone() == (0,)


def test_raw_bom_dates_negative_duplicates_partial_numbers_and_provenance(engineering, policies):  # noqa: F811
    original = publish(policies, quantity=2.75)
    hashes = {p: sha256(p.read_bytes()).digest() for p in (original.directory / "source").iterdir()}
    bom = detail(engineering, "root", sid=OPERATOR.sid)
    assert detail(engineering, "SUB")["source_lines"] == []
    assert engineering("open", {"parent_part_number": "ROO"}) == (404, {"error": "not_found"})
    assert bom["source_revision"] == "R1" and bom["draft"] is None
    assert bom["review_queue_available"] is True
    rows = bom["source_lines"]
    assert [r["part_number"] for r in rows] == ["SUB", "SUB", "LEAF"]
    assert [r["quantity"] for r in rows] == [2.75, -1.5, 2]
    assert len({r["line_id"] for r in rows}) == 3
    assert (rows[0]["reference"], rows[1]["effective_from"], rows[2]["effective_to"]) == (
        "Cut to length",
        "2027-01-01",
        "2020-01-01",
    )
    assert all(r["unit"] == "FT" for r in rows)
    body = change(bom)
    body["lines"][0]["quantity"] = 6.25
    status, saved = engineering("save", body)
    assert status == 200
    assert saved["bom"]["source_lines"] == rows
    assert [r["quantity"] for r in saved["bom"]["draft"]["lines"]] == [6.25, -1.5, 2]
    assert hashes == {p: sha256(p.read_bytes()).digest() for p in (original.directory / "source").iterdir()}
    with original.open_reader() as (reader, _):
        assert reader.get_part("ROOT")["PART_ASSY"] == "P"
    # A stock refresh does not invalidate the draft basis.
    publish(policies, quantity=2.75, stock=14)
    same = detail(engineering, "ROOT", sid=OPERATOR.sid)
    assert same["source_fingerprint"] == bom["source_fingerprint"] and same["draft"] == saved["bom"]["draft"]
    # A structural change requires explicit restart from the current source.
    publish(policies, quantity=3)
    latest = detail(engineering, "ROOT")
    assert latest["source_fingerprint"] != latest["draft"]["source_fingerprint"]
    assert engineering("save", change(same))[0] == 409
    rebound = change(latest)
    rebound["lines"] = [{key: r[key] for key in EngineeringBomLine.model_fields} for r in latest["source_lines"]]
    assert engineering("save", rebound)[1]["bom"]["draft"]["revision"] == 2
    # A different official parent revision starts its own Preliminary series.
    publish(policies, quantity=3, revision="R2")
    assert detail(engineering, "ROOT")["draft"] is None
    assert policies[3].execute("SELECT count(*) FROM companion_service.preliminary_bom_revisions").fetchone() == (2,)


def test_bom_conflicts_retry_immutable_revisions_and_delegation(engineering, policies, policy_instance):  # noqa: F811
    bom = detail(engineering, "UTLN-TEST")
    command = change(bom)
    command["lines"][0]["quantity"] = 3
    key = str(uuid4())
    with pytest.raises(Forbidden):
        engineering("save", command, sid=OPERATOR.sid)
    owner = policies[3]
    owner.execute("UPDATE companion_service.principals SET edit_bom_drafts=true WHERE sid=%s", (OPERATOR.sid,))
    status, first = engineering("save", command, key=key, sid=OPERATOR.sid)
    assert status == 200 and first["bom"]["draft"]["actor_sid"] == OPERATOR.sid
    assert engineering("save", command, key=key, sid=OPERATOR.sid)[1] == first
    assert engineering("save", {**command, "lines": []}, key=key, sid=OPERATOR.sid) == (
        409,
        {"error": "changed_command"},
    )
    assert engineering("save", command) == (409, {"error": "stale_bom"})
    edits = [change(first["bom"], lines=[command["lines"][0] | {"quantity": qty}]) for qty in (2, 4)]
    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(lambda edit: engineering("save", edit)[0], edits)) == [200, 409]
    assert detail(engineering, "UTLN-TEST")["draft"]["revision"] == 2
    assert engineering("save", command, key=key, sid=OPERATOR.sid)[1] == first
    owner.execute("UPDATE companion_service.principals SET edit_bom_drafts=false WHERE sid=%s", (OPERATOR.sid,))
    with pytest.raises(Forbidden):
        engineering("save", command, key=key, sid=OPERATOR.sid)
    with policy_instance.connect() as runtime, pytest.raises(psycopg.errors.InsufficientPrivilege):
        runtime.execute("DELETE FROM companion_service.preliminary_bom_revisions")


def test_draft_cycles_across_source_and_shared_edits_are_rejected(engineering, policies):  # noqa: F811
    publish(policies, quantity=1)
    initial = detail(engineering, "ROOT")
    original = engineering("save", change(initial))[1]["bom"]["draft"]
    assert not original["lines"][0]["has_children"]
    sub = detail(engineering, "SUB")

    def put(bom, part):
        return engineering("save", change(bom, lines=[component(part)]))

    assert put(sub, "UNKNOWN") == (400, {"error": "invalid_bom_component"})
    assert put(sub, "SUB") == (400, {"error": "recursive_bom"})
    assert put(sub, "ROOT") == (400, {"error": "recursive_bom"})
    assert put(sub, "LEAF")[0] == 200
    leaf = detail(engineering, "LEAF")
    assert put(leaf, "SUB") == (400, {"error": "recursive_bom"})
    reopened = detail(engineering, "ROOT")
    assert reopened["source_lines"][0]["has_children"]
    assert reopened["draft"]["lines"][0] == original["lines"][0] | {"has_children": True}
    assert policies[3].execute(
        "SELECT lines->0->'has_children' FROM companion_service.preliminary_bom_revisions WHERE parent_part_number='ROOT'"
    ).fetchone() == (False,)
    bad_date = component("LEAF") | {"effective_from": "2026-02-31"}
    assert engineering("save", change(detail(engineering, "SUB"), lines=[bad_date])) == (
        400,
        {"error": "invalid_bom_component"},
    )
