"""Independent Engineering design copies, qualified with disposable PostgreSQL fixtures."""
# Fixture names are imported and re-injected by pytest.
# ruff: noqa: F811

from copy import deepcopy
from uuid import uuid4, uuid5

from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, context, operations  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_duplicate_creates_independent_editable_root_and_preserves_origin(engineering, policies, workspace):
    publish(policies, quantity=2.75)
    old = detail(engineering, "ROOT")
    args = dict(
        parent_part_number="ROOT",
        source_revision=old["source_revision"],
        source_fingerprint=old["source_fingerprint"],
        expected_revision=0,
        new_part_number="COPY",
        description="Spanish design",
    )
    key = str(uuid4())
    status, answer = workspace("duplicate", write=True, key=key, **args)
    assert status == 200, answer
    assert workspace("duplicate", write=True, key=key, **args) == (status, answer)
    assert workspace("duplicate", write=True, **args)[0] == 409
    copy = detail(engineering, "COPY")
    assert copy["new_design"] and copy["description"] == "Spanish design" and copy["part_kind"] == "A"
    assert copy["source_lines"] == [] and copy["draft"]["revision"] == 1
    assert copy["draft"]["lines"] == old["source_lines"]
    assert detail(engineering, "ROOT") == old
    assert any(r["part_number"] == "COPY" for r in workspace("discover", filter="assemblies")[1]["result"]["rows"])
    audit = workspace("history", parent_part_number="COPY", source_revision="")[1]["result"]["rows"]
    entry = next(r for r in audit if r["action"] == "duplicate")
    assert (
        entry["lineage"]["from_part"] == "ROOT" and entry["lineage"]["from_source_revision"] == old["source_revision"]
    )
    assert entry["serial_scope"] == ""
    renamed = dict(
        parent_part_number="COPY",
        source_revision="",
        source_fingerprint=copy["source_fingerprint"],
        expected_revision=1,
        description="Updated design description",
    )
    assert workspace("describe_design", write=True, **renamed)[0] == 200
    assert workspace("describe_design", write=True, **renamed)[0] == 409
    changes = workspace("history", parent_part_number="COPY", source_revision="")[1]["result"]["rows"]
    renamed_save = next(r for r in changes if r["action"] == "save" and r["revision"] == 2)
    assert renamed_save["change_summary"] == "assembly description changed"
    assert "Spanish design to Updated design description" in renamed_save["change_details"][0]
    copy = detail(engineering, "COPY")
    assert copy["description"] == renamed["description"]
    edit = change(copy)
    edit["lines"][0]["quantity"] = 7
    assert engineering("save", edit)[0] == 200
    assert detail(engineering, "COPY")["draft"]["lines"][0]["quantity"] == 7
    assert detail(engineering, "ROOT") == old
    assert workspace("duplicate", write=True, **(args | {"new_part_number": "ROOT"}))[0] == 409
    assert workspace("duplicate", write=True, **(args | {"new_part_number": "A" * 32}))[0] == 400
    assert workspace("duplicate", write=True, **(args | {"new_part_number": "OTHER", "description": "🙂"}))[0] == 400


def test_approved_duplicate_releases_once_with_native_occurrences_and_no_serial(
    operations, engineering, workspace, policies
):
    from pilot_tests.test_bom_direct_release import NativeDouble, stage

    source, _, _ = stage(engineering, workspace, policies, assemblies=("SUB",))
    source_bom = detail(engineering, "ROOT")
    assert (
        workspace(
            "duplicate",
            write=True,
            parent_part_number="ROOT",
            source_revision="R1",
            source_fingerprint=source["source_fingerprint"],
            expected_revision=1,
            description="Independent design",
            new_part_number="NEW-DESIGN",
        )[0]
        == 200
    )
    clone = detail(engineering, "NEW-DESIGN")
    q = dict(
        parent_part_number="NEW-DESIGN",
        source_revision="",
        source_fingerprint=clone["source_fingerprint"],
        expected_revision=1,
        effective_date="2025-01-01",
        serial_scope="",
        reason="Check independent copy",
    )

    class NativeCreate(NativeDouble):
        def run(self, action, op, parent, **payload):
            self.calls.append(action)
            assert parent == "NEW-DESIGN"
            if action == "inspect_design":
                return dict(status="observed", observed=self.observed)
            if action == "recover":
                return dict(status="already_applied")
            assert action == "apply"
            assert payload["expected"] == dict(kind="A", revision="", rows=[], header=None)
            assert payload["new_master"] == dict(description="Independent design", unit=clone["unit"])
            rows = payload["desired"]["rows"]
            assert all(r["BOMNO"] == parent and r["BOMDESCRI"] == "Independent design" and not r["KEYID"] for r in rows)
            assert rows[0]["STAGEBIN"] == "bin"
            assert rows[1]["PART_ASSY"] == "A"  # current master for a newly created occurrence
            assert [r["QTY"] for r in rows] == ["3.2500", "-0.5000", "-0.7500"]
            assert payload["desired"]["header"][:3] == ["Cut", "", "Approved note"]
            self.observed = deepcopy(payload["expected"] | payload["desired"] | {"new_master": payload["new_master"]})
            for i, r in enumerate(self.observed["rows"]):
                r["KEYID"] = uuid5(op, str(i)).hex
            self.write_count += 1
            raise TimeoutError

    writer = NativeCreate()
    operations.bom_editor.release_writer = writer
    assert workspace("release", write=True, **q)[0] == 409
    assert workspace("submit", write=True, **q)[0] == 200
    assert (
        workspace(
            "describe_design",
            write=True,
            parent_part_number=q["parent_part_number"],
            expected_revision=1,
            source_revision="",
            source_fingerprint=q["source_fingerprint"],
            description="Unsubmitted next design",
        )[0]
        == 200
    )
    later = detail(engineering, "NEW-DESIGN")
    changed = change(later)
    changed["lines"][0]["quantity"] = 18
    assert engineering("save", changed)[0] == 200
    proposal = workspace("review_detail", parent_part_number="NEW-DESIGN", source_revision="", revision=1)[1]["result"]
    assert proposal["after_description"] == "Independent design" and not proposal["source_changed"]
    assert workspace("approve", write=True, submission_id=proposal["entry"]["submission_id"], **q)[0] == 200
    status, file = workspace(
        "release_file",
        parent_part_number="NEW-DESIGN",
        source_revision="",
        expected_revision=1,
        source_fingerprint=q["source_fingerprint"],
    )
    assert status == 200, file
    from base64 import b64decode

    data = b64decode(file["result"]["file_base64"])
    assert b"Independent design" in data and b"Unsubmitted next design" not in data
    key = str(uuid4())

    def release():
        status, response = workspace("release", write=True, key=key, **q)
        assert status == 200, response
        return response["result"]["status"]

    assert release() == "not_confirmed"
    assert release() == "verified"
    assert release() == "verified"
    assert writer.write_count == 1 and writer.calls == ["apply", "recover", "inspect_design"]
    assert detail(engineering, "NEW-DESIGN")["native_release"]["state"] == "awaiting_capture"
    retained = detail(engineering, "NEW-DESIGN")
    assert retained["draft"]["revision"] == 3 and retained["description"] == "Unsubmitted next design"
    assert retained["draft"]["lines"][0]["quantity"] == 18
    assert detail(engineering, "ROOT") == source_bom
