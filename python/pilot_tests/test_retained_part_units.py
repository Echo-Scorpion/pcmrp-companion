"""Stock-unit provenance survives shared capture compaction and a lost native reply."""

# ruff: noqa: F811
import sqlite3
from types import SimpleNamespace
from uuid import uuid4

import pytest

from book_builder.service.bom_source import EngineeringSource
from book_builder.service.part_ecn import official_fields, source_master
from pcmrp.purchase_sizing import PartOrderTerms
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import publish
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_part_ecn import result
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_shared_source_keeps_exact_units_and_reads_prior_compacted_captures(tmp_path):
    with sqlite3.connect(":memory:") as db:
        terms = [PartOrderTerms.from_source(n, {"UNIT": u}, set()) for n, u in (("PLATE", "SqFt"), ("BLANK", ""))]
        PartOrderTerms.seal(db, terms)
        assert PartOrderTerms.read_page(db, ["PLATE"])["PLATE"].raw_stock_unit == "SqFt"
        src = object.__new__(EngineeringSource)
        src._reader = SimpleNamespace(snapshot=SimpleNamespace(conn=db))
        src.raw_bom_path = tmp_path / "BOM.DBF"
        src.parts = {"PLATE": {"UOM": ""}, "BLANK": {"UOM": "spare"}}
        assert src.master_units == {"PLATE": "SqFt", "BLANK": ""}
        assert not src.normalized_master_units
        del src._master_units
        db.execute("ALTER TABLE source_part_order_terms DROP COLUMN raw_stock_unit")
        assert PartOrderTerms.read_page(db, ["PLATE"])["PLATE"].raw_stock_unit is None
        assert src.master_units == {"PLATE": "SQFT", "BLANK": ""}
        assert src.normalized_master_units == {"PLATE": "SQFT"}
        assert "UNKNOWN" not in src.master_units
        src.parts["OLD"] = {"UOM": "Ft", "PART_ASSY": "P"}
        src.categories = {}
        assert source_master(src, "OLD")[0]["unit"] == "Ft"
        assert source_master(src, "UNKNOWN")[0] is None


@pytest.mark.parametrize("change_unit", [False, True])
def test_legacy_stock_unit_binds_exact_native_intent_and_recovers(workspace, policies, operations, change_unit):
    publish(policies, quantity=2, assemblies=("ROOT",))
    item = "ROOT"
    result(workspace("part_detail", part_number=item))
    editor = operations.bom_editor
    editor._reader._master_units = ({item: "EA"}, {item: "EA"})
    baseline = result(workspace("part_detail", part_number=item))
    fields = baseline["current"] | {"description": "New identification"}
    if change_unit:
        fields["unit"] = "ft"
    draft = result(
        workspace(
            "save_part",
            write=True,
            mode="edit",
            part_number=item,
            source_fingerprint=baseline["source_fingerprint"],
            fields=fields,
        )
    )
    proposal = dict(part_number=item, expected_revision=1, proposal_id=draft["proposal_id"], reason="Reviewed")
    result(workspace("submit_part", write=True, **proposal))
    result(workspace("approve_part", write=True, **proposal))
    original = official_fields(baseline["current"])

    class Writer:
        target_id = str(uuid4())
        label = "fixture"
        current = original | {"unit": "BOX"}
        sent = []

        def for_master(self, number, *, creating, identity_change=False):
            assert number == item and not creating and identity_change == change_unit
            return self

        def run(self, action, _operation, _number, **payload):
            if action == "inspect_master":
                return {"status": "observed", "observed": self.current}
            self.sent.append(payload)
            if action == "recover_master":
                assert payload == self.sent[0]
                return {"status": "already_applied"}
            assert payload["expected"] == self.current and action == "apply_master"
            self.current = payload["desired"]
            raise TimeoutError("The native commit completed before the remote reply")

    writer = Writer()
    editor.release_writer = writer
    assert workspace("release_part", write=True, **proposal) == (409, {"error": "stale_bom"})
    writer.current = original | {"unit": "ea", "location": "moved"}
    assert workspace("release_part", write=True, **proposal) == (409, {"error": "stale_bom"})
    writer.current = original | {"unit": "ea"}
    assert not writer.sent
    assert result(workspace("release_part", write=True, **proposal))["status"] == "not_confirmed"
    assert writer.current == official_fields(fields) | {"unit": "ft" if change_unit else "ea"}
    assert result(workspace("release_part", write=True, **proposal))["status"] == "verified"
    assert len(writer.sent) == 2
