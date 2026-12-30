"""Select a complete Management backup WAL range from verified cloud receipts."""

import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime

WAL_BYTES = 16 * 1024 * 1024
HASH = re.compile(r"[0-9a-f]{64}")
OBJECT_NAME = re.compile(r"companion-production-[A-Za-z0-9_.-]+\.pmb")
POSITION = re.compile(r"([0-9A-F]{1,8})/([0-9A-F]{1,8})")
WAL_SEGMENT = re.compile(r"[0-9A-F]{24}")


@dataclass(frozen=True)
class RecoverySelection:
    base: dict
    application: dict
    wal: tuple[dict, ...]


class _DifferentBase(ValueError):
    pass


def _position(value):
    match = POSITION.fullmatch(value) if isinstance(value, str) else None
    if match is None:
        raise ValueError("Invalid application WAL position")
    high, low = (int(field, 16) for field in match.groups())
    return (high << 32) + low


def _wal_key(name):
    if not isinstance(name, str) or WAL_SEGMENT.fullmatch(name) is None:
        raise ValueError("Invalid archived WAL segment")
    timeline, high, low = name[:8], name[8:16], int(name[16:], 16)
    if low >= 256:
        raise ValueError("Archived WAL segment does not fit the 16 MiB format")
    return timeline, int(high, 16) * 256 + low


def _validate_receipt(receipt):
    if (
        not isinstance(receipt, dict)
        or not isinstance(receipt.get("source"), dict)
        or not isinstance(receipt.get("destination"), dict)
    ):
        raise TypeError("Cloud receipt is incomplete")
    source, destination = receipt["source"], receipt["destination"]
    if (
        not OBJECT_NAME.fullmatch(str(source.get("file", "")))
        or not HASH.fullmatch(str(source.get("sha256", "")))
        or type(source.get("bytes")) is not int
        or source["bytes"] < 1
        or destination.get("name") != source["file"]
        or type(destination.get("bytes")) is not int
        or destination.get("bytes") != source["bytes"]
        or str(destination.get("sha256", "")).lower() != source["sha256"]
        or not isinstance(destination.get("itemId"), str)
        or not re.fullmatch(r"[A-Za-z0-9]+", destination["itemId"])
        or destination.get("scopeCheckDenied") is not True
        or type(destination.get("session")) is not int
        or destination.get("session") != 0
        or not re.fullmatch(r"[0-9]{10,20}", str(source.get("systemIdentifier", "")))
    ):
        raise ValueError("Cloud receipt does not bind a verified backup object")
    if source.get("kind") not in {"base", "application", "wal"}:
        raise ValueError("Cloud receipt has an unknown package kind")
    try:
        created = datetime.fromisoformat(source["createdUtc"])
        uploaded = datetime.fromisoformat(receipt["uploadedUtc"])
    except (KeyError, ValueError, TypeError) as error:
        raise ValueError("Cloud receipt date is invalid") from error
    if created.utcoffset() is None or uploaded.utcoffset() is None or uploaded < created:
        raise ValueError("Cloud receipt dates require ordered instants")
    return created


def select_recovery(receipts, *, verified_predecessor=None):
    """Select a replay candidate within contiguous same-timeline WAL.

    When provided, verified_predecessor must read the named predecessor from
    the authenticated manifest of the supplied receipt. The selector then
    chooses the highest covered watermark reachable from a verified base.
    Verify the restored bytes and actual replay before accepting the candidate.
    """
    if not isinstance(receipts, (list, tuple)) or not receipts:
        raise ValueError("A nonempty cloud receipt inventory is required")
    validated = [(_validate_receipt(receipt), receipt) for receipt in receipts]
    by_name = {receipt["source"]["file"]: receipt for _, receipt in validated}
    if len({name.casefold() for name in by_name}) != len(validated):
        raise ValueError("Duplicate cloud receipt")
    bases = [entry for entry in validated if entry[1]["source"]["kind"] == "base"]
    if not bases:
        raise ValueError("A verified base backup is required")
    latest, newest = max(bases, key=lambda entry: entry[0])
    if sum(created == latest for created, _ in bases) != 1:
        raise ValueError("The latest base backup has multiple receipts")
    system = newest["source"]["systemIdentifier"]
    best = None
    best_position = -1
    for created, base in sorted(bases, key=lambda entry: entry[0], reverse=True):
        if base["source"]["systemIdentifier"] == system:
            selected = _covered_recovery(created, base, validated, by_name, verified_predecessor, best_position)
            if selected is None:
                continue
            if verified_predecessor is None:
                return selected
            best = selected
            source = selected.application["source"]
            best_position = _position(source.get("walThrough", source.get("applicationWalThrough")))
    if best is not None:
        return best
    raise ValueError("The base application watermark lies beyond contiguous archived WAL")


