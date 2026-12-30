from copy import deepcopy

import pytest
from management_recovery import collect_application_layers, select_recovery


def receipt(name, kind, **details):
    file = "companion-production-" + name + ".pmb"
    return {
        "uploadedUtc": "2026-11-16T16:02:00+00:00",
        "source": {
            "kind": kind,
            "file": file,
            "bytes": 45,
            "sha256": "a" * 64,
            "systemIdentifier": "123456789012",
            "createdUtc": "2026-11-16T16:00:00+00:00",
            **details,
        },
        "destination": {
            "name": file,
            "bytes": 45,
            "sha256": "A" * 64,
            "scopeCheckDenied": True,
            "session": 0,
            "itemId": "Cloud1",
        },
    }


def wal(index, *, timeline=1, raw_hash="b" * 64):
    segment = f"{timeline:08X}00000003{index:08X}"
    return receipt(f"123456789012-wal-{segment}-{raw_hash}", "wal", segment=segment, sourceSha256=raw_hash)


def test_selects_latest_covered_point_in_receipt_order_independently():
    base = receipt("base", "base", firstWalSegment="00000001000000030000003E", applicationWalThrough="3/3F001528")
    app = receipt("application-79", "application", walThrough="3/79054E18")
    future = receipt("application-7A", "application", walThrough="3/7A017088")
    segments = [wal(index) for index in range(0x3E, 0x7A)]
    found = select_recovery([future, *reversed(segments), base, app])
    assert found.base == base and found.application == app and found.wal == tuple(segments)
    with pytest.raises(ValueError, match="newer WAL timeline"):
        select_recovery([base, *segments, app, wal(0x7A, timeline=2)])


def test_recovery_uses_verified_lower_point_and_requires_base_coverage():
    base = receipt("base", "base", firstWalSegment="00000001000000030000003E", applicationWalThrough="3/3E001528")
    newer = receipt("application", "application", walThrough="3/40054E18")
    selected = select_recovery([base, wal(0x3E), wal(0x40), newer])
    assert selected.application == base and len(selected.wal) == 1
    with pytest.raises(ValueError, match="beyond contiguous archived WAL"):
        select_recovery([base, wal(0x40), newer])


def test_rejects_changed_receipt_and_duplicate_wal():
    base = receipt("base", "base", firstWalSegment="00000001000000030000003E", applicationWalThrough="3/3E001528")
    original = wal(0x3E)
    changed = deepcopy(original)
    changed["destination"]["sha256"] = "b" * 64
    with pytest.raises(ValueError, match="does not bind"):
        select_recovery([base, changed])
    altered_name = wal(0x3E, raw_hash="c" * 64)
    with pytest.raises(ValueError, match="Ambiguous"):
        select_recovery([base, original, altered_name])


def test_retained_receipt_history_does_not_expire_recovery_selection():
    base = receipt("base", "base", firstWalSegment="00000001000000030000003E", applicationWalThrough="3/3E001528")
    previous = [
        receipt(f"previous-{index}", "application", createdUtc="2026-11-15T00:00:00+00:00", walThrough="3/3D001528")
        for index in range(2500)
    ]
    latest = receipt("latest", "application", walThrough="3/3F001528")
    records = [*previous, base, wal(0x3E), wal(0x3F), latest]
    found = select_recovery(records, verified_predecessor=lambda _: base["source"]["file"])
    assert found.base == base
    assert found.application == latest
    assert len(found.wal) == 2
    records[0]["destination"]["sha256"] = "d" * 64
    with pytest.raises(ValueError, match="does not bind"):
        select_recovery(records)


def test_incomplete_newer_base_keeps_previous_usable_recovery_point():
    base = receipt("base", "base", firstWalSegment="00000001000000030000003E", applicationWalThrough="3/3E001528")
    newer = receipt(
        "base-newer",
        "base",
        createdUtc="2026-11-16T16:01:00+00:00",
        firstWalSegment="000000010000000300000042",
        applicationWalThrough="3/42001528",
    )
    assert select_recovery([newer, wal(0x3E), base]).base == base


def test_covered_newer_base_does_not_replace_the_application_chains_base():
    base = receipt("base", "base", firstWalSegment="00000001000000030000003E", applicationWalThrough="3/3E001528")
    newer = receipt(
        "base-newer",
        "base",
        createdUtc="2026-11-16T16:01:00+00:00",
        firstWalSegment="00000001000000030000003F",
        applicationWalThrough="3/3F001528",
    )
    application = receipt(
        "application",
        "application",
        createdUtc="2026-11-16T16:01:30+00:00",
        walThrough="3/40015428",
    )
    receipts = [base, newer, application, wal(0x3E), wal(0x3F), wal(0x40)]
    found = select_recovery(receipts, verified_predecessor=lambda _: base["source"]["file"])
    assert found.base == base
    assert found.application == application
    assert len(found.wal) == 3
    without_first_segment = [base, newer, application, wal(0x3F), wal(0x40)]
    still_covered = select_recovery(without_first_segment, verified_predecessor=lambda _: base["source"]["file"])
    assert still_covered.base == newer
    assert still_covered.application == newer


