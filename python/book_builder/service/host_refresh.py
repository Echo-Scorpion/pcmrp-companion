"""One protected host request for the existing prepared-source publisher.

The administrator owns input and generation permissions/lifetimes. This module
never captures FoxPro, controls a task, accepts client paths, or rebases a failed
publication. One bounded result describes the latest request in this app boot;
the host must retain that result before replacing its request.
"""

import asyncio
import json
import logging
import os
import re
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from threading import Lock
from uuid import UUID

from book_builder.pilot.enrollment_files import ordinary, read_bytes, unique_object, write_new
from pcmrp.source_generation import PreparedSourceGeneration

_LIMIT = 8192
_DIGEST = re.compile(r"[a-f0-9]{64}\Z")
_REQUEST_KEYS = {
    "schema",
    "instance_id",
    "source_instance_id",
    "boot_id",
    "request_id",
    "expected_generation",
    "generation",
}
_GENERATION_KEYS = {"storage_key", "generation_id", "snapshot_sha256", "receipt_sha256", "captured_at"}
_RESULT_KEYS = {
    "schema",
    "instance_id",
    "source_instance_id",
    "boot_id",
    "request_sha256",
    "request_id",
    "generation_id",
    "cursor",
    "outcome",
    "observed_at_utc",
}


def _uuid(value):
    if not isinstance(value, str):
        raise ValueError("Expected a canonical host request identity")
    parsed = UUID(value)
    if not parsed.int or str(parsed) != value:
        raise ValueError("Expected a canonical host request identity")
    return parsed


def _digest(value):
    if not isinstance(value, str) or _DIGEST.fullmatch(value) is None:
        raise ValueError("Expected a complete host request digest")
    return value


def _timestamp(value):
    if not isinstance(value, str) or len(value) > 64 or datetime.fromisoformat(value).utcoffset() is None:
        raise ValueError("Host refresh time requires an explicit offset")
    return value


