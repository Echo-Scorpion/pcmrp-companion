"""Retained Individual generation preserves original packet order and bytes."""

import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from uuid import uuid4

import psycopg
import pytest
from pypdf import PdfReader

from book_builder.document_artifact import read_verified_pdf
from book_builder.service.individual_documents import generate_individual, prepare_individual
from book_builder.service.individual_results import managed_individual_preparation
from book_builder.service.library_resources import PreparedLibraryGeneration
from book_builder.service.report_documents import ReportWorkError
from book_builder.service.report_work import GenerateIndividual, ReportAttempt
from pcmrp.source_generation import PreparedSourceGeneration
from pilot_tests.test_individual_document_inputs import retained as retained
from pilot_tests.test_individual_native_preparation import attempt_for
from pilot_tests.test_individual_native_preparation import owner as owner


@pytest.fixture
def generation_work(retained):  # noqa: F811
    query, source, policy, library, origin = retained
    preparation_id = uuid4()
    prepared = prepare_individual(
        query, source, policy, library, preparation_id=preparation_id, policy_revision=1, directory=origin
    )
    result = managed_individual_preparation(prepared, query, origin)
    payload = json.dumps(result, separators=(",", ":")).encode()
    command = GenerateIndividual(
        command_id=uuid4(),
        generation_id=query.generation_id,
        policy_revision=query.policy_revision,
        business_date=query.business_date,
        preparation_id=preparation_id,
        preparation_result_sha256=sha256(payload).hexdigest(),
        accepted_warning_ids=tuple(result["view"]["warning_ids"]),
        items=query.items,
    )
    attempt = ReportAttempt(uuid4(), uuid4(), uuid4(), uuid4(), datetime.now(UTC) + timedelta(seconds=120), command)
    return attempt, payload, result, origin


def test_generation_uses_retained_packet_quantities_drawings_and_order(generation_work, tmp_path, monkeypatch):
    attempt, payload, prepared, origin = generation_work

    def forbidden(*_args, **_kwargs):
        pytest.fail("Retained Individual generation attempted fresh data access")

    monkeypatch.setattr(psycopg, "connect", forbidden)
    monkeypatch.setattr(PreparedSourceGeneration, "open_reader", forbidden)
    monkeypatch.setattr(PreparedLibraryGeneration, "read_pdf", forbidden)
    directory = tmp_path / "generation"
    directory.mkdir()
    result = generate_individual(attempt, payload, origin=origin, directory=directory)
    assert result["preparation_id"] == attempt.command.preparation_id.hex
    assert result["source"] == prepared["view"]["source"]
    assert [(packet["part_number"], packet["qty"]) for packet in result["packets"]] == [("UTLN-TEST", 3), ("COMP", 4)]
    assert [packet["artifact"]["page_count"] for packet in result["packets"]] == [3, 2]
    merged = directory / result["relative_path"]
    read_verified_pdf(str(merged), result["artifact"])
    merged_pages = PdfReader(merged).pages
    assert len(merged_pages) == 5
    assert "EARLY DRAWING" in merged_pages[1].extract_text()
    assert "LATE DRAWING" in merged_pages[2].extract_text()
    assert "COMP" in merged_pages[3].extract_text()
    packet_text = []
    for packet in result["packets"]:
        path = directory / packet["relative_path"]
        read_verified_pdf(str(path), packet["artifact"])
        packet_text.extend(page.extract_text() for page in PdfReader(path).pages)
    assert packet_text == [page.extract_text() for page in merged_pages]
    assert sha256(payload).hexdigest() == attempt.command.preparation_result_sha256


