"""Prove a shared component can diverge for one serial on the disposable practice dataset."""

from copy import deepcopy
from decimal import Decimal
import hashlib
import json
import os
from pathlib import Path
from uuid import uuid4, uuid5

from dbfread import DBF
import pytest

from test_practice_writer import build, detached_company, qualification_files, run


pytestmark = pytest.mark.skipif(
    os.environ.get("PCMRP_BOM_WRITER_QUALIFICATION") != "1" or not os.environ.get("PCMRP_SERIAL_BOM_FIXTURE"),
    reason="Requires an explicitly selected four-part fixture on the disposable scratch clone",
)


def read_native(data, numbers):
    """Read actual DBF records and memo contents, independently of VFPOLEDB or Companion."""
    result = {number: {"rows": [], "header": None} for number in numbers}
    masters = {}
    for row in DBF(str(data / "PARTMAST.DBF")):
        number = row["PARTNO"]
        if number in numbers:
            assert number not in masters
            masters[number] = row["DESCRIPT"]
            result[number].update(kind=row["PART_ASSY"], revision=row["REVLEVEL"])
    for row in DBF(str(data / "BOM.DBF")):
        parent = row["BOMNO"]
        if parent in numbers:
            entry = dict(row)
            # An absent FoxPro memo block decodes to None in dbfread and empty text in VFPOLEDB.
            entry["REFDESMEMO"] = row["REFDESMEMO"] or ""
            for name in ("SDATE", "EDATE"):
                entry[name] = row[name].isoformat() if row[name] else None
            entry["QTY"] = format(Decimal(str(row["QTY"])), ".4f")
            result[parent]["rows"].append(entry)
    for record in result.values():
        # The provider and the Engineering source both order equal item numbers by physical record.
        record["rows"].sort(key=lambda r: r["ITEMNO"])
    for row in DBF(str(data / "RTMPLATE.DBF")):
        number = row["BOMNO"]
        if number in numbers:
            assert result[number]["header"] is None
            result[number]["header"] = [row[f"COMMENT{n}"] for n in range(1, 21)]
    assert set(masters) == set(numbers)
    return result, masters


def test_only_selected_serial_changes():
    root, _ = qualification_files()
    # A logical removal preserves FoxPro UNIQUE index tombstones. Start each
    # new serial qualification with an independent copy of the enrolled practice company.
    data = detached_company(root.parent / "UTEM-Practice")
    fixture = Path(os.environ["PCMRP_SERIAL_BOM_FIXTURE"])
    assert fixture.resolve(strict=True).parent == root
    chosen = json.loads(fixture.read_text(encoding="utf-8-sig"))
    serial, sibling, shared, variant = (chosen[k] for k in ("serial", "sibling", "shared", "variant"))
    numbers = {serial, sibling, shared, variant}
    assert len(numbers) == 4

    work = root / ("serial-" + uuid4().hex)
    work.mkdir()
    journal = work / "journal"
    journal.mkdir()
    exe = build(root, work)
    initial, master_descriptions = read_native(data, numbers)
    assert all(initial[number]["kind"] == "A" for number in numbers)
    assert initial[shared]["rows"] and not initial[variant]["rows"] and initial[variant]["header"] is None
    for parent in (serial, sibling):
        assert sum(r["PARTNO"] == shared for r in initial[parent]["rows"]) == 1
        assert all(r["PARTNO"] != variant for r in initial[parent]["rows"])
    assert len({r["BOMDESCRI"] for r in initial[serial]["rows"]}) == 1

    def inspect(number):
        response = run(exe, data, journal, "inspect", str(uuid4()), parent=number)
        assert response["status"] == "observed", (number, response)
        return response["observed"]

    def release(number, before, desired):
        identity = uuid4()
        target = {"expected": before, "desired": desired}
        first = run(exe, data, journal, "apply", str(identity), parent=number, **target)
        assert first["status"] == "applied", (number, first)
        retry = run(exe, data, journal, "recover", str(identity), parent=number, **target)
        assert retry["status"] == "already_applied", (number, retry)
        assert first["observed"] == retry["observed"] == inspect(number)
        return identity, first["observed"]

    assert {n: inspect(n) for n in numbers} == initial
    variant_design = deepcopy(initial[shared]["rows"])
    for row in variant_design:
        row.update(BOMNO=variant, BOMDESCRI=master_descriptions[variant], KEYID="")
    variant_design[0]["QTY"] = format(Decimal(variant_design[0]["QTY"]) + Decimal("1"), ".4f")
    comments = deepcopy(initial[shared]["header"]) or [""] * 20
    comments[19] = "Serial-specific qualification " + serial
    variant_id, child = release(variant, initial[variant], {"rows": variant_design, "header": comments})
    for index, row in enumerate(child["rows"]):
        assert row == {**variant_design[index], "KEYID": uuid5(variant_id, str(index)).hex.upper()}
    assert not {r["KEYID"] for r in child["rows"]}.intersection(r["KEYID"] for r in initial[shared]["rows"])

    serial_design = deepcopy(initial[serial]["rows"])
    selected = next(r for r in serial_design if r["PARTNO"] == shared)
    selected.update(PARTNO=variant, PART_ASSY="A", PARTDESC=master_descriptions[variant])
    _, redirected = release(serial, initial[serial], {"rows": serial_design, "header": initial[serial]["header"]})
    assert redirected["rows"] == serial_design
    assert [r["KEYID"] for r in redirected["rows"]] == [r["KEYID"] for r in initial[serial]["rows"]]
    after, master_after = read_native(data, numbers)
    assert after == {**initial, variant: child, serial: redirected}
    assert master_after == master_descriptions
    assert all(inspect(n) == after[n] for n in numbers)

    def digest(state):
        return hashlib.sha256(json.dumps(state, sort_keys=True, separators=(",", ":")).encode()).hexdigest()

    # Keep the private evidence independent of the repository. It records the exact identities and digests.
    proof = {
        **chosen, "before": {n: digest(initial[n]) for n in numbers}, "after": {n: digest(after[n]) for n in numbers},
        "variant_rows": len(child["rows"]), "redirected_item": selected["ITEMNO"], "redirected_key": selected["KEYID"],
        "serial_rows": len(after[serial]["rows"]), "sibling_rows": len(after[sibling]["rows"]),
    }
    # Return the disposable copy to its original active records by distinctly identified native releases.
    release(serial, redirected, {"rows": initial[serial]["rows"], "header": initial[serial]["header"]})
    release(variant, child, {"rows": [], "header": None})
    assert read_native(data, numbers)[0] == initial
    assert all(inspect(n) == initial[n] for n in numbers)
    (work / "verified-serial-scope.json").write_text(json.dumps(proof, indent=2), encoding="utf-8")
