"""Own durable document delivery, spool evidence, and recovery."""

from __future__ import annotations

import json
import threading
from collections.abc import Callable
from typing import Any
from uuid import UUID, uuid4

from book_builder.document_artifact import ArtifactError, describe_pdf, read_verified_pdf
from book_builder.document_preparation import book_content_request, individual_content_request, report_content_request

PacketBuilder = Callable[[dict[str, Any]], dict[str, Any]]
BookBuilder = Callable[[dict[str, Any]], dict[str, Any]]
WorkerStarter = Callable[[], None]

DELIVERY_JOB_TYPE = "production_document_delivery"
PRINT_JOB_TYPE = "print_document"
PREPARATION_JOB_TYPE = "production_document_preparation"

PREPARATION_ERRORS = {
    "changed_command": "This preparation identity was used for a different document selection.",
    "in_progress": "This document preparation is still in progress. Check its status.",
    "failed": "This document preparation failed. Start an explicit new preparation to review its inputs.",
    "unavailable": "The reviewed document preparation is unavailable. Prepare again.",
}


class PreparationConflict(ValueError):
    def __init__(self, code: str):
        if code not in PREPARATION_ERRORS:
            raise ValueError("Invalid document preparation conflict")
        self.code = code
        super().__init__(PREPARATION_ERRORS[code])


def _decode_json(value: Any) -> Any:
    if value is None or isinstance(value, (dict, list)):
        return value
    if isinstance(value, str):
        try:
            return json.loads(value)
        except json.JSONDecodeError:
            return value
    return value


def _public_job(job: dict[str, Any]) -> dict[str, Any]:
    return {
        **job,
        "data": _decode_json(job.get("data")),
        "result": _decode_json(job.get("result")),
    }


def _public_event(event: dict[str, Any]) -> dict[str, Any]:
    return {**event, "metadata": _decode_json(event.get("metadata"))}


def _children_not_submitted(children: list[dict[str, Any]]) -> bool:
    """Only definite unsubmitted outcomes permit regenerating a failed delivery."""
    return all(
        child["status"] in {"pending", "cancelled"}
        or (
            child["status"] == "failed"
            and (_decode_json(child.get("result")) or {}).get("retry_safe") is True
            and (_decode_json(child.get("result")) or {}).get("submission_state") == "not_submitted"
        )
        for child in children
    )


