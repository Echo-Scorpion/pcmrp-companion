"""Registry edits keep source and policy references valid under replay/refresh."""

# Imported pytest fixtures are intentionally injected by parameter name.
# ruff: noqa: F811

import json
from hashlib import sha256
from uuid import uuid4

import dbf
import pytest
from pydantic import ValidationError

from book_builder.service.part_types import CreatePartType, DeletePartType, TypeDefinition, TypePatch, UpdatePartType
from book_builder.service.policy import Classification, ClassifyParts
from book_builder.service.store import Forbidden, StoreConflict
from pilot_tests.test_inventory_admission import admitted, sign, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, context, operations  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, counts, policies  # noqa: F401
from pilot_tests.test_source_publication import generation, store  # noqa: F401
from tests.test_source_generation import prepare, source_files


def create(revision=1, **fields):
    return CreatePartType(
        command_id=uuid4(),
        expected_revision=revision,
        value=TypeDefinition(name="OUTSOURCE", color="#987654", **fields),
    )


def test_registry_create_patch_rename_delete_and_replay(operations, policies):  # noqa: F811
    policy = operations.inventory.policy
    command = create()
    assert policy.create_type(ADMIN, command).status == "applied"
    patch = UpdatePartType(
        command_id=uuid4(),
        expected_revision=2,
        name="OUTSOURCE",
        changes=TypePatch(description="Vendor work", is_work_order=True),
    )
    assert policy.update_type(ADMIN, patch).status == "applied"
    assert policy.read(ADMIN).values.part_types[-1].color == "#987654"
    rename = UpdatePartType(
        command_id=uuid4(), expected_revision=3, name="OUTSOURCE", changes=TypePatch(new_name=" external ")
    )
    assert policy.update_type(ADMIN, rename).status == "applied"
    delete = DeletePartType(command_id=uuid4(), expected_revision=4, name="EXTERNAL")
    result = policy.delete_type(ADMIN, delete)
    assert result.status == "applied"
    # Retained results do not depend on source files still being available.
    policy._sources = None
    assert policy.delete_type(ADMIN, delete) == result
    assert policy.create_type(ADMIN, command).revision == 2
    assert len(policy.read(ADMIN).values.part_types) == 2
    assert counts(policies[3]) == (5, 4, 4, 5)


def test_builtin_duplicate_and_in_use_rejections_are_retained(operations):
    policy = operations.inventory.policy
    assert (
        policy.delete_type(ADMIN, DeletePartType(command_id=uuid4(), expected_revision=1, name="FAB")).reason
        == "builtin_part_type"
    )
    assert (
        policy.update_type(
            ADMIN,
            UpdatePartType(command_id=uuid4(), expected_revision=1, name="FAB", changes=TypePatch(new_name="OTHER")),
        ).reason
        == "builtin_part_type"
    )
    duplicate = CreatePartType(
        command_id=uuid4(), expected_revision=1, value=TypeDefinition(name=" cnc plasma ", color="#123456")
    )
    assert policy.create_type(ADMIN, duplicate).reason == "duplicate_part_type"
    delete = DeletePartType(command_id=uuid4(), expected_revision=1, name="CNC Plasma")
    result = policy.delete_type(ADMIN, delete)
    assert result.reason == "part_type_in_use"
    policy.classify(
        ADMIN,
        ClassifyParts(
            command_id=uuid4(), expected_revision=1, parts=(Classification(part_number="COMP", ticket_type=None),)
        ),
    )
    assert policy.delete_type(ADMIN, delete) == result
    assert policy.read(ADMIN).revision == 2


def test_renaming_override_type_preserves_all_other_fields(operations):
    policy = operations.inventory.policy
    before = policy.read(ADMIN).values.overrides[0]
    command = UpdatePartType(
        command_id=uuid4(), expected_revision=1, name="CNC Plasma", changes=TypePatch(new_name="LASER")
    )
    assert policy.update_type(ADMIN, command).status == "applied"
    after = policy.read(ADMIN).values.overrides[0]
    assert after.model_dump() == before.model_dump() | {"ticket_type": "LASER"}


