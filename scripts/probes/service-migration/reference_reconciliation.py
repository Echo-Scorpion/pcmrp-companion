"""Review explicit captured references without opening files or granting transfer.

The caller supplies bounded retained bytes, never a path to open. This review
checks byte identity, not PDF/content admission or source-cut completeness.
Operational extraction and final transfer remain separate, unimplemented steps.
"""

from __future__ import annotations

import hashlib
import json

from inventory_errors import InventoryError

from book_builder.retained_bytes import matches_bytes, valid_byte_description

MAX_RECORDS = 20000
MAX_REFERENCES = 40000
MAX_MANIFEST_BYTES = 16 * 1024 * 1024
MAX_ARTIFACT_BYTES = 64 * 1024 * 1024
MAX_JSON_NODES = 1000000
MAX_TEXT_CHARS = 65536
RECORD_FIELDS = {"identity", "disposition", "pending", "provenance", "references", "artifacts"}
DISPOSITIONS = {"retain-active", "archive-inactive", "retain-blocked"}


def _identity(value):
    if (
        not isinstance(value, list)
        or len(value) != 3
        or any(not isinstance(part, str) or not part.strip() or len(part) > 256 for part in value)
    ):
        raise InventoryError("Reference requires source, table and original key")
    return tuple(value)


def _capture_digest(capture):
    # Validate before JSON encoding, including individual string expansion and
    # nesting. The caller owns the input; this function never constructs a full
    # serialized copy. Node/depth bounds also reject cyclic in-memory inputs.
    nodes = 0

    def admit(value, depth=0):
        nonlocal nodes
        nodes += 1
        if nodes > MAX_JSON_NODES or depth > 32:
            raise InventoryError("Reference capture structure bound exceeded")
        if isinstance(value, str):
            if len(value) > MAX_TEXT_CHARS:
                raise InventoryError("Reference capture text bound exceeded")
        elif isinstance(value, dict):
            for key, item in value.items():
                if not isinstance(key, str):
                    raise InventoryError("Reference capture requires JSON text keys")
                admit(key, depth + 1)
                admit(item, depth + 1)
        elif isinstance(value, list):
            for item in value:
                admit(item, depth + 1)
        elif value is not None and type(value) not in (int, float, bool):
            raise InventoryError("Reference capture requires finite JSON")

    admit(capture)
    digest, length = hashlib.sha256(), 0
    try:
        chunks = json.JSONEncoder(sort_keys=True, separators=(",", ":"), allow_nan=False).iterencode(capture)
        for chunk in chunks:
            # ensure_ascii defaults to true; chunk characters are encoded bytes.
            length += len(chunk)
            if length > MAX_MANIFEST_BYTES:
                raise InventoryError("Reference capture byte bound exceeded")
            digest.update(chunk.encode("ascii"))
    except (TypeError, ValueError, RecursionError) as exc:
        if isinstance(exc, InventoryError):
            raise
        raise InventoryError("Reference capture requires finite JSON") from exc
    return digest.hexdigest()


def review_references(capture, retained_bytes):
    """Return findings for a selected capture; never infer replay or readiness.

    Identities are [sourceId, table, originalKey], including for artifacts.
    Different source identities are never deduplicated. Provenance is a
    caller-declared resolved/unresolved finding, not a verification of origin.
    Existing descriptors must come from retained evidence, not current files.
    """
    if not isinstance(capture, dict) or set(capture) != {"schema", "sources", "records", "artifacts"}:
        raise InventoryError("Reference capture envelope is invalid")
    if capture["schema"] != "companion-reference-capture-1":
        raise InventoryError("Reference capture schema is unsupported")
    sources = capture["sources"]
    if (
        not isinstance(sources, dict)
        or not sources
        or len(sources) > 32
        or any(
            not isinstance(key, str)
            or not key.strip()
            or len(key) > 256
            or not isinstance(value, str)
            or not value.strip()
            or len(value) > 256
            for key, value in sources.items()
        )
    ):
        raise InventoryError("Reference capture requires bounded source and read-view identities")
    for name in ("records", "artifacts"):
        if not isinstance(capture[name], list) or len(capture[name]) > MAX_RECORDS:
            raise InventoryError("Reference capture row bound exceeded")
    if not isinstance(retained_bytes, dict) or len(retained_bytes) > MAX_RECORDS:
        raise InventoryError("Retained byte inventory is invalid")
    total = 0
    for key, data in retained_bytes.items():
        if not isinstance(key, tuple) or _identity(list(key)) != key or not isinstance(data, bytes):
            raise InventoryError("Retained byte inventory is invalid")
        total += len(data)
        if total > MAX_ARTIFACT_BYTES:
            raise InventoryError("Retained byte inventory bound exceeded")

    records, artifacts = {}, {}
    for rows, target, fields in (
        (capture["records"], records, RECORD_FIELDS),
        (capture["artifacts"], artifacts, {"identity", "description"}),
    ):
        for row in rows:
            if not isinstance(row, dict) or set(row) != fields:
                raise InventoryError("Reference row has missing or unclassified fields")
            key = _identity(row["identity"])
            if key[0] not in sources:
                raise InventoryError("Reference identity has no captured source")
            if key in target:
                raise InventoryError("Reference capture has duplicate source-qualified identities")
            target[key] = row
    if set(retained_bytes) - set(artifacts):
        raise InventoryError("Retained bytes have no declared artifact")

    findings = []

    def finding(key, reason, reference=None):
        result = {"identity": list(key), "reason": reason}
        if reference is not None:
            result["reference"] = list(reference)
        findings.append(result)

    for key, row in artifacts.items():
        description = row["description"]
        if description is None:
            finding(key, "original-description-absent")
        elif not valid_byte_description(description):
            finding(key, "original-description-invalid")
        elif key not in retained_bytes:
            finding(key, "original-bytes-absent")
        elif not matches_bytes(retained_bytes[key], description):
            finding(key, "original-bytes-mismatch")

    reference_count = 0
    for key, row in records.items():
        if (
            not isinstance(row["disposition"], str)
            or row["disposition"] not in DISPOSITIONS
            or type(row["pending"]) is not bool
            or row["provenance"] not in ("resolved", "unresolved")
        ):
            raise InventoryError("Record disposition, pending state or provenance is invalid")
        if row["provenance"] == "unresolved":
            finding(key, "unresolved-provenance")
        if row["pending"] and row["disposition"] == "retain-active":
            finding(key, "pending-active-work")
        for field, target in (("references", records), ("artifacts", artifacts)):
            refs = row[field]
            if not isinstance(refs, list):
                raise InventoryError("Record references must be an explicit list")
            reference_count += len(refs)
            if reference_count > MAX_REFERENCES:
                raise InventoryError("Reference edge bound exceeded")
            seen = set()
            for reference in refs:
                referenced_key = _identity(reference)
                if referenced_key in seen:
                    raise InventoryError("Record contains duplicate references")
                seen.add(referenced_key)
                if referenced_key not in target:
                    finding(key, "missing-" + field, referenced_key)
                elif (
                    field == "references"
                    and row["disposition"] == "retain-active"
                    and target[referenced_key]["disposition"] != "retain-active"
                ):
                    finding(key, "active-reference-to-inactive-record", referenced_key)

    return {
        "schema": "companion-reference-review-1",
        "captureSha256": _capture_digest(capture),
        "findings": findings,
        "reviewPassed": not findings,
        "transferReady": False,
        "automaticReplayAllowed": False,
        "limitation": (
            "Selected references and original byte identity only; source completeness, declared provenance, "
            "content admission, pending-work receipts and authority transfer require separate verification"
        ),
    }
