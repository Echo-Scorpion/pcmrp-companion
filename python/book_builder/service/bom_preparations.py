"""Read bounded, actor-owned captures using the same integrity checks as Document Preparation."""

import base64
from uuid import UUID

from book_builder.contract_json import read_object

from .report_jobs import ReportJobs
from .report_results import confirmed_book_preparation, validate_result
from .report_work import GenerateBook, GenerateIndividual, PrepareBook, PrepareIndividual
from .store import StoreConflict

PAGE_SIZE = 8
BAD_CAPTURE = (ValueError, KeyError, IndexError, TypeError, StoreConflict, RecursionError, OverflowError)
_COLUMNS = (
    "job_id,actor_sid,operation,command_id,generation_id,policy_revision,business_date,related_preparation_id,"
    "request,request_sha256,result_sha256,created_at"
)


def preparation_page(db, actor, query):
    params = [actor.sid]
    where = "actor_sid=%s AND operation='prepare' AND state='completed'"
    if query.preparation_id:
        where += " AND job_id=%s"
        params.append(UUID(hex=query.preparation_id))
    # Never fetch a page of unbounded retained PDFs or 16 MiB result envelopes.
    records = db.execute(
        f"SELECT {_COLUMNS} FROM companion_service.report_jobs WHERE {where} "
        "ORDER BY created_at DESC,job_id DESC LIMIT %s OFFSET %s",
        (*params, PAGE_SIZE + 1, query.offset),
    ).fetchall()
    more = query.offset + PAGE_SIZE if len(records) > PAGE_SIZE else None
    return records[:PAGE_SIZE], more


def _result(db, actor, entry):
    if entry["actor_sid"] != actor.sid:
        raise StoreConflict("Document owner changed")
    row = db.execute(
        "SELECT result FROM companion_service.report_jobs WHERE actor_sid=%s AND job_id=%s "
        "AND state='completed' AND result_sha256=%s",
        (actor.sid, entry["job_id"], entry["result_sha256"]),
    ).fetchone()
    if row is None:
        raise StoreConflict("Retained packet unavailable")
    payload = bytes(row["result"])
    return ReportJobs._result_command(entry, payload), payload


def preparation_capture(db, actor, entry):
    command, payload = _result(db, actor, entry)
    if isinstance(command, PrepareBook):
        _, _, captured = confirmed_book_preparation(payload, entry["job_id"], command)
    elif isinstance(command, PrepareIndividual):
        result = validate_result(payload, entry["job_id"], command)
        captured = read_object(base64.b64decode(result["resource"]["data_base64"], validate=True))
    else:
        # A Production Orders Report is planning output, not a Work Order.
        return None, None
    return captured, payload


def matched_generations(db, actor, entry, payload, kind):
    """A completed generation can be reported only when its exact preparation is still valid."""
    records = db.execute(
        f"SELECT {_COLUMNS} FROM companion_service.report_jobs "
        "WHERE actor_sid=%s AND operation='generate' AND state='completed' AND related_preparation_id=%s "
        "ORDER BY created_at DESC,job_id DESC LIMIT 11",
        (actor.sid, entry["job_id"]),
    ).fetchall()
    identities = []
    uncertain = len(records) > 10
    for generated in records[:10]:
        try:
            command, result = _result(db, actor, generated)
            if (
                not isinstance(command, GenerateBook if kind == "book" else GenerateIndividual)
                or command.preparation_id != entry["job_id"]
                or command.preparation_result_sha256 != bytes(entry["result_sha256"]).hex()
                or command.generation_id != entry["generation_id"]
                or command.policy_revision != entry["policy_revision"]
                or command.business_date != entry["business_date"]
            ):
                raise ValueError("Generation refers to a different preparation")
            validate_result(result, generated["job_id"], command, retained_preparation=payload)
            identities.append(generated["job_id"].hex)
        except BAD_CAPTURE:
            uncertain = True
    return identities, uncertain
