"""Rehearse migration and restore against two owned loopback PostgreSQL clusters."""

import base64
import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
from contextlib import closing
from datetime import date
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from uuid import UUID, uuid4

import psycopg
import pytest
from inventory_errors import InventoryError
from legacy_work_capture import TABLE_FIELDS
from migration_rehearsal import prepare_rehearsal
from pilot_tests.conftest import _owned_postgres
from pilot_tests.test_document_worker_lifetime import ENTRY, HOST
from pilot_tests.test_individual_service import command as individual_command
from pilot_tests.test_individual_service import published_library
from pilot_tests.test_service_policy import ADMIN, baseline
from pilot_tests.test_source_publication import generation
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from pypdf import PdfWriter
from test_policy_reconciliation import capture
from tests.test_source_generation import INSTANCE

from book_builder.document_artifact import describe_pdf_bytes
from book_builder.service.book_api import BookPrintClaim
from book_builder.service.book_queries import BookSections
from book_builder.service.database import SCHEMA_VERSION, schema_digest
from book_builder.service.document_execution import DocumentExecution
from book_builder.service.enrollment import create_service_database
from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.library_publication import LibraryPublications
from book_builder.service.policy import ChangeTypeDefault, PolicyService
from book_builder.service.report_artifacts import ReportContentQuery
from book_builder.service.report_service import ReportService
from book_builder.service.report_work import (
    GenerateBook,
    GenerateIndividual,
    GenerateReport,
    PrepareBook,
    PrepareReport,
)
from book_builder.service.source_publication import SourcePublications
from book_builder.service.store import StoreConflict
from pcmrp.production_planning import planning_as_of_date


@pytest.fixture(scope="module")
def clusters(tmp_path_factory):
    with _owned_postgres(tmp_path_factory, kind="service") as first:
        with _owned_postgres(tmp_path_factory, kind="service") as second:
            yield first, second