@pytest.mark.parametrize("change", ["bytes", "quantity", "order", "date", "policy", "generation"])
def test_changed_preparation_basis_stops_before_output(generation_work, tmp_path, change):
    attempt, payload, _, origin = generation_work
    directory = tmp_path / "rejected"
    directory.mkdir()
    updates = {}
    if change == "bytes":
        payload += b" "
    elif change == "quantity":
        updates["items"] = (attempt.command.items[0].model_copy(update={"qty": 5}), *attempt.command.items[1:])
    elif change == "order":
        updates["items"] = tuple(reversed(attempt.command.items))
    elif change == "date":
        updates["business_date"] = attempt.command.business_date + timedelta(days=1)
    elif change == "policy":
        updates["policy_revision"] = 2
    else:
        updates["generation_id"] = "f" * 64
    with pytest.raises(ReportWorkError, match="preparation_unavailable"):
        generate_individual(
            replace(attempt, command=attempt.command.model_copy(update=updates)),
            payload,
            origin=origin,
            directory=directory,
        )
    assert not list(directory.iterdir())


def test_embedded_origin_path_cannot_replace_owned_origin(generation_work, tmp_path):
    attempt, payload, _, _ = generation_work
    alternate = tmp_path / "alternate"
    alternate.mkdir()
    directory = tmp_path / "rejected"
    directory.mkdir()
    with pytest.raises(ValueError, match="another attempt directory"):
        generate_individual(attempt, payload, origin=alternate, directory=directory)
    assert not list(directory.iterdir())


def test_changed_captured_drawing_stops_before_output(generation_work, tmp_path):
    import base64
    from pathlib import Path

    attempt, payload, prepared, origin = generation_work
    captured = json.loads(base64.b64decode(prepared["resource"]["data_base64"]))
    Path(captured["drawing_resources"]["files"][0]["path"]).write_bytes(b"changed captured original")
    directory = tmp_path / "rejected"
    directory.mkdir()
    with pytest.raises(ValueError, match="drawing bytes differ"):
        generate_individual(attempt, payload, origin=origin, directory=directory)
    assert not list(directory.iterdir())


def test_warning_acknowledgement_is_required_without_packet_output(generation_work, tmp_path):
    attempt, payload, prepared, origin = generation_work
    assert prepared["view"]["warning_ids"]
    command = attempt.command.model_copy(update={"accepted_warning_ids": ()})
    directory = tmp_path / "rejected"
    directory.mkdir()
    with pytest.raises(ReportWorkError, match="warnings_changed"):
        generate_individual(replace(attempt, command=command), payload, origin=origin, directory=directory)
    assert not list(directory.rglob("*.pdf"))


def test_generation_result_dispatch_preserves_original_group(generation_work, tmp_path):
    from book_builder.service.report_results import validate_result

    attempt, payload, _, origin = generation_work
    directory = tmp_path / "generated"
    directory.mkdir()
    result = generate_individual(attempt, payload, origin=origin, directory=directory)
    encoded = json.dumps(result).encode()
    assert validate_result(encoded, attempt.job_id, attempt.command, retained_preparation=payload) == result


def test_native_generation_uses_completed_preparation_attempt_and_releases_owner(retained, owner):  # noqa: F811
    query, source, policy, library, _ = retained
    preparation = attempt_for(query)
    prepared = owner.execute(preparation, source, policy, policy_revision=1, library=library)
    payload = json.dumps(prepared, separators=(",", ":")).encode()
    command = GenerateIndividual(
        command_id=uuid4(),
        generation_id=query.generation_id,
        policy_revision=1,
        business_date=query.business_date,
        preparation_id=preparation.job_id,
        preparation_result_sha256=sha256(payload).hexdigest(),
        items=query.items,
        accepted_warning_ids=tuple(prepared["view"]["warning_ids"]),
    )
    attempt = replace(
        preparation,
        job_id=uuid4(),
        attempt_id=uuid4(),
        command=command,
        deadline=datetime.now(UTC) + timedelta(seconds=120),
    )
    result = owner.execute(
        attempt, None, None, policy_revision=1, retained_preparation=payload, preparation_attempt=preparation
    )
    assert result["artifact"]["page_count"] == 5
    assert [row["qty"] for row in result["packets"]] == [3, 4]
    root = owner.directory(attempt)
    assert len(list((root / "originals").glob("*.pdf"))) == 3
    receipt = json.loads((root / "process.json").read_bytes())
    assert receipt["job_empty"] and receipt["worker_started"] and receipt["worker_resumed"]
    assert receipt["exit_code"] == 0 and not receipt["forced_stop"]
    assert not receipt["cancelled"] and not receipt["deadline_expired"]
    assert owner.cleanup_verified(attempt)