class HostRefresh:
    def __init__(
        self,
        inventory,
        *,
        enrollment: Path,
        runtime: Path,
        generations: Path,
        instance_id: UUID,
        source_instance_id: UUID,
        boot_id: UUID,
    ):
        for path in (enrollment, runtime, generations):
            ordinary(path)
            if not path.is_dir():
                raise ValueError("Missing protected refresh directory")
        self._identity = {
            "instance_id": str(_uuid(str(instance_id))),
            "source_instance_id": str(_uuid(str(source_instance_id))),
            "boot_id": str(_uuid(str(boot_id))),
        }
        self._request = enrollment / "source-refresh.json"
        self._result = runtime / "source-refresh.json"
        self._generations = generations
        self._inventory = inventory
        self._lock = Lock()

    def _decode(self, encoded):
        value = json.loads(encoded, object_pairs_hook=unique_object)
        if (
            not isinstance(value, dict)
            or set(value) != _REQUEST_KEYS
            or value["schema"] != "companion-source-refresh-1"
            or any(value[key] != identity for key, identity in self._identity.items())
        ):
            raise ValueError("Host refresh identity or schema differs")
        _uuid(value["request_id"])
        _digest(value["expected_generation"])
        descriptor = value["generation"]
        if not isinstance(descriptor, dict) or set(descriptor) != _GENERATION_KEYS:
            raise ValueError("Invalid prepared source descriptor")
        storage = descriptor["storage_key"]
        if not isinstance(storage, str) or re.fullmatch(r"[a-f0-9]{32}", storage) is None or not UUID(hex=storage).int:
            raise ValueError("Invalid prepared source storage identity")
        for key in ("generation_id", "snapshot_sha256", "receipt_sha256"):
            _digest(descriptor[key])
        captured_at = _timestamp(descriptor["captured_at"])
        directory = self._generations / storage
        ordinary(directory)
        return value, PreparedSourceGeneration(
            directory,
            descriptor["generation_id"],
            descriptor["snapshot_sha256"],
            descriptor["receipt_sha256"],
            captured_at,
        )

    def _retained(self):
        if not os.path.lexists(self._result):
            return None
        value = json.loads(read_bytes(self._result, _LIMIT), object_pairs_hook=unique_object)
        if (
            not isinstance(value, dict)
            or set(value) != _RESULT_KEYS
            or value["schema"] != "companion-source-refresh-result-1"
            or any(value[key] != identity for key, identity in self._identity.items())
            or value["outcome"] not in ("published", "rejected", "not_confirmed")
        ):
            raise ValueError("Retained refresh result differs; inspection required")
        _digest(value["request_sha256"])
        _timestamp(value["observed_at_utc"])
        if value["request_id"] is not None:
            _uuid(value["request_id"])
        if value["generation_id"] is not None:
            _digest(value["generation_id"])
        if value["outcome"] == "published" and (
            value["request_id"] is None
            or value["generation_id"] is None
            or not isinstance(value["cursor"], str)
            or re.fullmatch(r"[1-9][0-9]{0,18}", value["cursor"]) is None
        ):
            raise ValueError("Retained publication result is incomplete")
        if value["outcome"] != "published" and value["cursor"] is not None:
            raise ValueError("Unconfirmed publication cannot have a confirmed cursor")
        if value["outcome"] == "not_confirmed" and (value["request_id"] is None or value["generation_id"] is None):
            raise ValueError("Retained unconfirmed publication is incomplete")
        if value["outcome"] == "rejected" and (value["request_id"] is not None or value["generation_id"] is not None):
            raise ValueError("Rejected request cannot have an admitted identity")
        return value

    def poll(self):
        """Process at most one exact request; repeat bytes only read its result.

        Missing input is idle. Unreadable input or result persistence raises to
        the host loop, which must keep last-good reads and stop refresh attempts
        for that boot. Publication exceptions mean not confirmed: a commit can
        have happened before acknowledgement failed. Only an explicit new host
        request may reconcile that case through the publisher's exact replay.
        """
        if not self._lock.acquire(blocking=False):
            return None
        try:
            if not os.path.lexists(self._request):
                return None
            pending = self._result.with_name(self._result.name + ".next")
            if os.path.lexists(pending):
                raise ValueError("Retained incomplete refresh result requires inspection")
            encoded = read_bytes(self._request, _LIMIT)
            digest = sha256(encoded).hexdigest()
            retained = self._retained()
            if retained and retained["request_sha256"] == digest:
                return retained
            result = {
                "schema": "companion-source-refresh-result-1",
                **self._identity,
                "request_sha256": digest,
                "request_id": None,
                "generation_id": None,
                "cursor": None,
                "outcome": "rejected",
                "observed_at_utc": datetime.now(UTC).isoformat(),
            }
            try:
                request, generation = self._decode(encoded)
            except (ValueError, TypeError, KeyError, OSError):
                pass
            else:
                result.update(request_id=request["request_id"], generation_id=generation.generation_id)
                try:
                    publication = self._inventory.publish_refresh(
                        generation,
                        expected_generation=request["expected_generation"],
                    )
                except Exception:
                    # No raw paths, business content, credentials or exception
                    # messages enter this host-visible operational receipt.
                    result["outcome"] = "not_confirmed"
                else:
                    result.update(outcome="published", cursor=str(publication.cursor))
            write_new(pending, json.dumps(result, separators=(",", ":"), allow_nan=False).encode())
            os.replace(pending, self._result)
            return result
        finally:
            self._lock.release()

    async def run(self, stop: asyncio.Event):
        """Keep refresh off the request loop; the runtime owns final draining."""
        try:
            while not stop.is_set():
                await asyncio.to_thread(self.poll)
                try:
                    await asyncio.wait_for(stop.wait(), 1)
                except TimeoutError:
                    pass
        except Exception:
            # Preserve incomplete/unknown evidence and last-good read service.
            # Do not continuously retry an unrecorded operation or expose raw
            # exception text. The host sees the pending request and this marker.
            logging.getLogger("sidecar").error("Host source refresh halted; retained evidence requires inspection")
            marker = {
                "schema": "companion-source-refresh-halted-1",
                **self._identity,
                "observed_at_utc": datetime.now(UTC).isoformat(),
            }
            try:
                write_new(
                    self._result.with_name("source-refresh-halted.json"),
                    json.dumps(marker, separators=(",", ":")).encode(),
                )
            except (OSError, ValueError):
                logging.getLogger("sidecar").error("Host source refresh halt marker could not be saved")