def test_sourcing_edit_replay_rename_reclassify_and_reset_on_the_shared_query(operations, signing_key):
    preconditions = {"expected_context": context(operations)}

    def patch(name, fields, revision, key):
        return call(
            operations,
            signing_key,
            "/policy/part-types/update",
            preconditions | {"expected_revision": str(revision), "name": name, "changes": fields},
            command_id=key,
        )

    def sizing():
        _, result = call(
            operations, signing_key, "/inventory/query", {"search": "COMP", "include_purchase_sizing": True}
        )
        row = result["result"]["items"][0]
        assert row["to_make"] == 7
        return row["purchase_sizing"]["status"]

    def values():
        return call(operations, signing_key, "/policy")[1]["values"]

    original = values()
    assert all("sourcing" not in row for row in original["part_types"])
    assert sizing() == "make_in_house"  # Native A, no explicit setting.
    key = str(uuid4())
    first = patch("CNC Plasma", {"sourcing": "buy"}, 1, key)
    assert first[0] == 200 and sizing() == "unknown_pack"  # Buy; fixture has no supplier lot.
    assert patch("CNC Plasma", {"sourcing": "buy"}, 1, key) == first
    assert patch("CNC Plasma", {"new_name": "VENDOR"}, 2, str(uuid4()))[0] == 200
    assert values()["part_types"][1]["sourcing"] == "buy" and sizing() == "unknown_pack"
    changed = preconditions | {"expected_revision": "3", "parts": [{"part_number": "COMP", "ticket_type": "FAB"}]}
    assert call(operations, signing_key, "/policy/classifications", changed, command_id=str(uuid4()))[0] == 200
    assert sizing() == "make_in_house"
    assert patch("VENDOR", {"sourcing": "auto"}, 4, str(uuid4()))[0] == 200
    assert "sourcing" not in values()["part_types"][1]
    assert operations.inventory.policy.retained_values(1).model_dump(mode="json") == original


