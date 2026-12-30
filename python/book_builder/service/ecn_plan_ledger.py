"""Record one host observation per verified ECN, after the planning basis is admitted.

This is a receipt for a calculation, never a request to run a native writer.
"""

import logging
import sqlite3
from datetime import UTC, datetime
from uuid import uuid5

import psycopg
from psycopg.types.json import Jsonb

from pcmrp.production_planning import planning_as_of_date

from .bom_source import EngineeringSource
from .bom_workspace import BomProblem
from .ecn_capture import eligible, matches_bom, matches_copy, matches_part

LOG = logging.getLogger(__name__)

# A later release of the same object cannot be used as proof of a missed earlier one.
_PENDING = """
WITH verified AS (
 SELECT DISTINCT ON(parent_part_number,kind) * FROM (
   SELECT event_id,parent_part_number,source_revision,revision,action,saved_at,details,
          CASE action WHEN 'verify' THEN 'bom' WHEN 'part_ecn_verify' THEN 'part' ELSE 'copy' END AS kind
     FROM companion_service.bom_workspace_events
    WHERE (action IN ('verify','part_ecn_verify') AND status='verified')
       OR (action IN ('copy_release','copy_verify') AND details->'summary'->'delivery'->>'status'='verified')
 ) events ORDER BY parent_part_number,kind,saved_at DESC,event_id DESC
)
SELECT v.*,
       CASE v.kind
         WHEN 'part' THEN v.details->'ecn'->>'proposal_id'
         WHEN 'copy' THEN v.details->'summary'->>'proposal_id'
         ELSE (SELECT s.event_id::text FROM companion_service.bom_workspace_events s
                WHERE (s.parent_part_number,s.source_revision,s.revision)=(v.parent_part_number,v.source_revision,v.revision)
                  AND s.action='submit' AND s.saved_at<=v.saved_at ORDER BY s.saved_at DESC,s.event_id DESC LIMIT 1)
       END AS proposal_id,
       (SELECT CASE v.kind
           WHEN 'bom' THEN q.details->'payload'
           WHEN 'part' THEN q.details->'native_intent'->'desired'
           ELSE q.details->'native_payload' END
          FROM companion_service.bom_workspace_events q
         WHERE q.parent_part_number=v.parent_part_number AND q.revision=v.revision AND q.saved_at<=v.saved_at
           AND ((v.kind='bom' AND q.action='release_queued' AND q.source_revision=v.source_revision
                 AND q.details->>'operation_id'=v.details->>'operation_id')
             OR (v.kind='part' AND q.action='part_ecn_queue'
                 AND q.details->'ecn'->>'operation_id'=v.details->'ecn'->>'operation_id'
                 AND q.details->'ecn'->>'proposal_id'=v.details->'ecn'->>'proposal_id')
             OR (v.kind='copy' AND q.action='copy_release' AND q.details ? 'native_payload'
                 AND q.details->'summary'->'delivery'->>'operation_id'=v.details->'summary'->'delivery'->>'operation_id'))
         ORDER BY q.saved_at LIMIT 1) AS intent
  FROM verified v
 WHERE NOT EXISTS (
   SELECT 1 FROM companion_service.bom_workspace_events c
    WHERE c.parent_part_number=v.parent_part_number AND c.action='ecn_capture'
      AND c.details->>'verification_event'=v.event_id::text
 )
"""


def _matches(reader, row, records, generation):
    number, details, intent = row["parent_part_number"], row["details"], row["intent"]
    if row["kind"] == "part":
        ecn = details["ecn"]
        return ecn["part_number"] == number and ecn["revision"] == row["revision"] and matches_part(reader, ecn, intent)
    if row["kind"] == "copy":
        summary = details["summary"]
        return bool(
            intent
            and intent.get("proposal_id") == row["proposal_id"]
            and intent.get("submission_id") == summary["submission_id"]
            and intent.get("content_hash") == summary["content_hash"]
            and matches_copy(reader, intent, records)
        )
    if details.get("operation_id") and not intent:
        return False
    return matches_bom(reader, number, row["source_revision"], details, generation, records, intent)