def native_generation(execution, retained_inputs):
    query, source, policy, library, _ = retained_inputs
    preparation = attempt_for(query)
    prepared = execution.execute(preparation, source, policy, policy_revision=1, library=library)
    payload = json.dumps(prepared, separators=(",", ":")).encode()
    command = GenerateIndividual(
        command_id=uuid4(),
        generation_id=query.generation_id,
        policy_revision=1,
        business_date=query.business_date,
        preparation_id=preparation.job_id,
        preparation_result_sha256=sha256(payload).hexdigest(),
        items=query.items,
        accepted_warning_ids=tuple(prepared["view"]["warning_ids"]),
    )
    attempt = replace(
        preparation,
        job_id=uuid4(),
        attempt_id=uuid4(),
        command=command,
        deadline=datetime.now(UTC) + timedelta(seconds=120),
    )
    return preparation, attempt, payload, prepared


def test_wrong_origin_stops_before_launch_and_preserves_native_capacity(retained, owner, monkeypatch):  # noqa: F811
    from book_builder.service.document_execution import DocumentExecutionError

    preparation, attempt, payload, _ = native_generation(owner, retained)
    wrong = replace(preparation, instance_id=uuid4())
    rejected = replace(attempt, job_id=uuid4(), attempt_id=uuid4())
    with pytest.raises(DocumentExecutionError) as failure:
        owner.execute(rejected, None, None, policy_revision=1, retained_preparation=payload, preparation_attempt=wrong)
    assert (
        failure.value.no_launch and not (owner.workspace / rejected.instance_id.hex / rejected.attempt_id.hex).exists()
    )

    def forbidden(*_args, **_kwargs):
        pytest.fail("Parent attempted PDF parsing outside native work")

    monkeypatch.setattr("pypdf.PdfReader", forbidden)
    result = owner.execute(
        attempt, None, None, policy_revision=1, retained_preparation=payload, preparation_attempt=preparation
    )
    assert result["artifact"]["page_count"] == 5 and owner.cleanup_verified(attempt)


def test_changed_native_capture_fails_with_verified_cleanup_and_no_completion(retained, owner):  # noqa: F811
    import base64
    from pathlib import Path

    from book_builder.service.document_execution import DocumentExecutionError

    preparation, attempt, payload, prepared = native_generation(owner, retained)
    captured = json.loads(base64.b64decode(prepared["resource"]["data_base64"]))
    Path(captured["drawing_resources"]["files"][0]["path"]).write_bytes(b"changed original")
    with pytest.raises(DocumentExecutionError, match="generation_failed"):
        owner.execute(
            attempt, None, None, policy_revision=1, retained_preparation=payload, preparation_attempt=preparation
        )
    assert owner.cleanup_verified(attempt) and not (owner.directory(attempt) / "completed.json").exists()
    query, source, policy, library, _ = retained
    later = attempt_for(query)
    assert (
        owner.execute(later, source, policy, policy_revision=1, library=library)["view"]["preparation_id"]
        == later.job_id.hex
    )


def test_packet_original_flush_failure_prevents_worker_completion(retained, owner, monkeypatch):  # noqa: F811
    import os

    from book_builder.service.document_protocol import IndividualOrigin, encode_work
    from book_builder.service.document_worker import run

    preparation, attempt, payload, _ = native_generation(owner, retained)
    root = owner.directory(attempt, create=True)
    origin = IndividualOrigin(
        directory=str(owner.directory(preparation)),
        instance_id=preparation.instance_id.hex,
        job_id=preparation.job_id.hex,
        attempt_id=preparation.attempt_id.hex,
    )
    configuration = encode_work(attempt, None, None, policy_revision=1, retained_preparation=payload, origin=origin)
    (root / "request.json").write_bytes(configuration)
    flush = os.fsync
    failures = []

    def fail_packet(descriptor):
        opened = os.fstat(descriptor)
        for path in (root / "originals").glob("*.pdf"):
            if path.stat().st_ino == opened.st_ino:
                failures.append(path)
                raise OSError("Synthetic packet original flush failure")
        flush(descriptor)

    monkeypatch.setattr(os, "fsync", fail_packet)
    assert run(root, sha256(configuration).hexdigest()) == 1
    assert len(failures) == 1 and not (root / "completed.json").exists()
    assert json.loads((root / "failed.json").read_bytes())["error"] == "generation_failed"


