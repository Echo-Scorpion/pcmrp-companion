"""Reports consume retained canonical inputs with the updated PDF dependency."""

from hashlib import sha256
from io import BytesIO
from uuid import uuid4

from pypdf import PdfReader

from book_builder.pilot.planning import PilotPlanning
from book_builder.pilot.policy import Actor, ChangeDefault, PolicyService
from book_builder.pilot.report import render_report


def test_before_and_after_reports_keep_their_policy_revision(policy_instance):
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    policy = PolicyService(policy_instance)
    planning = PilotPlanning(policy)
    before = planning.capture(actor)
    policy.change(actor, ChangeDefault(uuid4(), 1, 16))
    after = planning.capture(actor)
    old_report = render_report(before)
    new_report = render_report(after)
    for capture, artifact in ((before, old_report), (after, new_report)):
        assert artifact.sha256 == sha256(artifact.content).hexdigest()
        assert artifact.size == len(artifact.content)
        assert artifact.pages == 1
        pdf = PdfReader(BytesIO(artifact.content))
        assert tuple(pdf.pages[0].mediabox[2:]) == (792, 612)
        text = pdf.pages[0].extract_text()
        assert "PILOT-FAB-1" in text and "Synthetic fabricated component" in text
        assert f"Revision {capture['policy_revision']}" in text
        assert f"{capture['classification_default_days']} days" in text
        assert capture["snapshot_id"] in pdf.metadata.subject
        assert f"classification revision {capture['policy_revision']}" in pdf.metadata.subject
        assert capture["source_generation"] in pdf.metadata.subject
    assert old_report.sha256 != new_report.sha256