def _confirmed(generation, values, pending):
    numbers = {
        r["parent_part_number"] for r in pending if r["kind"] == "bom" and r["details"].get("native_readback_sha256")
    }
    for row in pending:
        if row["kind"] == "copy" and row["intent"]:
            try:
                numbers.update(b["parent"] for b in row["intent"]["branches"])
            except (KeyError, TypeError):
                # Older copies without an exact branch list cannot prove a match.
                continue
    results = []
    with generation.open_reader() as (source, _):
        reader = EngineeringSource(source, generation.directory / "source" / "BOM.DBF")
        reader.select_policy(values)
        records = None
        if numbers:
            try:
                records = reader.copy_records(numbers)
            except (ValueError, OSError, KeyError, TypeError, ArithmeticError, BomProblem):
                LOG.warning("Native occurrence evidence unavailable. Checking independent releases.")
        for row in pending:
            if records is None and (
                row["kind"] == "copy" or (row["kind"] == "bom" and row["details"].get("native_readback_sha256"))
            ):
                continue
            try:
                if _matches(reader, row, records, generation.generation_id):
                    results.append(row)
            except (ValueError, OSError, KeyError, TypeError, ArithmeticError, BomProblem):
                # Missing or incompatible retained evidence is never a positive match.
                LOG.warning("An Engineering release could not be matched to the planning capture.")
    return results


def _active(state, selected):
    return state["active_generation"] == selected.generation_id and state["policy_revision"] == selected.revision


class EcnPlanLedger:
    def __init__(self, store, sources):
        self.store = store
        self.sources = sources

    def __call__(self, selected, day):
        try:
            self._record(selected, day)
        except (psycopg.Error, sqlite3.Error, OSError, ValueError, KeyError, TypeError, RuntimeError):
            # The host has already committed the publication. Never ask it to replay a
            # refresh as a result of an unavailable Engineering observation.
            LOG.warning("Engineering planning evidence unavailable. Release status remains unchanged.")

    def _record(self, selected, day):
        now = datetime.now(UTC)
        with self.store.transaction() as db:
            if not _active(self.store.state(db), selected):
                return
            rows = db.execute(_PENDING).fetchall()
        if not rows:
            return
        retained = self.sources.retained(selected.generation_id)
        if retained is None:
            return
        generation = retained.generation
        captured = datetime.fromisoformat(generation.captured_at)
        pending = [row for row in rows if row["proposal_id"] and eligible(row, generation.generation_id, captured, now)]
        if not pending:
            return
        confirmed = _confirmed(generation, selected.values, pending)
        if not confirmed:
            return
        capture = dict(
            generation_id=generation.generation_id,
            capture_id=generation.metadata()["receipt"]["captureId"],
            captured_at=generation.captured_at,
            observed_at=now.isoformat(),
            planning_as_of=day.isoformat(),
            policy_revision=str(selected.revision),
            cursor=str(selected.cursor),
        )
        with self.store.transaction(write=True) as db:
            if not _active(self.store.state(db, lock=True), selected):
                return
            for row in confirmed:
                event = row["event_id"]
                detail = dict(
                    verification_event=str(event), kind=row["kind"], proposal_id=row["proposal_id"], capture=capture
                )
                # Keep the verifier's foreign key as provenance only. The host observation
                # is hidden from human action history and has no command or release authority.
                db.execute(
                    """INSERT INTO companion_service.bom_workspace_events
                         (event_id,parent_part_number,source_revision,revision,actor_sid,action,status,details)
                       SELECT %s,parent_part_number,source_revision,revision,actor_sid,'ecn_capture','verified',%s
                         FROM companion_service.bom_workspace_events WHERE event_id=%s
                       ON CONFLICT (event_id) DO NOTHING""",
                    (uuid5(event, "first-planning-capture"), Jsonb(detail), event),
                )


def attach_captures(db, rows):
    """Also used by the per-parent bulk timeline. Match the original submission, never the newest draft."""
    targets = {
        key: row
        for row in rows
        if (row["status"] == "verified" or row.get("verified_at"))
        and (key := row.get("proposal_id") or row.get("submission_id"))
    }
    if not targets:
        return
    for receipt in db.execute(
        """SELECT e.parent_part_number,e.revision,e.details,st.active_generation,st.policy_revision
             FROM companion_service.bom_workspace_events e CROSS JOIN companion_service.state st
            WHERE st.singleton AND e.action='ecn_capture' AND e.details->>'proposal_id'=ANY(%s)""",
        (list(targets),),
    ):
        data = receipt["details"]
        row = targets[data["proposal_id"]]
        if (
            data["kind"] != row.get("kind", "bom")
            or receipt["parent_part_number"] != (row.get("part_number") or row.get("parent_part_number"))
            or receipt["revision"] != (row.get("revision") or row.get("applied_revision"))
        ):
            continue
        capture = data["capture"]
        row["planning_capture"] = capture | dict(
            current_selection=(
                capture["generation_id"] == receipt["active_generation"]
                and capture["policy_revision"] == str(receipt["policy_revision"])
                and capture["planning_as_of"] == planning_as_of_date()
            )
        )