def test_tied_layers_from_two_bases_choose_the_newer_covered_base():
    base = receipt("base", "base", firstWalSegment="00000001000000030000003E", applicationWalThrough="3/3E001528")
    newer = receipt(
        "base-newer",
        "base",
        createdUtc="2026-11-16T16:01:00+00:00",
        firstWalSegment="00000001000000030000003F",
        applicationWalThrough="3/3F001528",
    )
    first = receipt("first-layer", "application", createdUtc="2026-11-16T16:01:30+00:00", walThrough="3/40015428")
    second = receipt("second-layer", "application", createdUtc="2026-11-16T16:01:30+00:00", walThrough="3/40015428")
    predecessors = {
        first["source"]["file"]: base["source"]["file"],
        second["source"]["file"]: newer["source"]["file"],
    }
    selected = select_recovery(
        [base, newer, first, second, wal(0x3E), wal(0x3F), wal(0x40)],
        verified_predecessor=lambda candidate: predecessors[candidate["source"]["file"]],
    )
    assert selected.base == newer
    assert selected.application == second


@pytest.mark.parametrize("watermark", ["3/3E001528", "3/3F001528"])
def test_selects_verified_successor_at_the_same_wal_position(watermark):
    base = receipt("base", "base", firstWalSegment="00000001000000030000003E", applicationWalThrough="3/3E001528")
    first = receipt("first-layer", "application", walThrough=watermark)
    second = receipt("second-layer", "application", walThrough=watermark)
    chain = {
        first["source"]["file"]: base["source"]["file"],
        second["source"]["file"]: first["source"]["file"],
    }
    receipts = [second, wal(0x3F), base, wal(0x3E), first]
    with pytest.raises(ValueError, match="requiring verified ancestry"):
        select_recovery(receipts)
    found = select_recovery(receipts, verified_predecessor=lambda layer: chain[layer["source"]["file"]])
    assert found.application == second

    def read_layer(layer, position):
        name = layer["source"]["file"]
        assert layer["source"].get("applicationWalThrough", watermark) == position
        return name, {"previous": chain.get(name)}

    by_name = {layer["source"]["file"]: layer for layer in receipts}
    verified = collect_application_layers(found, by_name, read_layer)
    assert [name for name, _ in verified] == [layer["source"]["file"] for layer in (second, first, base)]


@pytest.mark.parametrize(("shape", "message"), [("fork", "ambiguous ancestry"), ("cycle", "contains a cycle")])
def test_rejects_ambiguous_equal_position_layers(shape, message):
    base = receipt("base", "base", firstWalSegment="00000001000000030000003E", applicationWalThrough="3/3E001528")
    first = receipt("first-layer", "application", walThrough="3/3F001528")
    second = receipt("second-layer", "application", walThrough="3/3F001528")
    base_name, first_name, second_name = (layer["source"]["file"] for layer in (base, first, second))
    chain = {first_name: base_name, second_name: base_name}
    if shape == "cycle":
        chain = {first_name: second_name, second_name: first_name}
    with pytest.raises(ValueError, match=message):
        select_recovery(
            [base, first, second, wal(0x3F), wal(0x3E)],
            verified_predecessor=lambda layer: chain[layer["source"]["file"]],
        )


def test_cloud_receipt_requires_a_string_item_id():
    base = receipt("base", "base", firstWalSegment="00000001000000030000003E", applicationWalThrough="3/3E001528")
    original = wal(0x3E)
    original["destination"]["itemId"] = None
    with pytest.raises(ValueError, match="does not bind"):
        select_recovery([base, original])


@pytest.mark.parametrize(
    ("predecessor", "message"),
    [
        ("companion-production-second-layer.pmb", "contains a cycle"),
        ("companion-production-missing-layer.pmb", "missing its verified predecessor"),
        ("companion-production-future-layer.pmb", "moves backwards"),
    ],
)
def test_rejects_an_invalid_verified_application_chain(predecessor, message):
    base = receipt("base", "base", firstWalSegment="00000001000000030000003E", applicationWalThrough="3/3E001528")
    second = receipt("second-layer", "application", walThrough="3/3F001528")
    future = receipt("future-layer", "application", walThrough="3/40054E18")
    receipts = [second, future, wal(0x3F), base, wal(0x3E)]
    found = select_recovery(receipts)
    assert found.application == second
    by_name = {layer["source"]["file"]: layer for layer in receipts}
    with pytest.raises(ValueError, match=message):
        collect_application_layers(found, by_name, lambda *_: (None, {"previous": predecessor}))
