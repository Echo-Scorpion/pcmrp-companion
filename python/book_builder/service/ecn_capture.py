"""Compare the actual planning input with immutable native verification evidence."""

from datetime import datetime

from .assembly_copy_native import matches_copy as matches_delivery
from .bom_direct_release import _row
from .bom_editor import _digest, source_structure
from .bom_release_file import _native_records, _source_occurrences, observed_native_metadata
from .part_ecn import official_fields, resolve_master_spelling, source_master


def observed_bom(reader, number, records=None):
    source = source_structure(reader, number)
    if not source:
        return None
    header, lines = source
    routing = header["source_routing"]
    if routing["state"] != "available":
        return None
    if records is None:
        fields, rows = _native_records(reader, number)
    else:
        fields, groups = records
        rows = groups.get(number, ())
    matched = _source_occurrences(lines, rows)
    return dict(
        kind=header["part_kind"],
        revision=header["source_revision"],
        rows=[_row(fields, matched[line.line_id]) for line in lines],
        header=routing["records"][0] if routing["records"] else None,
    )


def manual_evidence(header):
    return _digest(
        [
            header["parent_part_number"],
            header["source_revision"],
            header["part_kind"],
            header["source_fingerprint"],
            header["source_routing"]["fingerprint"],
        ]
    )


def matches_bom(reader, number, series, details, generation_id, records=None, intent=None):
    master = reader.get_part(number)
    if not master or (master.get("REV_LEVEL") or "") != series or master.get("PART_ASSY") != details.get("kind"):
        return False
    native = details.get("native_readback_sha256")
    # A release operation cannot fall back to the manual comparison path if
    # its readback evidence is missing, even in the same generation.
    if details.get("operation_id") and not native:
        return False
    if native:
        if not details.get("operation_id"):
            return False
        if intent and (intent.get("new_master") or intent.get("convert_master")):
            actual = official_fields(source_master(reader, number)[0])
            expected = intent.get("new_master") or intent["convert_master"] | dict(kind="A")
            if not actual or any(actual.get(k) != v for k, v in expected.items()):
                return False
        snapshot = observed_bom(reader, number, records)
        return bool(snapshot and _digest(snapshot) == native)
    # Signed comparison already proved this exact, immutable generation. A later
    # generation must independently agree, including the routing and protected columns.
    if details.get("generation") == generation_id:
        return True
    if not details.get("observation"):
        return False
    header, lines = source_structure(reader, number)
    if manual_evidence(header) != details["observation"]:
        return False
    expected = details.get("native_metadata_sha256")
    return (
        expected is None or observed_native_metadata(reader, header, [line.model_dump() for line in lines]) == expected
    )


def matches_part(reader, ecn, target):
    if not target or not ecn.get("operation_id") or not ecn.get("proposal_id") or ecn.get("status") != "verified":
        return False
    proposed = ecn.get("proposed")
    if not isinstance(proposed, dict) or not isinstance(proposed.get("unit"), str):
        return False
    number = ecn["part_number"]
    row = reader.get_part(number)
    if not row:
        return False
    revision = row.get("REV_LEVEL") or ""
    if ecn["before"] is not None:
        if not isinstance(ecn["before"], dict) or not ecn["before"]:
            return False
        if _digest([number, revision, ecn["before"]]) != ecn["source_fingerprint"]:
            return False
    elif revision:
        # The native create intent starts a new identity at the blank revision.
        return False
    actual = source_master(reader, number)[0]
    if proposed.get("part_type") and actual["part_type"] != proposed["part_type"]:
        return False
    if resolve_master_spelling(official_fields(proposed), target) is None:
        return False
    if number in reader.normalized_master_units:
        return resolve_master_spelling(target, official_fields(actual)) is not None
    return official_fields(actual) == target


def matches_copy(reader, payload, records=None):
    if not payload or not payload.get("branches"):
        return False
    observed = {}
    for branch in payload["branches"]:
        number = branch["parent"]
        snapshot = observed_bom(reader, number, records)
        if not snapshot:
            return False
        fields = source_master(reader, number)[0]
        observed[number] = snapshot | dict(new_master=dict(description=fields["description"], unit=fields["unit"]))
    return matches_delivery(payload, observed)


def eligible(row, generation_id, captured, now):
    if captured > now or row["saved_at"] > now:
        return False
    details = row["details"]
    if not isinstance(details, dict):
        return False
    if row["action"] == "verify" and details.get("generation") == generation_id and not details.get("operation_id"):
        return True
    observed = details.get("native_observed_at")
    if observed is None:
        return captured > row["saved_at"]
    try:
        stamp = datetime.fromisoformat(observed)
    except (ValueError, TypeError):
        return False
    return stamp.tzinfo is not None and captured > stamp