@pytest.mark.parametrize("change", ["job", "instance", "outside", "kind", "fresh_library", "bytes"])
def test_private_generation_profile_rejects_changed_origin_or_inputs(
    retained,  # noqa: F811
    owner,  # noqa: F811
    tmp_path,
    change,
):
    import base64

    from book_builder.service.document_protocol import IndividualOrigin, encode_work
    from book_builder.service.document_worker import configuration

    preparation, attempt, payload, _ = native_generation(owner, retained)
    root = owner.directory(attempt, create=True)
    origin = IndividualOrigin(
        directory=str(owner.directory(preparation)),
        instance_id=preparation.instance_id.hex,
        job_id=preparation.job_id.hex,
        attempt_id=preparation.attempt_id.hex,
    )
    value = json.loads(encode_work(attempt, None, None, policy_revision=1, retained_preparation=payload, origin=origin))
    assert len(value) == 14 and value["generation"] is None and value["policy"] is None
    if change == "job":
        value["individual"]["origin"]["job_id"] = uuid4().hex
    elif change == "instance":
        value["individual"]["origin"]["instance_id"] = uuid4().hex
    elif change == "outside":
        alternate = tmp_path / "unrelated" / preparation.instance_id.hex / preparation.attempt_id.hex
        alternate.mkdir(parents=True)
        value["individual"]["origin"]["directory"] = str(alternate)
    elif change == "kind":
        value["individual"] = {"kind": "prepare", "library": None}
    elif change == "fresh_library":
        value["individual"]["library"] = None
    else:
        value["retained_preparation_base64"] = base64.b64encode(payload + b" ").decode()
    encoded = json.dumps(value).encode()
    (root / "request.json").write_bytes(encoded)
    with pytest.raises(ValueError):
        configuration(root, sha256(encoded).hexdigest())
    assert not (root / "started.json").exists()


@pytest.mark.parametrize(
    "change",
    ["order", "quantity", "path", "duplicate", "pages", "omitted", "unexpected", "new_skip", "source", "drawing"],
)
def test_completed_original_group_rejects_changed_membership_or_descriptors(generation_work, tmp_path, change):
    from book_builder.service.report_results import validate_result

    attempt, payload, _, origin = generation_work
    directory = tmp_path / "generated"
    directory.mkdir()
    result = generate_individual(attempt, payload, origin=origin, directory=directory)
    if change == "order":
        result["packets"].reverse()
    elif change == "quantity":
        result["packets"][0]["qty"] = 99
    elif change == "path":
        result["packets"][0]["relative_path"] = "../unowned.pdf"
    elif change == "duplicate":
        result["packets"][1].update({key: result["packets"][0][key] for key in ("artifact", "relative_path")})
    elif change == "pages":
        result["artifact"]["page_sizes"][0][0] += 1
    elif change == "omitted":
        result["packets"].pop()
    elif change == "source":
        result["source"]["offline"] = not result["source"]["offline"]
    elif change == "drawing":
        result["packets"][0]["has_drawing"] = not result["packets"][0]["has_drawing"]
    elif change == "new_skip":
        removed = result["packets"].pop()
        result["skipped"].append({"part_number": removed["part_number"], "reason": "Part not found"})
        remaining = result["packets"][0]["artifact"]["page_count"]
        result["artifact"]["page_count"] = remaining
        result["artifact"]["page_sizes"] = result["artifact"]["page_sizes"][:remaining]
    else:
        result["packets"][0]["part_number"] = "UNREQUESTED"
    with pytest.raises(ValueError):
        validate_result(json.dumps(result).encode(), attempt.job_id, attempt.command, retained_preparation=payload)
