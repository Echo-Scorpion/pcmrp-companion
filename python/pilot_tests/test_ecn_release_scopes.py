"""An ECN and its native release enrollment must name the same operation and part."""

import json
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from book_builder.service.bom_production_transport import ReleaseUnavailable, parse_window, production_request


def test_window_format_is_explicit_and_never_upgrades_an_existing_enrollment():
    now = datetime.now(UTC).replace(microsecond=0)
    stamp = "%Y-%m-%dT%H:%M:%SZ"
    row = dict(
        schema="companion-ecn-release-production-1",
        release_scope="create_part",
        instance_id=str(uuid4()),
        source_instance_id=str(uuid4()),
        target_id=str(uuid4()),
        writer_sha256="A" * 64,
        data_path="D:\\Detached",
        data_identity="12345678:0123456789ABCDEF",
        service_sid="S-1-5-18",
        window_start_utc=now.strftime(stamp),
        window_end_utc=(now + timedelta(hours=1)).strftime(stamp),
        allowed_parent="PART",
        company_label="Test",
    )

    def parse(config):
        return parse_window(json.dumps(config), row["instance_id"], row["source_instance_id"], "PART", now)

    assert parse(row)[0] == row
    for invalid in (
        row | {"schema": "companion-bom-release-production-1"},
        row | {"release_scope": "all"},
        {k: v for k, v in row.items() if k != "release_scope"},
    ):
        with pytest.raises(ValueError):
            parse(invalid)


def test_transport_requires_exact_operation_and_expected_state():
    def request(scope, operation, **fields):
        return production_request("PART", "A" * 64, operation, uuid4(), "PART", scope=scope, **fields)

    created = dict(expected=None, desired={"description": "new"})
    edited = dict(expected={"description": "old"}, desired={"description": "new"})
    populated = dict(expected={"kind": "A", "rows": []}, desired={"rows": [{}]})
    assert request("create_part", "apply_master", **created)["expected"] is None
    assert request("edit_part", "recover_master", **edited)["expected"] == edited["expected"]
    assert request("first_bom", "apply", **populated)["operation"] == "apply"
    assert request("new_bom", "recover", new_master={"unit": "EA"}, **populated)["operation"] == "recover_design"
    for scope, op, fields in (
        ("existing_bom", "apply_master", created),
        ("existing_bom", "apply", populated),
        ("edit_part", "apply_master", created),
        ("create_part", "apply_master", edited),
        ("create_part", "inspect", {}),
        ("first_bom", "apply", populated | {"expected": {"kind": "P", "rows": []}}),
        ("new_bom", "apply", populated),
        ("new_bom", "inspect_master", {}),
    ):
        with pytest.raises(ReleaseUnavailable):
            request(scope, op, **fields)


def test_first_part_conversion_and_identity_edit_windows_are_separate():
    part = {"description": "Plate", "unit": "EA", "kind": "P", "location": "A2"}

    def request(scope, operation, **payload):
        return production_request("NEW", "A" * 64, operation, uuid4(), "NEW", scope=scope, **payload)

    bom = dict(expected={"kind": "P", "rows": []}, desired={"rows": [{}]}, convert_master=part)
    assert request("convert_first_bom", "apply", **bom)["convert_master"] == part
    for scope in ("existing_bom", "first_bom", "new_bom", "create_part", "edit_part", "edit_part_identity"):
        with pytest.raises(ReleaseUnavailable):
            request(scope, "apply", **bom)
    for op in ("inspect", "inspect_master"):
        assert request("convert_first_bom", op)["operation"] == op
    with pytest.raises(ReleaseUnavailable):
        request("convert_first_bom", "apply", **(bom | {"convert_master": None}))
    edited = dict(expected=part, desired=part | {"kind": "A", "unit": "BX"})
    assert request("edit_part_identity", "apply_master", **edited)["desired"]["unit"] == "BX"
    for scope in ("edit_part", "convert_first_bom", "create_part"):
        with pytest.raises(ReleaseUnavailable):
            request(scope, "apply_master", **edited)
