"""Decode one selected completed capture inside its owned setup operation.

The administrator verifies the reader/task/package permissions and keeps the
task stopped for this operation. Neither the application nor this worker can
select a share path, acquire source data, publish a generation or remove files.
Only the existing canonical decoder reads the copied FoxPro bytes.
"""

import json
import re
from contextlib import ExitStack
from hashlib import sha256
from pathlib import Path
from uuid import UUID

from book_builder.bridge_assertions import valid_sid
from book_builder.pilot.enrollment_files import ordinary, read_bytes, read_text, unique_object
from pcmrp.source_generation import prepare_source_generation

_DIGEST = re.compile(r"[a-f0-9]{64}")
_FILE = re.compile(r"(?:(?:PARTMAST|BOM|SALES|INVOICE|PURCHASE)\.(?:DBF|FPT|DBT)|(?:RTMPLATE|PARTVEND|ADDRBOOK)\.DBF)")


def _identity(value, *, compact=False):
    if not isinstance(value, str):
        raise ValueError("Invalid source preparation identity")
    parsed = UUID(value)
    if not parsed.int or (parsed.hex if compact else str(parsed)) != value:
        raise ValueError("Invalid source preparation identity")
    return value


def prepare_capture(root: Path, request: str) -> dict:
    """Prepare a new private generation; no database access or active pointer."""
    operation = root / "admin/operations" / _identity(request, compact=True)
    if read_bytes(operation / "setup.launch", 64) != b"companion-setup-1":
        raise ValueError("Missing native source preparation claim")
    # The native owner supplies Environment.MachineName. A sanitized child has
    # no COMPUTERNAME; Python's DNS hostname can differ from the NetBIOS name.
    host_name = read_text(operation / "host.name", 256)
    instance = _identity(read_text(root / "admin/service.id", 36))
    source = _identity(read_text(root / "admin/source-instance.id", 36))
    if (
        read_text(root / "backend/instance.id", 36) != instance
        or read_text(root / "backend/source-instance.id", 36) != source
    ):
        raise ValueError("Source preparation enrollment differs")
    encoded = read_bytes(root / "admin/source-capture.json", 4096)
    selected = json.loads(encoded, object_pairs_hook=unique_object)
    if (
        not isinstance(selected, dict)
        or set(selected)
        != {
            "schema",
            "instance_id",
            "source_instance_id",
            "capture_id",
            "reader_configuration_sha256",
            "receipt_sha256",
        }
        or selected["schema"] != "companion-source-capture-1"
        or selected["instance_id"] != instance
        or selected["source_instance_id"] != source
        or any(
            not isinstance(selected[key], str) or _DIGEST.fullmatch(selected[key]) is None
            for key in ("reader_configuration_sha256", "receipt_sha256")
        )
    ):
        raise ValueError("Invalid selected source capture")
    capture_id = _identity(selected["capture_id"], compact=True)
    # Fixed sibling of the installed service root, never a path from JSON.
    reader = root.parent / "PCMRPSourceReader"
    configuration_bytes = read_bytes(reader / "reader.json", 8192)
    if sha256(configuration_bytes).hexdigest() != selected["reader_configuration_sha256"]:
        raise ValueError("Selected source reader configuration changed")
    configuration = json.loads(configuration_bytes, object_pairs_hook=unique_object)
    if (
        not isinstance(configuration, dict)
        or set(configuration) != {"schema", "instanceId", "host", "source", "sid"}
        or configuration["schema"] != "pcmrp-source-reader-1"
        or configuration["instanceId"] != source
        or configuration["host"] != host_name
        or not valid_sid(configuration["sid"])
        or not isinstance(configuration["source"], str)
        or re.fullmatch(r"\\\\[A-Za-z0-9.-]+\\[A-Za-z0-9$ _-]+(?:\\[A-Za-z0-9 _-]+)+", configuration["source"]) is None
    ):
        raise ValueError("Source reader enrollment differs")
    capture = reader / "captures" / capture_id
    receipt = read_bytes(capture / "complete.json", 16384)
    if sha256(receipt).hexdigest() != selected["receipt_sha256"]:
        raise ValueError("Selected completed source capture changed")
    paths = tuple(path for path in capture.iterdir() if path.name != "complete.json")
    if not 4 <= len(paths) <= 16 or any(_FILE.fullmatch(path.name) is None for path in paths):
        raise ValueError("Unexpected source capture membership")
    with ExitStack() as stack:
        streams = {}
        for path in paths:
            ordinary(path)
            if not path.is_file() or path.stat().st_nlink != 1:
                raise ValueError("Expected an ordinary captured source file")
            streams[path.name] = stack.enter_context(path.open("rb"))
        generation = prepare_source_generation(
            operation / "generation",
            receipt,
            streams,
            expected_instance=source,
            expected_capture=capture_id,
            expected_sid=configuration["sid"],
        )
    return {
        "schema": "companion-source-prepared-1",
        "instanceId": instance,
        "sourceInstanceId": source,
        "requestId": request,
        "captureId": capture_id,
        "selectionSha256": sha256(encoded).hexdigest(),
        "readerConfigurationSha256": selected["reader_configuration_sha256"],
        "generationId": generation.generation_id,
        "snapshotSha256": generation.snapshot_sha256,
        "receiptSha256": generation.receipt_sha256,
        "capturedAtUtc": generation.captured_at,
    }
