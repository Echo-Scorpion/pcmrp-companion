"""One reviewed, read-only evidence slot in the separately supervised practice preview."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from pathlib import Path
from uuid import UUID

from book_builder.bridge_assertions import valid_sid
from book_builder.contract_json import read_object
from book_builder.pilot.enrollment_files import read_bytes, read_text

from .bom_direct_transport import local_path
from .lot_trace import MAX_EXPORT_BYTES, parse_lot_export, review_lot_export
from .source_check import CHECK_OVERDUE, SourceObservation

PREVIEW_HOME = Path("PCMRPCompanion/Rehearsals/Companion-Preview/Home")
BACKEND = Path("PCMRPCompanion/Rehearsals/engineering-bom-970p/walkthrough/backend")
LIFETIME = timedelta(hours=24)


def now():
    return datetime.now(UTC)


def read_local(path, limit):
    return read_bytes(local_path(path, file=True), limit)


@dataclass(frozen=True)
class PracticeLotReader:
    home: Path
    instance_id: UUID
    source_instance: UUID
    operator: str

    def __post_init__(self):
        if (
            self.home.parts[-4:] != PREVIEW_HOME.parts
            or not self.instance_id.int
            or not self.source_instance.int
            or not valid_sid(self.operator)
        ):
            raise ValueError("Expected the detached preview enrollment")

    @property
    def backend(self):
        return self.home / BACKEND

    @property
    def source_check(self):
        return self.backend / "last-source-check.json"

    @property
    def slot(self):
        return self.home / "LotReview.approved"

    def verify_operator(self):
        if (
            read_text(local_path(self.backend / "operator.sid", file=True), 200) != self.operator
            or read_text(local_path(self.backend / "instance.id", file=True), 36) != str(self.instance_id)
        ):
            raise ValueError("Detached operator or instance differs")

    def _generation(self):
        self.verify_operator()
        raw = read_local(self.source_check, 4096)
        read_object(raw)
        observation = SourceObservation.model_validate_json(raw)
        success = observation.lastSuccess
        if (
            observation.instanceId != self.instance_id
            or observation.sourceInstanceId != self.source_instance
            or observation.failedAtUtc is not None
            or success is None
            or not timedelta(0) <= now() - datetime.fromisoformat(success.checkedAtUtc) <= CHECK_OVERDUE
        ):
            raise ValueError("No current practice capture")
        return success.generationId

    def current_generation(self):
        try:
            return self._generation()
        except (OSError, ValueError, RecursionError):
            return None

    def review_id(self, payload):
        scope = f"lot-review-1:{self.instance_id}:{self.source_instance}:{self.operator}:"
        return sha256(scope.encode("ascii") + payload).hexdigest()

    def package(self, payload, approved):
        # Keep the exact input bytes. The checksum covers the timestamp and the
        # scoped review, detecting corruption without claiming source authenticity.
        stamp = approved.isoformat()
        digest = sha256(f"{stamp}:{self.review_id(payload)}".encode("ascii")).hexdigest()
        return f"{stamp}\n{digest}\n".encode("ascii") + payload

    def retained(self):
        try:
            return read_local(self.slot, MAX_EXPORT_BYTES + 128)
        except FileNotFoundError:
            return None

    def unpack(self, raw):
        stamp, _, payload = raw.split(b"\n", 2)
        approved = datetime.fromisoformat(stamp.decode("ascii"))
        if approved.tzinfo != UTC or self.package(payload, approved) != raw:
            raise ValueError("The retained review differs from this preview")
        evidence = parse_lot_export(payload)
        if review_lot_export(evidence)["blockers"]:
            raise ValueError("The retained evidence contains conflicting records")
        return evidence, payload, approved

    @staticmethod
    def review_state(evidence, approved, generation):
        current = now()
        if approved > current:
            return "invalid"
        if current - approved >= LIFETIME:
            return "expired"
        if generation is None:
            return "unverified_capture"
        return "available" if generation == evidence.generation_id else "different_capture"

    def lookup(self, query):
        try:
            raw = self.retained()
            if raw is None or query.expected_context.instance_id != str(self.instance_id):
                return None
            evidence, _, approved = self.unpack(raw)
            if (
                query.part_number == evidence.part_number
                and query.generation_id == evidence.generation_id
                and self.review_state(evidence, approved, self.current_generation()) == "available"
            ):
                return evidence
        except (OSError, ValueError, RecursionError):
            # Missing, expired and damaged evidence all leave actual use unknown.
            return None
        return None