class ProductionOperations:
    """Deep module for durable delivery outcomes and local spool recovery."""

    def __init__(
        self,
        *,
        db: Any,
        packet_builder: PacketBuilder | None = None,
        book_builder: BookBuilder | None = None,
        start_print_worker: WorkerStarter | None = None,
        packet_preparer: Callable[[dict, str], dict] | None = None,
        prepared_packet_renderer: Callable[[dict, dict], dict] | None = None,
        book_preparer: Callable[[dict, str], dict] | None = None,
        prepared_book_renderer: Callable[[dict, dict], dict] | None = None,
        report_preparer: Callable[[dict, str], dict] | None = None,
        prepared_report_renderer: Callable[[dict, dict], dict] | None = None,
    ) -> None:
        self._db = db
        self._packet_builder = packet_builder
        self._book_builder = book_builder
        self._start_print_worker = start_print_worker
        self._packet_preparer = packet_preparer
        self._prepared_packet_renderer = prepared_packet_renderer
        self._book_preparer = book_preparer
        self._prepared_book_renderer = prepared_book_renderer
        self._report_preparer = report_preparer
        self._prepared_report_renderer = prepared_report_renderer
        self._completion_lock = threading.RLock()

    @staticmethod
    def _capability(adapter, label):
        if adapter is None:
            raise RuntimeError(f"{label} is unavailable in this document owner.")
        return adapter

    def prepare_individual_work_orders(self, params: dict, *, preparation_id: str | None = None) -> dict:
        """Publish a durable reference to the exact packet reviewed by a caller."""
        self._validate_request(params, "pdf")
        return self._prepare(
            params, individual_content_request(params), self._packet_preparer, preparation_id=preparation_id
        )

    def prepare_production_book(self, params: dict) -> dict:
        return self._prepare(params, book_content_request(params), self._book_preparer)

    def prepare_make_report(self, params: dict, *, preparation_id: str | None = None) -> dict:
        """The service adapter may supply its durable, server-controlled identity."""
        request = {**report_content_request(params), "document_type": "production_orders_report"}
        return self._prepare(params, request, self._report_preparer, preparation_id=preparation_id)

    def render_prepared_report(self, params: dict) -> dict:
        return self._render_prepared(params, self._prepared_report_renderer)

    def deliver_prepared_report(self, params: dict) -> dict:
        """Publish one request-bound original PDF from retained Report inputs.

        Replaying a running or failed request never starts another render.
        An explicit new command may retry the same retained preparation.
        Process ownership and public authorization belong to the adapter.
        """
        idempotency_key = str(params.get("idempotency_key", "")).strip()
        delivery_mode = str(params.get("delivery_mode", "pdf")).strip().lower()
        request = {
            **report_content_request(params),
            "document_type": "production_orders_report",
            "delivery_mode": delivery_mode,
            "preparation_id": params.get("preparation_id"),
            "accepted_warning_ids": list(params.get("accepted_warning_ids") or []),
        }
        delivery_id, early_result = self._begin_delivery(
            idempotency_key=idempotency_key,
            request=request,
            delivery_label="Production Orders Report",
            changed_request_label="Report",
        )
        if early_result is not None:
            return early_result
        assert delivery_id is not None
        try:
            if delivery_mode != "pdf":
                raise ValueError("Prepared Report generation requires PDF delivery.")
            if not request["preparation_id"]:
                raise ValueError("Prepare and confirm the Production Orders Report before generating.")
            rendered = self._render_prepared(params, self._prepared_report_renderer)
            artifact = describe_pdf(rendered["output_path"])
            result = {
                **rendered,
                "artifact": artifact,
                "delivery_id": delivery_id,
                "idempotency_key": idempotency_key,
                "document_type": "production_orders_report",
                "delivery_mode": "pdf",
                "status": "completed",
                "print_job_ids": [],
            }
            self._db.complete_job(delivery_id, result)
            return self._delivery_result(self._db.get_job(delivery_id), replayed=False)
        except Exception as exc:
            return self._fail_delivery_submission(
                delivery_id=delivery_id,
                requested_by=str(params.get("requested_by", "system")),
                error=exc,
            )

    @staticmethod
    def _validated_preparation(prepared, preparation_id):
        if (
            not isinstance(prepared, dict)
            or not isinstance(prepared.get("view"), dict)
            or prepared["view"].get("preparation_id") != preparation_id
            or not isinstance(prepared.get("resource"), dict)
        ):
            raise PreparationConflict("unavailable")
        return prepared["view"]

    @staticmethod
    def _preparation_outcome(job, content_request, preparation_id):
        if not job:
            raise PreparationConflict("unavailable")
        if job.get("type") != PREPARATION_JOB_TYPE or _decode_json(job.get("data")) != content_request:
            raise PreparationConflict("changed_command")
        state = job.get("status")
        if state == "completed":
            prepared = _decode_json(job.get("result"))
            return ProductionOperations._validated_preparation(prepared, preparation_id)
        if state == "pending":
            return None
        raise PreparationConflict({"running": "in_progress", "failed": "failed"}.get(state, "unavailable"))

    def _prepare(self, params: dict, content_request: dict, preparer, *, preparation_id: str | None = None) -> dict:
        if preparation_id is None:
            preparation_id = uuid4().hex
        if not isinstance(preparation_id, str):
            raise ValueError("A canonical preparation identity is required.")
        try:
            identity = UUID(hex=preparation_id)
        except ValueError as exc:
            raise ValueError("A canonical preparation identity is required.") from exc
        if not identity.int or identity.hex != preparation_id:
            raise ValueError("A canonical preparation identity is required.")
        key = f"document-preparation:{preparation_id}"
        existing = self._db.get_job_by_idempotency_key(key)
        if existing:
            outcome = self._preparation_outcome(existing, content_request, preparation_id)
            if outcome is not None:
                return outcome
        if preparer is None:
            raise RuntimeError("Document preparation is unavailable.")
        job_id = (
            existing["id"]
            if existing
            else self._db.create_job(PREPARATION_JOB_TYPE, content_request, idempotency_key=key, max_retries=0)
        )
        outcome = self._preparation_outcome(self._db.get_job(job_id), content_request, preparation_id)
        if outcome is not None:
            return outcome
        if not self._db.start_job(job_id):
            outcome = self._preparation_outcome(self._db.get_job(job_id), content_request, preparation_id)
            if outcome is not None:
                return outcome
            raise PreparationConflict("unavailable")
        try:
            prepared = preparer(params, preparation_id)
            self._validated_preparation(prepared, preparation_id)
            self._db.complete_job(job_id, prepared)
            outcome = self._preparation_outcome(self._db.get_job(job_id), content_request, preparation_id)
            if outcome is None:
                raise PreparationConflict("unavailable")
            return outcome
        except Exception as exc:
            current = self._db.get_job(job_id)
            if current and current.get("status") == "completed":
                return self._preparation_outcome(current, content_request, preparation_id)
            if current and current.get("status") == "running":
                self._db.fail_job(job_id, str(exc))
            raise

    def _render_prepared(self, params: dict, renderer) -> dict:
        preparation_id = params["preparation_id"]
        job = self._db.get_job_by_idempotency_key(f"document-preparation:{preparation_id}")
        if not job or job["type"] != PREPARATION_JOB_TYPE or job["status"] != "completed":
            raise ValueError("The reviewed document preparation is unavailable. Prepare again.")
        if renderer is None:
            raise RuntimeError("Prepared document rendering is unavailable.")
        prepared = _decode_json(job["result"])
        return renderer(prepared["resource"], params)

    def _begin_delivery(
        self,
        *,
        idempotency_key: str,
        request: dict[str, Any],
        delivery_label: str,
        changed_request_label: str,
    ) -> tuple[int | None, dict[str, Any] | None]:
        """Create and start one request-bound durable delivery, or return its outcome."""
        if not idempotency_key:
            return None, {
                "status": "failed",
                "message": (f"An idempotency_key is required for safe {delivery_label} delivery."),
                "retry_allowed": True,
            }

        existing = self._db.get_job_by_idempotency_key(idempotency_key)
        if existing:
            if existing.get("type") != DELIVERY_JOB_TYPE or _decode_json(existing.get("data")) != request:
                return None, {
                    "status": "failed",
                    "idempotency_conflict": True,
                    "retry_allowed": False,
                    "message": (
                        "This idempotency key was already used for a different request. "
                        f"Submit the changed {changed_request_label} with a new key."
                    ),
                }
            return None, self._resume_published_delivery(existing, replayed=True)

        delivery_id = self._db.create_job(
            DELIVERY_JOB_TYPE,
            request,
            idempotency_key=idempotency_key,
            max_retries=0,
        )
        delivery_job = self._db.get_job(delivery_id)
        if (
            not delivery_job
            or delivery_job.get("type") != DELIVERY_JOB_TYPE
            or _decode_json(delivery_job.get("data")) != request
        ):
            return None, {
                "status": "failed",
                "idempotency_conflict": True,
                "retry_allowed": False,
                "message": (
                    "This idempotency key was concurrently used for a different request. "
                    f"Submit the changed {changed_request_label} with a new key."
                ),
            }
        if delivery_job.get("status") != "pending":
            return None, self._resume_published_delivery(delivery_job, replayed=True)
        if not self._db.start_job(delivery_id):
            return None, self._resume_published_delivery(
                self._db.get_job(delivery_id),
                replayed=True,
            )
        return delivery_id, None

    def _resume_published_delivery(self, job: dict[str, Any] | None, *, replayed: bool) -> dict[str, Any]:
        """Resume committed pending packets without regenerating their delivery."""
        result = self._delivery_result(job, replayed=replayed)
        if (
            job
            and job.get("status") == "completed"
            and result.get("delivery_mode") == "print"
            and result.get("job_summary", {}).get("pending", 0)
        ):
            try:
                self._capability(self._start_print_worker, "Printing")()
            except Exception as exc:
                # Existing clients retain the same request key for pending results.
                # The durable parent stays published and no child is cancelled.
                return {
                    **result,
                    "status": "pending",
                    "message": (
                        "Packet files are ready and pending packets remain queued, but the print worker "
                        f"could not start: {exc}. Retry this same request to resume; check Print History "
                        "for any packets already submitted."
                    ),
                }
            result = self._delivery_result(job, replayed=replayed)
        return result

    def _fail_delivery_submission(
        self,
        *,
        delivery_id: int,
        requested_by: str,
        error: Exception,
    ) -> dict[str, Any]:
        """Reconcile publication before describing a failure as safe to repeat."""
        delivery = self._db.get_job(delivery_id)
        if delivery and delivery.get("status") == "completed":
            # A commit acknowledgement can fail after the parent released its
            # children. Its durable receipt, not the exception, controls recovery.
            return self._resume_published_delivery(delivery, replayed=False)
        for child in self._db.get_child_jobs(delivery_id):
            self._db.cancel_job(child["id"], requested_by=requested_by)
        children = self._db.get_child_jobs(delivery_id)
        retry_safe = _children_not_submitted(children)
        self._db.fail_job(
            delivery_id,
            str(error),
            details={"retry_safe": retry_safe, "submission_state": "not_submitted" if retry_safe else "unknown"},
        )
        return self._delivery_result(self._db.get_job(delivery_id), replayed=False)

    def deliver_production_book(self, params: dict[str, Any]) -> dict[str, Any]:
        """Generate a full Production Book as one durable delivery outcome."""
        idempotency_key = str(params.get("idempotency_key", "")).strip()
        delivery_mode = str(params.get("delivery_mode", "pdf")).strip().lower()
        request: dict[str, Any] = {
            "document_type": "full_production_book",
            "delivery_mode": delivery_mode,
            "aerials": list(params.get("aerials") or []),
            "sales_order": list(params.get("sales_order") or []),
            "sections": params.get("sections"),
            "work_order_types": params.get("work_order_types"),
            "shipout_types": params.get("shipout_types"),
            "forced_work_order_part_numbers": list(params.get("forced_work_order_part_numbers") or []),
            "output_path": str(params.get("output_path", "")),
            "requested_by": str(params.get("requested_by", "system")),
        }
        if delivery_mode == "print":
            request.update(
                {
                    "printer_name": str(params.get("printer_name", "")),
                    "copies": params.get("copies", 1),
                    "staple_position": str(params.get("staple_position", "StapleTopLeft")),
                    "staple": bool(params.get("staple", True)),
                }
            )

        content = book_content_request(params)
        # Historical direct receipts omitted these selectors. Their absence
        # means the default; preserve that shape while binding every override.
        defaults = book_content_request({})
        request.update({key: value for key, value in content.items() if value != defaults[key]})
        if params.get("preparation_id"):
            request.update(content)
            request["preparation_id"] = params["preparation_id"]
            request["accepted_warning_ids"] = list(params.get("accepted_warning_ids") or [])

        delivery_id, early_result = self._begin_delivery(
            idempotency_key=idempotency_key,
            request=request,
            delivery_label="Production Book",
            changed_request_label="Production Book",
        )
        if early_result is not None:
            return early_result
        assert delivery_id is not None

        try:
            if delivery_mode not in {"pdf", "print"}:
                raise ValueError("delivery_mode must be either 'pdf' or 'print'.")
            if not request["aerials"] and not request["sales_order"]:
                raise ValueError("At least one aerial or sales order is required.")
            if delivery_mode == "print" and not request["printer_name"]:
                raise ValueError("Select a printer before submitting a Production Book for printing.")
            copies = self._positive_whole_number(request["copies"], "Print copies") if delivery_mode == "print" else 1

            book_result = (
                self._render_prepared(params, self._prepared_book_renderer)
                if params.get("preparation_id")
                else self._capability(self._book_builder, "Book building")(params)
            )
            if delivery_mode == "pdf":
                if not str(book_result.get("output_path", "")).strip():
                    raise ValueError("No Production Book was generated.")
                result = {
                    **book_result,
                    "delivery_id": delivery_id,
                    "idempotency_key": idempotency_key,
                    "document_type": "full_production_book",
                    "delivery_mode": delivery_mode,
                    "status": "completed",
                    "print_job_ids": [],
                }
                self._db.complete_job(delivery_id, result)
                return self._delivery_result(self._db.get_job(delivery_id), replayed=False)

            print_groups = list(book_result.get("print_jobs") or [])
            if not print_groups:
                raise ValueError("No Production Book print groups were generated.")
            result = {
                **{key: value for key, value in book_result.items() if key != "print_jobs"},
                "delivery_id": delivery_id,
                "idempotency_key": idempotency_key,
                "document_type": "full_production_book",
                "delivery_mode": delivery_mode,
                "status": "submitted",
                "print_job_ids": [],
                "jobs_sent": len(print_groups),
                "message": (
                    f"Submitted {len(print_groups)} Production Book print job(s). "
                    "Track per-job outcomes in Print History."
                ),
            }
            for index, group in enumerate(print_groups, start=1):
                should_staple = bool(group.get("staple")) and request["staple"]
                print_data = {
                    "document_type": "full_production_book",
                    "document_name": str(group.get("document_name", f"Production Book group {index}")),
                    "pdf_path": group["output_path"],
                    "artifact": describe_pdf(group["output_path"]),
                    "printer_name": request["printer_name"],
                    "copies": copies,
                    "staple_position": request["staple_position"] if should_staple else "None",
                    "staple": should_staple,
                    "requested_by": request["requested_by"],
                    "section_names": list(group.get("section_names") or []),
                    "sequence": index,
                    "auto_retry": False,
                }
                print_job_id = self._db.create_job(
                    PRINT_JOB_TYPE,
                    print_data,
                    priority=1,
                    max_retries=3,
                    idempotency_key=f"{idempotency_key}:group:{index}",
                    parent_job_id=delivery_id,
                )
                result["print_job_ids"].append(print_job_id)

            self._db.complete_job(delivery_id, result)
            return self._resume_published_delivery(self._db.get_job(delivery_id), replayed=False)
        except Exception as exc:
            return self._fail_delivery_submission(
                delivery_id=delivery_id,
                requested_by=str(params.get("requested_by", "system")),
                error=exc,
            )

    def deliver_individual_work_orders(self, params: dict[str, Any]) -> dict[str, Any]:
        """Generate selected Work Orders and durably deliver them to PDF or print."""
        idempotency_key = str(params.get("idempotency_key", "")).strip()
        delivery_mode = str(params.get("delivery_mode", "pdf")).strip().lower()
        request: dict[str, Any] = {
            "document_type": "individual_work_order",
            "delivery_mode": delivery_mode,
            "items": list(params.get("items") or []),
            "output_path": str(params.get("output_path", "")),
            "requested_by": str(params.get("requested_by", "system")),
        }
        if params.get("preparation_id"):
            request.update(individual_content_request(params))
            request["preparation_id"] = params["preparation_id"]
            request["accepted_warning_ids"] = list(params.get("accepted_warning_ids") or [])
        if delivery_mode == "print":
            request.update(
                {
                    "printer_name": str(params.get("printer_name", "")),
                    "copies": params.get("copies", 1),
                    "staple_position": str(params.get("staple_position", "None")),
                    "staple": bool(params.get("staple", True)),
                }
            )

        delivery_id, early_result = self._begin_delivery(
            idempotency_key=idempotency_key,
            request=request,
            delivery_label="Work Order",
            changed_request_label="Work Order selection",
        )
        if early_result is not None:
            return early_result
        assert delivery_id is not None

        try:
            self._validate_request(params, delivery_mode)
            copies = self._positive_whole_number(request["copies"], "Print copies") if delivery_mode == "print" else 1
            packet_result = (
                self._render_prepared(params, self._prepared_packet_renderer)
                if params.get("preparation_id")
                else self._capability(self._packet_builder, "Packet building")(params)
            )
            packets = list(packet_result.get("packets") or [])
            if not packets:
                skipped = packet_result.get("skipped") or []
                detail = f" Skipped: {skipped}." if skipped else ""
                raise ValueError(f"No Work Order packet was generated.{detail}")

            result: dict[str, Any] = {
                "delivery_id": delivery_id,
                "idempotency_key": idempotency_key,
                "delivery_mode": delivery_mode,
                "packets": packets,
                "merged_path": packet_result.get("merged_path", ""),
                "skipped": packet_result.get("skipped", []),
                "drawing_problems": packet_result.get("drawing_problems", []),
                "drawing_resources": packet_result.get("drawing_resources"),
                "print_job_ids": [],
            }
            if packet_result.get("preparation_id"):
                result["preparation_id"] = packet_result["preparation_id"]
                result["preparation_resource"] = packet_result["preparation_resource"]
                result["accepted_warning_ids"] = packet_result["accepted_warning_ids"]
                result["source"] = packet_result["source"]
                result["planning"] = packet_result["planning"]
            if delivery_mode == "pdf":
                result["status"] = "completed"
                self._db.complete_job(delivery_id, result)
                return self._delivery_result(self._db.get_job(delivery_id), replayed=False)

            for index, packet in enumerate(packets):
                part_number = str(packet.get("part_number", "")).strip().upper()
                print_data = {
                    "document_type": "individual_work_order",
                    "document_name": f"Work Order {part_number}",
                    "part_number": part_number,
                    "pdf_path": packet["output_path"],
                    "artifact": describe_pdf(packet["output_path"]),
                    "printer_name": params["printer_name"],
                    "copies": copies,
                    "staple_position": params.get("staple_position", "None"),
                    "staple": params.get("staple", True),
                    "requested_by": params.get("requested_by", "system"),
                    "auto_retry": False,
                }
                child_key = f"{idempotency_key}:packet:{index}"
                print_job_id = self._db.create_job(
                    PRINT_JOB_TYPE,
                    print_data,
                    priority=1,
                    max_retries=3,
                    idempotency_key=child_key,
                    parent_job_id=delivery_id,
                )
                result["print_job_ids"].append(print_job_id)

            result["status"] = "submitted"
            self._db.complete_job(delivery_id, result)
            return self._resume_published_delivery(self._db.get_job(delivery_id), replayed=False)
        except Exception as exc:
            return self._fail_delivery_submission(
                delivery_id=delivery_id,
                requested_by=str(params.get("requested_by", "system")),
                error=exc,
            )

    def get_delivery(self, params: dict[str, Any]) -> dict[str, Any]:
        delivery_id = int(params.get("delivery_id", 0) or 0)
        with self._completion_lock:
            job = self._db.get_job(delivery_id)
            if not job or job.get("type") != DELIVERY_JOB_TYPE:
                return {
                    "status": "failed",
                    "message": f"Production Document delivery {delivery_id} was not found.",
                }
            return self._delivery_result(job, replayed=False, include_events=True)

    def get_job(self, params: dict[str, Any]) -> dict[str, Any]:
        job_id = int(params.get("job_id", 0) or 0)
        job = self._db.get_job(job_id)
        if not job or job.get("type") != PRINT_JOB_TYPE:
            return {"status": "failed", "message": f"Production Document job {job_id} was not found."}
        result = _public_job(job)
        result["events"] = [_public_event(event) for event in self._db.get_job_transitions(job_id)]
        return result

    def cancel_job(self, params: dict[str, Any]) -> dict[str, Any]:
        job_id = int(params.get("job_id", 0) or 0)
        requested_by = str(params.get("requested_by", "system"))
        job = self._db.get_job(job_id)
        if not job or job.get("type") != PRINT_JOB_TYPE:
            return {"status": "failed", "message": f"Production Document job {job_id} was not found."}
        cancelled = self._db.cancel_job(job_id, requested_by=requested_by)
        if cancelled:
            return _public_job(cancelled)
        current = self._db.get_job(job_id)
        return {
            **_public_job(current),
            "message": "Only a pending print job can be cancelled before spool submission.",
        }

    def cancel_book_remaining(self, params: dict[str, Any]) -> dict[str, Any]:
        """Cancel only unclaimed attempts; running submissions keep their real outcome."""
        delivery_id = int(params.get("delivery_id", 0) or 0)
        if not self._db.cancel_book_print_jobs(delivery_id, requested_by=str(params.get("requested_by", "system"))):
            return {"status": "failed", "message": "Only a published Book print delivery can cancel remaining groups."}
        return self.get_delivery({"delivery_id": delivery_id})

    def retry_job(self, params: dict[str, Any]) -> dict[str, Any]:
        job_id = int(params.get("job_id", 0) or 0)
        requested_by = str(params.get("requested_by", "system"))
        job = self._db.get_job(job_id)
        if not job or job.get("type") != PRINT_JOB_TYPE:
            return {"status": "failed", "message": f"Production Document job {job_id} was not found."}
        if job.get("status") != "failed":
            return {
                **_public_job(job),
                "retry_allowed": False,
                "message": "Only a failed print job can be retried.",
            }

        failure = _decode_json(job.get("result")) or {}
        if failure.get("retry_safe") is not True:
            spool_job_id = failure.get("spool_job_id")
            spool_detail = f" (spool job {spool_job_id})" if spool_job_id is not None else ""
            return {
                **_public_job(job),
                "retry_allowed": False,
                "message": (
                    "The printer may already have accepted this job"
                    f"{spool_detail}. Check the printer queue before choosing an explicit reprint."
                ),
            }

        data = _decode_json(job.get("data")) or {}
        try:
            read_verified_pdf(data.get("pdf_path"), data.get("artifact"))
        except ArtifactError as exc:
            return {**_public_job(job), "retry_allowed": False, "message": str(exc)}

        retried = self._db.retry_job(job_id, requested_by=requested_by)
        if not retried:
            current = self._db.get_job(job_id)
            return {
                **_public_job(current),
                "retry_allowed": False,
                "message": "The print job changed state before it could be retried.",
            }
        self._capability(self._start_print_worker, "Printing")()
        return {**_public_job(retried), "retry_allowed": True}

    def reprint_job(self, params: dict[str, Any]) -> dict[str, Any]:
        """Create an audited reprint after completion or an uncertain submission."""
        job_id = int(params.get("job_id", 0) or 0)
        idempotency_key = str(params.get("idempotency_key", "")).strip()
        if not idempotency_key:
            return {
                "status": "failed",
                "message": "An idempotency_key is required for an explicit reprint.",
            }
        existing = self._db.get_job_by_idempotency_key(idempotency_key)
        if existing:
            existing_data = _decode_json(existing.get("data")) or {}
            if existing.get("type") != PRINT_JOB_TYPE or existing_data.get("reprint_of") != job_id:
                return {
                    "status": "failed",
                    "idempotency_conflict": True,
                    "message": (
                        "This idempotency key was already used for a different reprint. "
                        "Submit this reprint with a new key."
                    ),
                }
            return {**_public_job(existing), "replayed": True}

        original = self._db.get_job(job_id)
        if not original or original.get("type") != PRINT_JOB_TYPE:
            return {"status": "failed", "message": f"Production Document job {job_id} was not found."}
        original_data = _decode_json(original.get("data")) or {}
        cancelled_book_group = (
            original.get("status") == "cancelled" and original_data.get("document_type") == "full_production_book"
        )
        if cancelled_book_group and original.get("parent_job_id"):
            for child in self._db.get_child_jobs(original["parent_job_id"]):
                if (_decode_json(child.get("data")) or {}).get("supersedes_job_id") == job_id:
                    return {**_public_job(child), "replayed": True}
        failure = _decode_json(original.get("result")) or {}
        uncertain_submission = (
            original.get("status") == "failed"
            and failure.get("submission_state") == "unknown"
            and failure.get("retry_safe") is False
        )
        if uncertain_submission and params.get("confirmed_after_queue_check") is not True:
            return {
                **_public_job(original),
                "message": (
                    "Check the printer queue, then confirm that inspection before creating an explicit reprint."
                ),
            }
        if original.get("status") != "completed" and not uncertain_submission and not cancelled_book_group:
            return {
                **_public_job(original),
                "message": "Only completed, uncertain or cancelled Book print groups can be explicitly printed again.",
            }

        data = dict(_decode_json(original.get("data")) or {})
        try:
            read_verified_pdf(data.get("pdf_path"), data.get("artifact"))
        except ArtifactError as exc:
            return {"status": "failed", "retry_allowed": False, "message": str(exc), "job_id": job_id}
        data.pop("supersedes_job_id", None)
        data.update(
            {
                "requested_by": str(params.get("requested_by", "system")),
                "reprint_of": job_id,
                "reprint_reason": (
                    "operator_confirmed_after_queue_check" if uncertain_submission else "operator_requested_copy"
                ),
                "auto_retry": False,
            }
        )
        if cancelled_book_group:
            data.update(supersedes_job_id=job_id, reprint_reason="operator_resumed_cancelled_group")
            replacement = self._db.create_cancelled_book_reprint(job_id, data, idempotency_key=idempotency_key)
            if replacement is None:
                return {"status": "failed", "message": "Only a cancelled group from a published Book can be resumed."}
            replacement_data = _decode_json(replacement.get("data")) or {}
            if replacement.get("type") != PRINT_JOB_TYPE or replacement_data.get("reprint_of") != job_id:
                return {
                    "status": "failed",
                    "idempotency_conflict": True,
                    "message": "This key belongs to another request.",
                }
            self._capability(self._start_print_worker, "Printing")()
            return _public_job(replacement)
        if uncertain_submission:
            data["supersedes_job_id"] = job_id
        reprint_id = self._db.create_job(
            PRINT_JOB_TYPE,
            data,
            priority=int(original.get("priority", 1) or 1),
            max_retries=int(original.get("max_retries", 3) or 3),
            idempotency_key=idempotency_key,
            parent_job_id=original.get("parent_job_id"),
        )
        self._capability(self._start_print_worker, "Printing")()
        return {**_public_job(self._db.get_job(reprint_id)), "replayed": False}

    @staticmethod
    def _positive_whole_number(value: Any, label: str) -> int:
        try:
            quantity = int(value)
            if not isinstance(value, bool) and quantity > 0 and float(value) == quantity:
                return quantity
        except (TypeError, ValueError, OverflowError):
            pass
        raise ValueError(f"{label} must be a positive whole number.")

    @staticmethod
    def _validate_request(params: dict[str, Any], delivery_mode: str) -> None:
        if delivery_mode not in {"pdf", "print"}:
            raise ValueError("delivery_mode must be either 'pdf' or 'print'.")
        if not params.get("items"):
            raise ValueError("At least one Work Order item is required.")
        for item in params["items"]:
            ProductionOperations._positive_whole_number(item.get("qty", 1), "Each Work Order quantity")
        if delivery_mode == "print" and not str(params.get("printer_name", "")).strip():
            raise ValueError("Select a printer before submitting Work Orders for printing.")

    def _delivery_result(
        self,
        job: dict[str, Any] | None,
        *,
        replayed: bool,
        include_events: bool = False,
    ) -> dict[str, Any]:
        if not job:
            return {"status": "failed", "message": "Production Document delivery was not found."}
        stored_result = _decode_json(job.get("result")) or {}
        if job.get("status") == "failed":
            result = {
                "delivery_id": job["id"],
                "idempotency_key": job.get("idempotency_key"),
                "delivery_mode": (_decode_json(job.get("data")) or {}).get("delivery_mode"),
                "status": "failed",
                "message": stored_result.get("error", "Production Document delivery failed."),
                "retry_allowed": bool(stored_result.get("retry_safe")),
            }
        elif stored_result:
            result = dict(stored_result)
            result.pop("completion_request", None)
            result.pop("completion_recorded", None)
        else:
            result = {
                "delivery_id": job["id"],
                "idempotency_key": job.get("idempotency_key"),
                "delivery_mode": (_decode_json(job.get("data")) or {}).get("delivery_mode"),
                "status": job.get("status"),
                "message": "This delivery is already in progress; retry with the same key.",
            }

        children = self._db.get_child_jobs(int(job["id"]))
        # Packet-level retry permission never grants permission to regenerate
        # siblings. Recheck old failed receipts against their actual children.
        result["regenerate_allowed"] = False
        if job.get("status") == "failed":
            safe = stored_result.get("retry_safe") is True and _children_not_submitted(children)
            result["retry_allowed"] = safe
            result["regenerate_allowed"] = safe
            if not safe:
                result["message"] += (
                    " Check Print History and the printer queue before explicitly reprinting affected packets."
                )
        effective_children, superseded_job_ids = self._effective_print_children(
            children,
            stored_result,
        )
        public_children = [_public_job(child) for child in children]
        public_effective_children = [_public_job(child) for child in effective_children]
        result["print_jobs"] = public_children
        if superseded_job_ids:
            result["superseded_job_ids"] = superseded_job_ids
        if public_effective_children and job.get("status") != "failed":
            statuses = ("pending", "running", "completed", "failed", "cancelled")
            summary = {
                "total": len(public_effective_children),
                **{
                    status: sum(child.get("status") == status for child in public_effective_children)
                    for status in statuses
                },
            }
            result["job_summary"] = summary
            result["completed_job_ids"] = [
                child["id"] for child in public_effective_children if child.get("status") == "completed"
            ]
            result["failed_job_ids"] = [
                child["id"] for child in public_effective_children if child.get("status") == "failed"
            ]
            result["retry_allowed"] = any(
                child.get("status") == "failed"
                and bool((child.get("result") or {}).get("retry_safe"))
                and not (child.get("result") or {}).get("artifact_invalid")
                for child in public_effective_children
            )
            if summary["completed"] == summary["total"]:
                result["status"] = "completed"
            elif summary["failed"] == summary["total"]:
                result["status"] = "failed"
            elif summary["cancelled"] == summary["total"]:
                result["status"] = "cancelled"
            elif summary["failed"] or summary["cancelled"]:
                result["status"] = "partial"
            else:
                result["status"] = "submitted"
            if summary["cancelled"]:
                result["message"] = (
                    f"{summary['completed']} groups submitted to Windows; {summary['running']} in progress; "
                    f"{summary['cancelled']} cancelled; {summary['failed']} need attention. "
                    "PDFs and history are retained. Printing a cancelled group requires an explicit new attempt."
                )
        result["replayed"] = replayed
        if include_events:
            result["events"] = [_public_event(event) for event in self._db.get_job_transitions(int(job["id"]))]
        return result

    @staticmethod
    def _effective_print_children(
        children: list[dict[str, Any]],
        parent_result: dict[str, Any],
    ) -> tuple[list[dict[str, Any]], list[int]]:
        """Return the attempts that currently represent each submitted print job."""
        submitted_ids = {int(job_id) for job_id in parent_result.get("print_job_ids", [])}
        if not submitted_ids:
            submitted_ids = {int(child["id"]) for child in children}

        superseded_ids: set[int] = set()
        replacement_ids: set[int] = set()
        for child in children:
            child_data = _decode_json(child.get("data")) or {}
            supersedes_job_id = child_data.get("supersedes_job_id")
            if supersedes_job_id is not None:
                superseded_ids.add(int(supersedes_job_id))
                replacement_ids.add(int(child["id"]))

        represented_ids = (submitted_ids | replacement_ids) - superseded_ids
        effective = [child for child in children if int(child["id"]) in represented_ids]
        effective.sort(
            key=lambda child: (
                int((_decode_json(child.get("data")) or {}).get("sequence") or 0),
                int(child["id"]),
            )
        )
        return effective, sorted(superseded_ids)