def test_pre_sourcing_create_and_patch_keep_their_saved_request_fingerprints(operations, policies):
    service = operations.inventory.policy
    owner = policies[3]
    create_id, patch_id = uuid4(), uuid4()
    prior_requests = [
        (
            "create_part_type",
            CreatePartType,
            {"expected_revision": 1, "command_id": str(create_id), "value": {"name": "QA", "color": "#123456"}},
        ),
        (
            "update_part_type",
            UpdatePartType,
            {"expected_revision": 2, "command_id": str(patch_id), "name": "QA", "changes": {"description": "sample"}},
        ),
    ]
    for operation, model, request in prior_requests:
        fingerprint = sha256(
            json.dumps([operation, request], sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest()
        command = model.model_validate_json(json.dumps(request))
        submit = service.create_type if operation == "create_part_type" else service.update_type
        receipt = submit(ADMIN, command)
        assert receipt.status == "applied"
        saved = owner.execute(
            "SELECT fingerprint FROM companion_service.policy_commands WHERE actor_sid=%s AND command_id=%s",
            (ADMIN.sid, request["command_id"]),
        ).fetchone()[0]
        assert saved == fingerprint
        assert submit(ADMIN, command) == receipt
    assert service.read(ADMIN).revision == 3


def test_workflow_preferences_follow_a_type_across_old_commands_and_keep_planning_payloads_compatible(
    operations, policies, signing_key
):
    from book_builder.service.policy_values import WORKFLOW_FIELDS

    service = operations.inventory.policy
    owner = policies[3]

    def catalog():
        response = call(operations, signing_key, "/policy", sid=OPERATOR.sid)[1]
        assert response["workflow_settings"] is True
        return {item["name"]: item for item in response["values"]["part_types"]}

    def patch(name, revision, **fields):
        return UpdatePartType(command_id=uuid4(), name=name, expected_revision=revision, changes=TypePatch(**fields))

    original = catalog()
    assert all(not WORKFLOW_FIELDS.intersection(row) for row in original.values())
    command = create(show_in_mrp=False, shortage_destination="drawings")
    receipt = service.create_type(ADMIN, command)
    assert receipt.status == "applied" and service.create_type(ADMIN, command) == receipt
    assert catalog()["OUTSOURCE"]["shortage_destination"] == "drawings"
    change = patch("OUTSOURCE", 2, show_in_shortages=False)
    assert service.update_type(ADMIN, change).status == "applied"
    assert service.update_type(ADMIN, patch("OUTSOURCE", 2, shortage_destination="settings")).status == "stale_revision"
    assert service.update_type(ADMIN, change.model_copy(update={"changes": TypePatch(show_in_mrp=True)})).status == (
        "changed_command"
    )
    # These exact legacy requests contain no presentation fields. The database
    # follows the new canonical name and never revives a deleted type's settings.
    assert service.update_type(ADMIN, patch("OUTSOURCE", 3, new_name=" external ")).status == "applied"
    item = catalog()["EXTERNAL"]
    assert (item["show_in_mrp"], item["show_in_shortages"], item["shortage_destination"]) == (False, False, "drawings")
    assert "OUTSOURCE" not in catalog()
    assert (
        service.update_type(ADMIN, patch("EXTERNAL", 4, description="Updated with older desktop")).status == "applied"
    )
    assert catalog()["EXTERNAL"]["description"] == "Updated with older desktop"
    assert service.update_type(ADMIN, patch("EXTERNAL", 5, show_in_mrp=True, shortage_destination="auto")).status == (
        "applied"
    )
    item = catalog()["EXTERNAL"]
    assert "shortage_destination" not in item and "show_in_mrp" not in item and item["show_in_shortages"] is False
    assert service.delete_type(
        ADMIN, DeletePartType(command_id=uuid4(), expected_revision=6, name="EXTERNAL")
    ).status == ("applied")
    assert service.create_type(ADMIN, create(7)).status == "applied"
    assert not WORKFLOW_FIELDS.intersection(catalog()["OUTSOURCE"])
    assert owner.execute(
        "SELECT revision FROM companion_service.part_type_workflow_versions ORDER BY revision"
    ).fetchall() == [(2,), (3,), (4,), (6,), (7,)]
    for revision, payload, digest in owner.execute(
        "SELECT revision,payload,sha256 FROM companion_service.policy_versions"
    ):
        assert all(not WORKFLOW_FIELDS.intersection(row) for row in payload["part_types"])
        assert service.retained_values(revision).digest == digest
    assert service.retained_values(2).digest == service.retained_values(3).digest


def raw_generation(root):
    directory = root.parent / uuid4().hex
    source_files(directory)
    table = dbf.Table(str(directory / "PARTMAST.DBF"))
    table.open(dbf.READ_WRITE)
    table.add_fields("PARTTYPE C(20)")
    dbf.write(table[1], PARTTYPE="OUTSOURCE")
    table.close()
    return prepare(
        root / uuid4().hex, {path.name: path.read_bytes() for path in directory.iterdir()}, capture=uuid4().hex
    )


def test_raw_source_reference_blocks_delete_and_rename_even_when_overridden(operations, policies):
    policy = operations.inventory.policy
    _, sources, root, _ = policies
    source = raw_generation(root)
    sources.publish(source, expected_generation=sources.current().generation.generation_id)
    policy.create_type(ADMIN, create())
    # COMP's explicit CNC Plasma override hides its raw OUTSOURCE name today.
    delete = DeletePartType(command_id=uuid4(), expected_revision=2, name="OUTSOURCE")
    assert policy.delete_type(ADMIN, delete).reason == "source_part_type_in_use"
    rename = UpdatePartType(
        command_id=uuid4(), expected_revision=2, name="OUTSOURCE", changes=TypePatch(new_name="EXTERNAL")
    )
    assert policy.update_type(ADMIN, rename).reason == "source_part_type_in_use"


def test_competing_source_publication_cannot_bypass_checked_references(operations, policies, monkeypatch):
    policy = operations.inventory.policy
    _, sources, root, _ = policies
    policy.create_type(ADMIN, create())
    next_source = raw_generation(root)
    original = policy._source_guard

    def race(actor, command):
        guarded = original(actor, command)
        sources.publish(next_source, expected_generation=guarded[0])
        return guarded

    monkeypatch.setattr(policy, "_source_guard", race)
    delete = DeletePartType(command_id=uuid4(), expected_revision=2, name="OUTSOURCE")
    assert policy.delete_type(ADMIN, delete).reason == "source_changed"
    assert policy.read(ADMIN).revision == 2


def test_operator_and_missing_source_cannot_remove_types(operations, policies):
    policy = operations.inventory.policy
    command = DeletePartType(command_id=uuid4(), expected_revision=1, name="CNC Plasma")
    before = counts(policies[3])
    with pytest.raises(Forbidden):
        policy.delete_type(OPERATOR, command)
    policy._sources = None
    with pytest.raises(StoreConflict, match="verified source"):
        policy.delete_type(ADMIN, command)
    assert counts(policies[3]) == before


@pytest.mark.parametrize(
    "changes",
    [
        {},
        {"color": "red"},
        {"is_builtin": False},
        {"sort_order": True},
        {"description": None},
        {"new_name": " "},
        {"default_lead_time_days": -1},
    ],
)
def test_patch_rejects_ambiguous_or_forged_fields(changes):
    with pytest.raises(ValidationError):
        TypePatch.model_validate(changes)


def test_new_http_routes_validate_and_preserve_patch_fields(operations, signing_key):  # noqa: F811
    preconditions = {"expected_context": context(operations), "expected_revision": "1"}
    body = preconditions | {"value": {"name": "PAINT", "color": "#123456"}}
    key = str(uuid4())
    assert call(operations, signing_key, "/policy/part-types/create", body, command_id=key)[0] == 200
    update = preconditions | {"expected_revision": "2", "name": "CNC Plasma", "changes": {"color": "#abcdef"}}
    assert call(operations, signing_key, "/policy/part-types/update", update, command_id=str(uuid4()))[0] == 200
    _, view = call(operations, signing_key, "/policy")
    assert view["values"]["part_types"][1]["description"] is None
    delete = preconditions | {"expected_revision": "3", "name": "PAINT"}
    assert call(operations, signing_key, "/policy/part-types/delete", delete, command_id=str(uuid4()))[0] == 200
    assert call(operations, signing_key, "/policy/part-types/create", body, command_id=key)[1]["policy_revision"] == "2"