def synthetic_capture():
    shared, laptop = capture("shared-read-view"), capture("laptop-read-view")
    shared["tables"]["overrides"][0]["notes"] = "Selected"
    laptop["tables"]["overrides"][0].update(notes="Local history", updated_by="Former operator")
    history = {
        "schema": "companion-legacy-work-capture-2",
        "sourceId": "shared",
        "readViewId": "shared-history-view",
        "disposition": "archive-inactive",
        "transferReady": False,
        "automaticReplayAllowed": False,
        "limitation": "Synthetic historical evidence",
        "tables": {table: {"present": True, "records": []} for table in TABLE_FIELDS},
    }
    record = {
        "identity": ["shared", "work_order_print_jobs", "42"],
        "values": dict.fromkeys(TABLE_FIELDS["work_order_print_jobs"])
        | {
            "job_id": "42",
            "status": "submitted",
            "created_at": "2020-06-01T10:00:00",
            "work_order_ids": "[]",
        },
        "references": [],
        "referenceIssues": [],
        "sqlNullJsonFields": [],
    }
    record["sha256"] = sha256(json.dumps(record, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    history["tables"]["work_order_print_jobs"]["records"].append(record)
    missing = ["shared", "original_pdf", "missing"]
    original = ["shared", "original_pdf", "present"]
    writer = PdfWriter()
    writer.add_blank_page(width=612, height=792)
    buffer = BytesIO()
    writer.write(buffer)
    pdf = buffer.getvalue()
    references = {
        "schema": "companion-reference-capture-1",
        "sources": {"shared": "shared-history-view"},
        "records": [
            {
                "identity": record["identity"],
                "disposition": "archive-inactive",
                "pending": True,
                "provenance": "unresolved",
                "references": [],
                "artifacts": [missing, original],
            }
        ],
        "artifacts": [
            {"identity": missing, "description": None},
            {"identity": original, "description": describe_pdf_bytes(pdf)},
        ],
    }
    return "shared", {"shared": shared, "laptop": laptop}, [history], references, {tuple(original): pdf}


def enroll(cluster, plan, instance):
    return create_service_database(
        cluster.conninfo,
        bootstrap_token=cluster.bootstrap_token,
        instance_id=instance,
        source_instance=UUID(INSTANCE),
        administrator_sid=ADMIN.sid,
        runtime_password=secrets.token_urlsafe(32),
        baseline=plan.baseline,
    )


def owner_dsn(cluster, instance):
    return make_conninfo(cluster.conninfo, dbname=f"pcmrp_service_{instance.hex}")


def write_archive(connection, entries):
    connection.execute("CREATE SCHEMA migration_archive")
    connection.execute(
        "CREATE TABLE migration_archive.entries (source text NOT NULL, entity text NOT NULL,"
        " original_key text NOT NULL, payload bytea NOT NULL, digest bytea NOT NULL CHECK (digest=sha256(payload)),"
        " PRIMARY KEY(source,entity,original_key))"
    )
    with connection.cursor().copy("COPY migration_archive.entries FROM STDIN") as copy:
        for entry in entries:
            copy.write_row((*entry.identity, entry.data, bytes.fromhex(entry.digest)))


def run_pg(cluster, dsn, name, args):
    target = conninfo_to_dict(dsn)
    env = cluster.environment | {"PGPASSWORD": target.pop("password")}
    binary = Path(cluster.executable).with_name(name + (".exe" if os.name == "nt" else ""))
    try:
        result = subprocess.run(
            [str(binary), "--no-password", "--dbname", make_conninfo(**target), *args],
            stdin=subprocess.DEVNULL,
            env=env,
            capture_output=True,
            timeout=60,
        )
    except subprocess.TimeoutExpired:
        raise subprocess.TimeoutExpired(name, 60) from None
    if result.returncode:
        raise subprocess.CalledProcessError(result.returncode, name)
    return result.stdout


def read_archive(cluster, dsn):
    # A fresh PostgreSQL client process independently hashes the stored bytes.
    return json.loads(
        run_pg(
            cluster,
            dsn,
            "psql",
            [
                "-XAt",
                "-v",
                "ON_ERROR_STOP=1",
                "-c",
                "SELECT json_agg(json_build_array(source,entity,original_key,encode(sha256(payload),'hex'))"
                " ORDER BY source,entity,original_key) FROM migration_archive.entries",
            ],
        )
    )


def verify_archive(cluster, dsn, expected):
    if sorted(read_archive(cluster, dsn)) != expected:
        pytest.fail("Archived keys or byte digests differ from the selected capture", pytrace=False)


def service_inventory(dsn):
    # Compare all application tables after the writer has stopped. Keep row
    # payloads private and include duplicates and nulls in the fingerprint.
    with psycopg.connect(dsn) as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        names = connection.execute(
            "SELECT tablename FROM pg_tables WHERE schemaname='companion_service' ORDER BY tablename"
        )
        return {
            table: connection.execute(
                sql.SQL(
                    "SELECT count(*),encode(sha256(convert_to("
                    "COALESCE(string_agg(row::text, E'\\n' ORDER BY row::text COLLATE \"C\"),''),'UTF8')),'hex') "
                    "FROM (SELECT to_jsonb(t) AS row FROM companion_service.{} AS t) AS rows"
                ).format(sql.Identifier(table))
            ).fetchone()
            for (table,) in names
        }


def assert_empty_queue(database, *, allow_completed=False):
    with database.connect() as connection:
        tables = ("assertions",) if allow_completed else ("report_jobs", "report_job_history", "assertions")
        for table in tables:
            assert (
                connection.execute(
                    sql.SQL("SELECT count(*) AS count FROM companion_service.{}").format(sql.Identifier(table))
                ).fetchone()["count"]
                == 0
            )
        assert (
            connection.execute(
                "SELECT count(*) AS count FROM companion_service.report_jobs WHERE state <> 'completed'"
            ).fetchone()["count"]
            == 0
        )


def rehearsal(clusters, tmp_path, plan, *, exercise_failures=False, workloads=None):
    first, second = clusters
    instance = uuid4()
    source = enroll(first, plan, instance)
    recovered = enroll(second, plan, instance)
    assert first.root != second.root
    origin, target = owner_dsn(first, instance), owner_dsn(second, instance)
    assert_empty_queue(source)
    assert_empty_queue(recovered)
    with closing(psycopg.connect(origin)) as owner:
        if exercise_failures:
            with pytest.raises(RuntimeError, match="Interrupted before commit"), owner.transaction():
                write_archive(owner, plan.entries)
                raise RuntimeError("Interrupted before commit")
            assert owner.execute("SELECT to_regclass('migration_archive.entries')").fetchone()[0] is None
            owner.commit()
        with owner.transaction():
            write_archive(owner, plan.entries)
    source_policy = PolicyService(source, source_instance=UUID(INSTANCE))
    assert source_policy.read(ADMIN).values.digest == plan.baseline.values.digest
    change = None
    if exercise_failures:
        change = ChangeTypeDefault(command_id=uuid4(), expected_revision=1, name="CNC Plasma", days=17)
        assert source_policy.change_type_default(ADMIN, change).revision == 2
    verify_workloads = workloads(source) if workloads else None
    expected = sorted([*entry.identity, entry.digest] for entry in plan.entries)
    verify_archive(first, origin, expected)
    if exercise_failures:
        with pytest.raises(subprocess.CalledProcessError):
            run_pg(first, origin, "pg_dump", ["-Fc", "--file", str(tmp_path / "missing" / "rehearsal.dump")])
    dump = tmp_path / "rehearsal.dump"
    run_pg(first, origin, "pg_dump", ["-Fc", "--file", str(dump), "-n", "companion_service", "-n", "migration_archive"])
    archive_hash = sha256(dump.read_bytes()).hexdigest()
    # Retain independent cluster enrollment and restore the same logical service.
    # The clean operation and full restore are in one transaction at the destination.
    args = ["--single-transaction", "--clean", "--if-exists", str(dump)]
    if exercise_failures:
        corrupt = tmp_path / "truncated.dump"
        raw = dump.read_bytes()
        corrupt.write_bytes(raw[:-128])
        with pytest.raises(subprocess.CalledProcessError):
            run_pg(second, target, "pg_restore", [*args[:-1], str(corrupt)])
        assert PolicyService(recovered, source_instance=UUID(INSTANCE)).read(ADMIN).revision == 1
        with psycopg.connect(target) as connection:
            assert connection.execute("SELECT to_regclass('migration_archive.entries')").fetchone()[0] is None
    original_inventory = service_inventory(origin)
    assert sha256(dump.read_bytes()).hexdigest() == archive_hash
    run_pg(second, target, "pg_restore", args)
    assert service_inventory(target) == original_inventory
    verify_archive(second, target, expected)
    verify_archive(first, origin, expected)
    restored_policy = PolicyService(recovered, source_instance=UUID(INSTANCE))
    if restored_policy.read(ADMIN) != source_policy.read(ADMIN):
        pytest.fail("Restored policy does not match the source policy", pytrace=False)
    if change:
        before = restored_policy.read(ADMIN)
        assert restored_policy.change_type_default(ADMIN, change) == source_policy.change_type_default(ADMIN, change)
        assert restored_policy.read(ADMIN) == before
    if verify_workloads:
        verify_workloads(recovered)
    assert_empty_queue(recovered, allow_completed=bool(workloads))
    with recovered.connect() as connection:
        assert connection.execute(
            "SELECT baseline_source_id,baseline_capture_sha256 FROM companion_service.enrollment"
        ).fetchone() == {
            "baseline_source_id": plan.baseline.source_id,
            "baseline_capture_sha256": plan.baseline.capture_sha256,
        }
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            connection.execute("SELECT payload FROM migration_archive.entries LIMIT 1")
    (tmp_path / "restore-verification.json").write_text(
        json.dumps(
            {
                "logicalInstance": str(instance),
                "separateCluster": True,
                "archiveSha256": archive_hash,
                "archiveBytes": dump.stat().st_size,
                "schemaVersion": SCHEMA_VERSION,
                "schemaSha256": schema_digest(),
                "serviceTablesVerified": len(original_inventory),
                "verifiedEntries": len(expected),
                "policySha256": plan.baseline.values.digest,
                "findings": plan.findings,
                "queueEmpty": True,
            },
            indent=2,
        ),
        encoding="utf-8",
    )


def test_history_cannot_combine_two_views_of_the_same_store():
    from history_archive import FIELDS, archive_history

    args = synthetic_capture()
    shared = args[0]
    history = archive_history(shared, "different-read-view", dict.fromkeys(FIELDS))
    with pytest.raises(InventoryError, match="differ from the selected store read view"):
        prepare_rehearsal(*args, history=(history,))


def test_isolated_migration_and_restore(clusters, tmp_path):
    plan = prepare_rehearsal(*synthetic_capture())
    assert plan.findings == {"original-description-absent": 1, "unresolved-provenance": 1}
    assert plan.baseline.values.overrides[0].notes == "Selected"
    assert sum(entry.identity[1] == "original_pdf" for entry in plan.entries) == 1
    rehearsal(clusters, tmp_path, plan, exercise_failures=True)


@pytest.mark.parametrize(
    "damage",
    [
        "duplicate",
        "bad_type",
        "unknown_schema",
        "bad_bytes",
        "bad_pages",
        "pending",
        "missing_store",
        "unverified_original",
        "omitted_membership",
        "extra_capture_field",
    ],
)
def test_ambiguous_inputs_cannot_enter_a_rehearsal(damage):
    selected, policies, histories, references, originals = synthetic_capture()
    if damage == "duplicate":
        records = histories[0]["tables"]["work_order_print_jobs"]["records"]
        records.append(records[0])
    elif damage == "bad_type":
        policies[selected]["tables"]["overrides"][0]["ticket_type"] = "unknown"
    elif damage == "unknown_schema":
        histories[0]["schema"] = "unknown"
    elif damage == "bad_bytes":
        key = next(iter(originals))
        originals[key] = b"new bytes"
    elif damage == "bad_pages":
        references["artifacts"][1]["description"]["page_count"] = 2
    elif damage == "missing_store":
        references["sources"]["omitted-store"] = "empty-capture"
    elif damage == "unverified_original":
        originals[tuple(references["artifacts"][0]["identity"])] = next(iter(originals.values()))
    elif damage == "omitted_membership":
        row = histories[0]["tables"]["work_order_print_jobs"]["records"][0]
        row["values"]["work_order_ids"] = '["unlisted-member"]'
        raw = {key: value for key, value in row.items() if key != "sha256"}
        row["sha256"] = sha256(json.dumps(raw, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    elif damage == "extra_capture_field":
        histories[0]["debug"] = "synthetic unrelated configuration"
    else:
        references["records"][0]["disposition"] = "retain-active"
    with pytest.raises(InventoryError):
        prepare_rehearsal(selected, policies, histories, references, originals)


def test_selected_captures_restore(clusters, tmp_path):
    directory = os.environ.get("PCMRP_REHEARSAL_CAPTURES")
    if not directory:
        pytest.skip("No retained captures supplied for the isolated operator rehearsal")
    root = Path(directory)
    pins_path = os.environ.get("PCMRP_REHEARSAL_PINS")
    if not pins_path:
        pytest.fail("Select the independently retained capture digest list", pytrace=False)
    pins = json.loads(Path(pins_path).read_bytes())

    def read(name):
        data = (root / f"{name}.json").read_bytes()
        if sha256(data).hexdigest() != pins.get(name):
            pytest.fail("An operator-selected capture differs from its retained digest", pytrace=False)
        return json.loads(data)

    shared = "shared-companion-store-1"
    policy = {
        shared: read("shared-policy-capture")["policyCapture"],
        "laptop-companion-store-1": read("local-policy-capture")["policyCapture"],
    }
    work = [
        read(name)["legacyWorkCapture"]
        for name in ("shared-legacy-history", "laptop-queue-history-v2", "laptop-companion-history-v2")
    ]
    reference_capture = read("legacy-reference-capture")
    canonical = json.dumps(reference_capture, sort_keys=True, separators=(",", ":")).encode()
    assert sha256(canonical).hexdigest() == pins.get("canonical-reference-capture")
    plan = prepare_rehearsal(shared, policy, work, reference_capture, {})
    assert plan.findings == {"missing-references": 83, "unresolved-provenance": 7}
    assert len(plan.baseline.values.overrides) == 4546
    assert sum(entry.identity[1].startswith("work_order_") for entry in plan.entries) == 14003
    rehearsal(clusters, tmp_path, plan)


def _read_originals(service, kind, job_id, result):
    if kind == "report":
        originals = [result["artifact"]]
        read = service.content
    elif kind == "individual":
        originals = [result["artifact"], *(row["artifact"] for row in result["packets"])]
        read = service.individual_content
    else:
        originals = [row["artifact"] for row in result["originals"]]
        read = service.book_content
    contents = []
    for descriptor in originals:
        query = ReportContentQuery(
            job_id=job_id.hex, artifact_id=descriptor["artifact_id"], sha256=descriptor["sha256"], offset=0
        )
        result = read(ADMIN, query)
        assert result["next_offset"] is None
        data = base64.b64decode(result["data_base64"], validate=True)
        assert sha256(data).hexdigest() == descriptor["sha256"]
        contents.append(data)
    return contents


def _completed(service, command):
    admitted = service.admit(ADMIN, command)
    assert service.step()
    receipt = service.admit(ADMIN, command)
    assert receipt.job_id == admitted.job_id and receipt.state == "completed", receipt
    return receipt


def _document_commands(source, library, inputs, day):
    common = {
        "generation_id": source.generation_id,
        "policy_revision": 1,
        "business_date": day,
    }
    selected_library = {"resource_id": library.resource.resource_id, "generation_id": library.generation_id}
    return (
        (
            "report",
            PrepareReport(
                **common, command_id=uuid4(), table_id=inputs["table_id"], sales_order=("SO1",), visible_parts=("COMP",)
            ),
        ),
        ("individual", individual_command((None, None, source), library, business_date=day.isoformat())),
        (
            "book",
            PrepareBook.model_validate_json(
                json.dumps(
                    {
                        "command_id": str(uuid4()),
                        "generation_id": source.generation_id,
                        "policy_revision": 1,
                        "business_date": day.isoformat(),
                        "library": selected_library,
                        "sales_order": ["SO1"],
                        "sections": BookSections(checklist=False, production_orders_report=True).model_dump(
                            exclude_none=True
                        ),
                        "forced_work_order_part_numbers": ["COMP"],
                    }
                )
            ),
        ),
    )


def _generate(service, kind, preparation):
    fields = {}
    if kind == "individual":
        basis, digest, items = service.individual_preparation_basis(ADMIN, preparation)
        command_type = GenerateIndividual
        fields["items"] = items
    elif kind == "book":
        basis, digest = service.book_preparation_basis(ADMIN, preparation)
        command_type = GenerateBook
        fields["delivery_mode"] = "print"
    else:
        basis, digest = service.preparation_basis(ADMIN, preparation)
        command_type = GenerateReport
    return command_type(
        command_id=uuid4(),
        generation_id=basis.generation_id,
        policy_revision=basis.policy_revision,
        business_date=basis.business_date,
        preparation_id=preparation,
        preparation_result_sha256=digest,
        accepted_warning_ids=tuple(service.reviewed(ADMIN, preparation)["warning_ids"]),
        **fields,
    )


def _resource_inventory(root, names):
    return {
        path.relative_to(root): sha256(path.read_bytes()).hexdigest()
        for name in names
        for path in (root / name).rglob("*")
        if path.is_file()
    }


def test_restore_keeps_all_five_workflows(clusters, tmp_path, monkeypatch):
    if os.name != "nt" or not HOST.is_file():
        pytest.skip("Windows document host required for workflow restore")
    # The .NET Framework host needs room for attempt and PDF names.
    workspace_root = Path(tempfile.mkdtemp(prefix="pcmrp-restore-")).resolve(strict=True)
    (tmp_path / "workspace-location.txt").write_text(str(workspace_root), encoding="utf-8")
    shared, policies, work, references, originals = synthetic_capture()
    values = baseline().model_dump(mode="json")
    policies[shared]["tables"] = {
        "overrides": values["overrides"],
        "part_types": values["part_types"],
        "part_lead_overrides": [],
    }
    plan = prepare_rehearsal(shared, policies, work, references, originals)

    def workflows(database):
        # This test explicitly snapshots the local resource roots once the
        # worker is idle. The restore opens copies at different paths.
        first = workspace_root / "source"
        first.mkdir()
        roots = first / "generations"
        roots.mkdir()
        workspace = first / "documents"
        workspace.mkdir()
        sources = SourcePublications(database, generations=roots, source_instance=UUID(INSTANCE))
        source = generation(roots, stock=-2)
        sources.publish(source, expected_generation=None)
        publications, library, _ = published_library(database, first, monkeypatch)
        day = date.fromisoformat(planning_as_of_date())
        report_query = {
            "aerials": [],
            "sales_order": ["SO1"],
            "unit_types": [],
            "include_sub_assemblies": False,
        }
        with LocalInventoryViews().open(source, plan.baseline.values, day) as view:
            inventory = view.read("query", {"query": "COMP", "limit": 20})
            inputs = view.read("report_inputs", report_query)["result"]
        assert any(row["part_number"] == "COMP" and row["net_needed"] == 7 for row in inputs["items"])
        drawing = library.read_pdf("one")
        saved = []

        def coordinator(db, directory, libraries):
            return ReportService(
                db,
                source_instance=UUID(INSTANCE),
                generations=directory / "generations",
                execution=DocumentExecution(HOST, Path(sys.executable), directory / "documents", source_entry=ENTRY),
                boot_id=uuid4(),
                libraries=libraries,
            )

        service = coordinator(database, first, publications)
        claim = None
        group_id = uuid4()
        with service.worker():
            for kind, prepare in _document_commands(source, library, inputs, day):
                prepared = _completed(service, prepare)
                command = _generate(service, kind, prepared.job_id)
                completed = _completed(service, command)
                result = service.result(ADMIN, completed.job_id)
                saved.append(
                    (
                        kind,
                        prepare,
                        prepared,
                        command,
                        completed,
                        result,
                        _read_originals(service, kind, completed.job_id, result),
                    )
                )
                if kind == "book":
                    descriptor = result["originals"][0]["artifact"]
                    claim = BookPrintClaim.model_validate_json(
                        json.dumps(
                            {
                                "job_id": completed.job_id.hex,
                                "artifact_id": descriptor["artifact_id"],
                                "sha256": descriptor["sha256"],
                                "device_id": str(uuid4()),
                                "expected_context": {"instance_id": str(database.instance_id), "actor_sid": ADMIN.sid},
                            }
                        )
                    )
                    service.claim_book_print(ADMIN, claim, group_id)
            assert not service.step()

        archive = workspace_root / "archive"
        roots_to_copy = ("generations", "documents", "published-library")
        files = _resource_inventory(first, roots_to_copy)
        archive.mkdir()
        for name in roots_to_copy:
            shutil.copytree(first / name, archive / name)
        assert _resource_inventory(archive, roots_to_copy) == files

        def verify(recovered):
            destination = workspace_root / "target"
            shutil.copytree(archive, destination)
            assert _resource_inventory(destination, roots_to_copy) == files
            restored_source = (
                SourcePublications(recovered, generations=destination / "generations", source_instance=UUID(INSTANCE))
                .current()
                .generation
            )
            restored_values = PolicyService(recovered, source_instance=UUID(INSTANCE)).read(ADMIN).values
            with LocalInventoryViews().open(restored_source, restored_values, day) as view:
                assert view.read("query", {"query": "COMP", "limit": 20}) == inventory
                assert view.read("report_inputs", report_query)["result"] == inputs
            restored_library = LibraryPublications(
                destination / "published-library", instance_id=recovered.instance_id, resource=library.resource
            )
            assert restored_library.current().read_pdf("one") == drawing
            service = coordinator(recovered, destination, restored_library)
            with service.worker():
                for kind, prepare, prepared, command, completed, result, bytes_before in saved:
                    assert service.admit(ADMIN, prepare) == prepared
                    assert service.admit(ADMIN, command) == completed
                    assert service.result(ADMIN, completed.job_id) == result
                    assert _read_originals(service, kind, completed.job_id, result) == bytes_before
                assert claim is not None
                with pytest.raises(StoreConflict, match="different dispatch"):
                    service.claim_book_print(ADMIN, claim, uuid4())
                service.claim_book_print(ADMIN, claim, group_id)
                assert not service.step()
            (tmp_path / "workflow-restore-verification.json").write_text(
                json.dumps(
                    {
                        "generation": restored_source.generation_id,
                        "businessDate": day.isoformat(),
                        "resourceFilesVerified": len(files),
                        "documentOriginalsVerified": {kind: len(data) for kind, *_, data in saved},
                        "inventoryAndReportRowsEqual": True,
                        "drawingBytesEqual": True,
                        "newWorkQueued": False,
                    },
                    indent=2,
                ),
                encoding="utf-8",
            )

        return verify

    rehearsal(clusters, tmp_path, plan, workloads=workflows)