def _covered_recovery(base_date, base, validated, by_name, verified_predecessor, after):
    base_source = base["source"]
    timeline, first = _wal_key(base_source["firstWalSegment"])
    wal = {}
    for created, receipt in validated:
        source = receipt["source"]
        if (
            source["kind"] == "wal"
            and source["systemIdentifier"] == base_source["systemIdentifier"]
            and WAL_SEGMENT.fullmatch(str(source.get("segment", "")))
        ):
            key, index = _wal_key(source["segment"])
            if key != timeline:
                if created >= base_date:
                    raise ValueError("A newer WAL timeline requires application ancestry review")
                continue
            if index < first:
                continue
            if index in wal:
                raise ValueError("Ambiguous archived WAL segment")
            raw_hash = str(source.get("sourceSha256", ""))
            if not HASH.fullmatch(raw_hash):
                raise ValueError("Archived WAL receipt lacks its original checksum")
            expected = f"companion-production-{source['systemIdentifier']}-wal-{source['segment']}-{raw_hash}.pmb"
            if source["file"] != expected:
                raise ValueError("Archived WAL filename differs from its receipt")
            wal[index] = receipt
    next_missing = first
    while next_missing in wal:
        next_missing += 1
    starting_position = _position(base_source["applicationWalThrough"])
    if not first <= starting_position // WAL_BYTES < next_missing:
        return None
    candidates = defaultdict(list, {starting_position: [base]})
    for created, receipt in validated:
        source = receipt["source"]
        if (
            source["kind"] == "application"
            and source["systemIdentifier"] == base_source["systemIdentifier"]
            and created >= base_date
        ):
            position = _position(source["walThrough"])
            if position >= starting_position and first <= position // WAL_BYTES < next_missing:
                candidates[position].append(receipt)
    for end in sorted(candidates, reverse=True):
        if end <= after:
            break
        matching = candidates[end]
        if verified_predecessor is not None:
            matching = _same_base_layers(matching, base, by_name, verified_predecessor)
        if matching:
            application = _latest_layer(matching, verified_predecessor)
            return RecoverySelection(
                base, application, tuple(wal[index] for index in range(first, end // WAL_BYTES + 1))
            )
    return None


def _same_base_layers(candidates, base, by_name, verified_predecessor):
    def read_manifest(receipt, _):
        previous = None if receipt["source"]["kind"] == "base" else verified_predecessor(receipt)
        return None, {"previous": previous}

    matches = []
    for application in candidates:
        try:
            collect_application_layers(RecoverySelection(base, application, ()), by_name, read_manifest)
        except _DifferentBase:
            continue
        matches.append(application)
    return matches


def _latest_layer(candidates, verified_predecessor):
    if len(candidates) == 1:
        return candidates[0]
    if verified_predecessor is None:
        raise ValueError("The latest application watermark has multiple receipts requiring verified ancestry")
    by_name = {receipt["source"]["file"]: receipt for receipt in candidates}
    predecessors = {
        name: verified_predecessor(receipt) if receipt["source"]["kind"] == "application" else None
        for name, receipt in by_name.items()
    }
    if any(parent is not None and not isinstance(parent, str) for parent in predecessors.values()):
        raise ValueError("The verified application predecessor is invalid")
    heads = by_name.keys() - set(predecessors.values())
    if len(heads) != 1:
        raise ValueError("The latest application watermark has ambiguous ancestry")
    head = current = heads.pop()
    visited = set()
    while current in by_name and current not in visited:
        visited.add(current)
        current = predecessors[current]
    if current in visited or len(visited) != len(by_name):
        raise ValueError("The latest application watermark has ambiguous ancestry")
    return by_name[head]


def collect_application_layers(selection, by_name, read_layer):
    """Follow authenticated predecessors to the selected base without advancing WAL."""
    system = selection.base["source"]["systemIdentifier"]
    selected = selection.application
    upper_position = None
    layers = []
    visited = set()
    while True:
        source = selected["source"]
        kind = source["kind"]
        if kind not in ("base", "application") or source["systemIdentifier"] != system:
            raise ValueError("Application chain has an unexpected package or cluster")
        watermark = source["applicationWalThrough"] if kind == "base" else source["walThrough"]
        position = _position(watermark)
        if source["file"] in visited or (upper_position is not None and position > upper_position):
            raise ValueError("Application chain moves backwards or contains a cycle")
        if kind == "base" and selected != selection.base:
            raise _DifferentBase("Latest application chain does not start at the selected base")
        upper_position = position
        visited.add(source["file"])
        layer = read_layer(selected, watermark)
        layers.append(layer)
        if kind == "base":
            return layers
        predecessor = layer[1]["previous"]
        if not isinstance(predecessor, str) or predecessor not in by_name:
            raise ValueError("Application chain is missing its verified predecessor")
        selected = by_name[predecessor]
