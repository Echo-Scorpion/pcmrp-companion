"""Render the desktop's approved examples through the real Word exporter."""

import base64
import json
import sys
from io import BytesIO

from docx import Document

from book_builder.service import sop_word
from book_builder.service.lean_procedures import ProcedureContent, ProcedureSummary
from book_builder.service.lean_values import scan_grid
from pilot_tests.test_lean_rules import CONTEXT


def render(row):
    content = ProcedureContent.model_validate_json(json.dumps(row["content"]))
    procedure_id = content.procedure_id
    revision = row["revision"]
    selected = ProcedureSummary(
        procedure_id=procedure_id,
        revision=revision,
        title=content.title,
        station=content.station,
        part_number=content.part_number,
        operation=content.operation,
        languages=content.languages(),
        status="approved",
        requires_reverification=content.requires_reverification,
        revision_note=content.revision_note,
        changed_at="2026-12-20",
        approvals=1,
        signoffs=content.signoffs,
    )
    info = {
        "content": content,
        "selected": selected,
        "current": selected,
        "author": "Fixture author",
        "reviews": [],
        "held": False,
        "grid": scan_grid("SOP/" + procedure_id),
        "link_grids": {},
        "links_changed": [],
    }
    documents = {}
    for language in content.languages():
        query = sop_word.SopWordQuery(
            expected_context=CONTEXT,
            procedure_id=procedure_id,
            revision=revision,
            expected_current=revision,
            language=language,
            held=False,
        )
        encoded = sop_word.approved_word(None, query, info)
        copy = Document(BytesIO(base64.b64decode(encoded, validate=True)))
        title = next((t.title for t in content.translations if t.language == language), content.title)
        assert copy.core_properties.title == title
        documents[language] = encoded
    return procedure_id, documents


if __name__ == "__main__":
    rows = json.loads(sys.stdin.buffer.read())
    print(json.dumps(dict(map(render, rows))))
