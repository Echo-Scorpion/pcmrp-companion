"""Unchanged, validated policy bytes retain one canonical identity through a worker handoff."""

import hashlib
import json
import os
from dataclasses import replace
from datetime import date, datetime
from decimal import Decimal

import pytest
from pilot_tests.test_service_policy import baseline

from book_builder.service.policy_values import LeadOverride, Override
from book_builder.service.view_protocol import ViewMessages


def test_encoding_is_reused_only_by_the_same_frozen_rows():
    current = baseline()
    retained = current.encoded()
    assert current.encoded() is retained
    for field, changed in (
        ("overrides", (current.overrides[0].model_copy(update={"notes": "niño"}),)),
        ("part_types", (current.part_types[0].model_copy(update={"color": "#000000"}), *current.part_types[1:])),
        ("lead_overrides", (LeadOverride(part_number="NEW", lead_days=12),)),
    ):
        successor = current.model_copy(update={field: changed})
        expected = json.dumps(successor.model_dump(mode="json"), sort_keys=True, separators=(",", ":")).encode()
        assert successor.encoded() == expected != retained
        assert successor.digest == hashlib.sha256(expected).hexdigest()
        assert successor.encoded() is successor.encoded()
        assert current.encoded() is retained
        assert set(dict(successor)) == set(type(successor).model_fields)


def test_handoff_converts_policy_in_one_pass_and_preserves_the_historical_scalar_format(monkeypatch):
    policy = baseline()
    expected = policy.overrides[0].model_dump()
    monkeypatch.setattr(Override, "model_dump", lambda *_: pytest.fail("One Python serialization per override"))
    inputs = policy.inputs()
    row = inputs.configuration.overrides["COMP"]
    assert row == expected
    assert type(row["is_raw_material"]) is int
    assert type(inputs.configuration.part_types[0]["is_work_order"]) is int
    purchase = {
        "value": Decimal("0.095"),
        "when": datetime(2026, 12, 13, 8, 0),
        "expected": date(2026, 12, 14),
        "description": None,
    }
    changed = replace(inputs, purchase_orders=(purchase,)).frozen_copy()
    assert dict(changed.purchase_orders[0]) == {
        "value": 0.095,
        "when": "2026-12-13T08:00:00",
        "expected": "2026-12-14",
        "description": None,
    }
    with pytest.raises(ValueError):
        replace(inputs, configuration=replace(inputs.configuration, overrides={"P": {"notes": []}})).frozen_copy()


def test_detached_planning_inputs_can_be_shared_but_replacements_must_be_frozen_again():
    inputs = baseline().inputs()
    assert inputs.frozen_copy() is inputs
    row = {"name": "Blue", "value": True}
    changed = replace(inputs, configuration=replace(inputs.configuration, part_types=(row,)))
    pinned = changed.frozen_copy()
    row["name"] = "Green"
    assert pinned.configuration.part_types[0] == {"name": "Blue", "value": 1}
    with pytest.raises(TypeError):
        pinned.configuration.overrides["COMP"]["notes"] = "new"
    row["value"] = []
    with pytest.raises(ValueError):
        changed.frozen_copy()


@pytest.mark.skipif(os.name != "nt", reason="Windows worker message transport")
def test_worker_only_accepts_the_exact_canonical_policy_file(tmp_path):
    messages = ViewMessages(tmp_path)
    policy = baseline()
    messages.write_policy(policy)
    path = tmp_path / "policy.json"
    assert path.read_bytes() == policy.encoded()
    assert messages.read_policy(policy.digest) == policy
    with pytest.raises(ValueError):
        messages.read_policy("0" * 64)
    for corrupted in (policy.encoded() + b" ", b'{"extra":42}', policy.encoded()[:-1] + b',"lead_overrides":[]}'):
        path.write_bytes(corrupted)
        with pytest.raises(ValueError):
            messages.read_policy(hashlib.sha256(corrupted).hexdigest())


@pytest.mark.skipif(os.name != "nt", reason="Windows worker message transport")
def test_worker_reuses_only_matching_rows_and_checks_the_whole_replacement(tmp_path):
    messages = ViewMessages(tmp_path)
    current = baseline()
    original = current.overrides[0]
    added = original.model_copy(update={"part_number": "BEFORE", "notes": "niño"})
    new = current.model_copy(update={"overrides": (added, original)})
    messages.write_policy(new)
    updated = messages.read_policy(new.digest, previous=current)
    assert updated.encoded() == new.encoded()
    assert updated.overrides[1] is original
    assert updated.overrides[0] == added
    with pytest.raises(ValueError):
        messages.read_policy(current.digest, previous=current)
    path = tmp_path / "policy.json"
    for damaged in (new.encoded() + b" ", new.encoded()[:-1] + b',"lead_overrides":[]}'):
        path.write_bytes(damaged)
        with pytest.raises(ValueError):
            messages.read_policy(hashlib.sha256(damaged).hexdigest(), previous=current)


def test_saved_policy_revalidates_changes_even_if_primitive_values_compare_equal():
    current = baseline()
    payload = json.loads(current.encoded())
    assert payload["overrides"][0]["is_raw_material"] is False
    for change in ({"is_raw_material": 0.0}, {"ticket_type": "Unknown"}, {"extra": None}, {"part_number": []}):
        updated = dict(payload, overrides=[payload["overrides"][0] | change])
        with pytest.raises(ValueError):
            type(current).from_revision(json.dumps(updated), previous=current)
    edited = dict(payload, overrides=[payload["overrides"][0] | {"notes": "new"}])
    replacement = type(current).from_revision(json.dumps(edited), previous=current)
    assert replacement.overrides[0].notes == "new"
    assert replacement.digest != current.digest
    assert current == baseline()
    assert type(current).from_revision(json.dumps(dict(payload, overrides=[])), previous=current).overrides == ()
    with pytest.raises(ValueError):
        type(current).from_revision(json.dumps(dict(payload, overrides=payload["overrides"] * 2)), previous=current)
