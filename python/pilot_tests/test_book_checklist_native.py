"""Exercise approved checklist conversion through the native Book worker."""

import json
import os
import sys
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from uuid import uuid4

import pytest
from pypdf import PdfReader

from book_builder.service.book_checklist_renderer import verify_checklist_fonts, verify_renderer_inventory
from book_builder.service.book_queries import BookSections
from book_builder.service.document_execution import DocumentExecution
from book_builder.service.document_protocol import BookChecklistInputs
from book_builder.service.library import LibrarySelection
from book_builder.service.report_work import GenerateBook, PrepareBook, ReportAttempt
from pcmrp.production_planning import planning_as_of_date
from pilot_tests.test_document_worker_lifetime import ENTRY, HOST
from pilot_tests.test_individual_document_inputs import retained  # noqa: F401
from tests.test_source_generation import prepare as prepare_source
from tests.test_source_generation import source_files


def test_renderer_rejects_unlisted_or_changed_installation_files(tmp_path):
    for scope in ("program", "presets", "share/extensions", "share/registry"):
        (tmp_path / scope).mkdir(parents=True)
    path = tmp_path / "program/verified.bin"
    path.write_bytes(b"verified")
    inventory = {"program/verified.bin": sha256(b"verified").hexdigest()}
    deadline = datetime.now(UTC) + timedelta(seconds=30)
    verify_renderer_inventory(tmp_path, inventory, deadline)
    (tmp_path / "share/registry/unlisted.xcd").touch()
    with pytest.raises(ValueError, match="Unlisted"):
        verify_renderer_inventory(tmp_path, inventory, deadline)
    (tmp_path / "share/registry/unlisted.xcd").unlink()
    path.write_bytes(b"changed")
    with pytest.raises(ValueError, match="changed"):
        verify_renderer_inventory(tmp_path, inventory, deadline)


def test_checklist_font_policy_rejects_substitute():
    from reportlab.pdfgen.canvas import Canvas

    output = BytesIO()
    document = Canvas(output)
    document.setFont("Helvetica", 12)
    document.drawString(30, 30, "Checklist with the wrong font")
    document.save()
    with pytest.raises(ValueError, match="substituted|missing"):
        verify_checklist_fonts(output.getvalue())


@pytest.mark.timeout(240, func_only=True)
def test_native_book_renders_approved_checklist_and_print_groups(tmp_path, retained):  # noqa: F811
    enrollment_path = os.environ.get("COMPANION_BOOK_CHECKLIST_TEST_ENROLLMENT")
    if enrollment_path is None or os.name != "nt" or not HOST.is_file():
        pytest.skip("Explicit approved checklist test enrollment and Windows document host required")
    enrollment = BookChecklistInputs.model_validate_json(Path(enrollment_path).read_bytes())
    _, _, policy, library, workspace = retained
    source = prepare_source(
        tmp_path / "source-generation",
        source_files(tmp_path / "source-files", root_description="UJN4321 Checklist fixture"),
    )
    selected = PrepareBook(
        command_id=uuid4(),
        generation_id=source.generation_id,
        policy_revision=1,
        business_date=datetime.fromisoformat(planning_as_of_date()).date(),
        library=LibrarySelection(resource_id=library.resource.resource_id, generation_id=library.generation_id),
        sales_order=("SO1",),
        forced_work_order_part_numbers=("COMP",),
        sections=BookSections(checklist=True, production_orders_report=True),
    )
    instance_id, boot_id = uuid4(), uuid4()

    def attempt(command):
        return ReportAttempt(
            instance_id, uuid4(), uuid4(), boot_id, datetime.now(UTC) + timedelta(seconds=120), command
        )

    frozen = os.environ.get("COMPANION_BOOK_CHECKLIST_FROZEN_WORKER")
    owner = DocumentExecution(
        HOST,
        Path(frozen) if frozen else Path(sys.executable),
        workspace,
        source_entry=None if frozen else ENTRY,
        checklist=enrollment,
    )
    try:
        preparation = attempt(selected)
        result = owner.execute(preparation, source, policy, policy_revision=1, library=library)
        assert owner.cleanup_verified(preparation)
        retained_bytes = json.dumps(result, separators=(",", ":")).encode()
        pages = {}
        for mode in ("pdf", "print"):
            generation = attempt(
                GenerateBook(
                    command_id=uuid4(),
                    generation_id=source.generation_id,
                    policy_revision=1,
                    business_date=selected.business_date,
                    preparation_id=preparation.job_id,
                    preparation_result_sha256=sha256(retained_bytes).hexdigest(),
                    accepted_warning_ids=tuple(result["view"]["warning_ids"]),
                    delivery_mode=mode,
                )
            )
            output = owner.execute(
                generation,
                None,
                None,
                policy_revision=1,
                retained_preparation=retained_bytes,
                preparation_attempt=preparation,
            )
            root = owner.directory(generation)
            assert owner.cleanup_verified(generation)
            process = json.loads((root / "process.json").read_bytes())
            assert process["job_empty"] and not process["forced_stop"]
            pages[mode] = []
            for row in output["originals"]:
                pdf = PdfReader(root / row["relative_path"])
                text = [page.extract_text() for page in pdf.pages]
                assert len(text) == row["artifact"]["page_count"]
                pages[mode].extend(text)
                if mode == "print" and row["section_names"] == ["checklist_UTLN-TEST"]:
                    assert row["staple"]
                    assert any("UTLN-TEST" in page for page in text)
                    assert any("UJN4321" in page for page in text)
                    assert all("UJI34060" not in page for page in text)
            assert any("EARLY DRAWING" in page for page in pages[mode])
            assert all("LATE DRAWING" not in page for page in pages[mode])
            assert "checklist_UTLN-TEST" in [name for row in output["originals"] for name in row["section_names"]]
        assert pages["pdf"] == pages["print"]
    finally:
        owner.close()
