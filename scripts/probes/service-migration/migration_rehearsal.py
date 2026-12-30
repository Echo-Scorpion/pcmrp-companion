"""Prepare the selected policy and inactive archive for an isolated rehearsal.

The inputs are existing captures. This module has no database, filesystem,
queue, or print access. Capture identities and stable store keys stay distinct.
"""

import json
from collections import Counter
from dataclasses import dataclass
from hashlib import sha256

from book_builder.document_artifact import ArtifactError, describe_pdf_bytes
from book_builder.service.enrollment import Baseline
from book_builder.service.policy_values import PolicyValues
from history_archive import HistoryArchive
from inventory_errors import InventoryError
from legacy_work_capture import TABLE_FIELDS, _cell, _key, _references
from policy_reconciliation import FIELDS, _capture, _encoded
from reference_reconciliation import review_references


@dataclass(frozen=True)
class ArchiveEntry:
    identity: tuple[str, str, str]
    data: bytes

    @property
    def digest(self):
        return sha256(self.data).hexdigest()


@dataclass(frozen=True)
class Rehearsal:
    baseline: Baseline
    entries: tuple[ArchiveEntry, ...]
    findings: dict[str, int]


def prepare_rehearsal(shared_store, policy_captures, work_captures, references, originals, *, history=()):
    """Validate the captured slice and prepare an archive with no active work."""
    if shared_store not in policy_captures:
        raise InventoryError("The selected shared policy capture is absent")
    entries = {}

    def retain(identity, data):
        if identity in entries:
            raise InventoryError("Duplicate archive identity")
        entries[identity] = ArchiveEntry(identity, data)

    for store, capture in policy_captures.items():
        if not isinstance(store, str) or not store.strip() or len(store) > 128:
            raise InventoryError("Policy capture has no stable store identity")
        indexed, findings, _ = _capture(capture)
        raw_capture = _encoded(capture)
        retain((store, "policy_capture", "capture"), raw_capture)
        for table, fields in FIELDS.items():
            for row in capture["tables"][table]:
                retain((store, table, row[fields[0]]), _encoded(row))
        if store == shared_store:
            if findings:
                raise InventoryError("Selected shared policy has unresolved values")
            values = PolicyValues.model_validate(
                {
                    "overrides": tuple(indexed["overrides"].values()),
                    "part_types": tuple(indexed["part_types"].values()),
                    "lead_overrides": tuple(indexed["part_lead_overrides"].values()),
                }
            )
            baseline = Baseline(source_id=store, capture_sha256=sha256(raw_capture).hexdigest(), values=values)

    review = review_references(references, originals)
    dispositions = {tuple(row["identity"]): row["disposition"] for row in references["records"]}
    for finding in review["findings"]:
        if finding["reason"] not in {
            "missing-references",
            "unresolved-provenance",
            "original-description-absent",
            "original-bytes-absent",
        }:
            raise InventoryError("A reference finding prevents the isolated transfer")
        if (
            finding["reason"] in {"missing-references", "unresolved-provenance"}
            and dispositions[tuple(finding["identity"])] != "archive-inactive"
        ):
            raise InventoryError("An unresolved record is not confined to inactive history")
    work_stores = [capture.get("sourceId") for capture in work_captures]
    if len(work_stores) != len(references["sources"]) or set(work_stores) != set(references["sources"]):
        raise InventoryError("Work capture does not cover every declared store")
    reference_rows = {tuple(row["identity"]): row for row in references["records"]}
    for capture in work_captures:
        _retain_work(capture, references["sources"], reference_rows, retain)
    if reference_rows:
        raise InventoryError("Reference inventory contains uncaptured work")
    linked = {tuple(identity) for row in references["records"] for identity in row["artifacts"]}
    declared = {tuple(row["identity"]) for row in references["artifacts"]}
    if linked != declared:
        raise InventoryError("Historical artifact membership differs from the capture")
    for row in references["artifacts"]:
        identity = tuple(row["identity"])
        if identity in originals:
            description = row["description"]
            if description is None:
                raise InventoryError("Historical original bytes require a retained descriptor")
            data = originals[identity]
            try:
                observed = describe_pdf_bytes(data)
            except ArtifactError as exc:
                raise InventoryError("Historical original is not a readable PDF") from exc
            for field in ("page_count", "page_sizes"):
                if observed[field] != description.get(field):
                    raise InventoryError("Historical PDF page description differs")
            retain(identity, data)
    retain((shared_store, "reference_capture", "capture"), _encoded(references))
    retain((shared_store, "reference_review", "findings"), _encoded(review))
    findings = Counter(row["reason"] for row in review["findings"])
    for archive in history:
        if not isinstance(archive, HistoryArchive):
            raise InventoryError("Historical records require a verified archive")
        selected = references["sources"].get(archive.source_id, archive.read_view_id)
        if selected != archive.read_view_id:
            raise InventoryError("Historical records differ from the selected store read view")
        for identity, payload in archive.records.items():
            retain(identity, payload)
        findings.update(archive.findings)
    return Rehearsal(
        baseline,
        tuple(entries[key] for key in sorted(entries)),
        dict(findings),
    )


def _retain_work(capture, sources, reference_rows, retain):
    if (
        set(capture)
        != {
            "schema",
            "sourceId",
            "readViewId",
            "tables",
            "disposition",
            "transferReady",
            "automaticReplayAllowed",
            "limitation",
        }
        or capture.get("schema") != "companion-legacy-work-capture-2"
        or capture.get("disposition") != "archive-inactive"
        or capture.get("transferReady") is not False
        or capture.get("automaticReplayAllowed") is not False
        or set(capture.get("tables", {})) != set(TABLE_FIELDS)
    ):
        raise InventoryError("Unsupported inactive work capture")
    store = capture["sourceId"]
    if store not in sources or sources[store] != capture.get("readViewId"):
        raise InventoryError("Legacy work read view differs from its reference inventory")
    retain(
        (store, "work_capture", "capture"), _encoded({key: value for key, value in capture.items() if key != "tables"})
    )
    for table, evidence in capture["tables"].items():
        fields = {"present", "records"} if evidence.get("present") is True else {"present"}
        if set(evidence) != fields or type(evidence["present"]) is not bool:
            raise InventoryError("Legacy table presence is invalid")
        retain((store, "work_table", table), json.dumps(evidence["present"]).encode())
        for record in evidence.get("records", ()):
            if set(record) != {"identity", "values", "references", "referenceIssues", "sqlNullJsonFields", "sha256"}:
                raise InventoryError("Historical work row has unclassified fields")
            identity = tuple(record["identity"])
            values = record["values"]
            if (
                len(identity) != 3
                or identity[:2] != (store, table)
                or set(values) != set(TABLE_FIELDS[table])
                or _key(values[TABLE_FIELDS[table][0]]) != identity[2]
            ):
                raise InventoryError("Work row has the wrong source or table")
            for cell in values.values():
                _cell(cell)
            derived_references, issues = _references(store, table, values)
            if record["references"] != derived_references or record["referenceIssues"] != issues:
                raise InventoryError("Historical work links differ from their original values")
            null_fields = record["sqlNullJsonFields"]
            if null_fields not in ([], ["work_order_ids"]) or (
                null_fields and (table != "work_order_print_jobs" or values["work_order_ids"] is not None)
            ):
                raise InventoryError("Historical work SQL null markers differ from their original values")
            ref = reference_rows.pop(identity, None)
            if ref is None or ref["disposition"] != "archive-inactive" or ref["references"] != record["references"]:
                raise InventoryError("Historical work disposition or references differ")
            raw = _encoded({key: value for key, value in record.items() if key != "sha256"})
            if sha256(raw).hexdigest() != record["sha256"]:
                raise InventoryError("Historical work row digest differs")
            retain(identity, _encoded(record))
