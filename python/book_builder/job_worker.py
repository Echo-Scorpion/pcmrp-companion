"""Print-job worker loop with exponential backoff retry."""

import json
import logging
import threading
import time

logger = logging.getLogger("sidecar")

RETRY_DELAYS = [30, 120, 600]  # 30s, 2min, 10min


class PrintJobWorker:
    """Background worker that processes print jobs from the database queue.

    Polls for pending ``print_document`` jobs and processes them.
    Failed jobs are retried with exponential backoff up to max_retries.
    Stale jobs (stuck in "running" from a previous crash) are recovered on init.
    """

    JOB_TYPE = "print_document"

    def __init__(self, db, handler):
        self.db = db
        self.handler = handler
        self._running = False
        self._stop_event = threading.Event()
        self._thread = None
        # Recover stale jobs stuck from previous crash
        self._recover_stale_jobs()

    def _recover_stale_jobs(self):
        """Recover stale jobs without replaying an uncertain spool submission."""
        self.db.recover_stale_print_jobs()

    def start(self):
        """Start the worker thread."""
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._running = True
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()

    def stop(self, timeout: float | None = 10) -> bool:
        """Stop new claims and wait for the active job to record its outcome."""
        self._running = False
        self._stop_event.set()
        if self._thread is not None and self._thread is not threading.current_thread():
            self._thread.join(timeout)
            return not self._thread.is_alive()
        return True

    def _loop(self):
        """Main worker loop: poll for jobs, process them."""
        while self._running:
            claimed = False
            try:
                self.db.recover_stale_print_jobs()
                job = self.db.claim_next_job(self.JOB_TYPE)
            except Exception:
                # DB closed or other error during shutdown
                if not self._running:
                    return
                self._stop_event.wait(2)
                continue
            if job:
                claimed = True
                self._process(job)
            if not claimed:
                self._stop_event.wait(2)  # interruptible poll interval

    def _process(self, job: dict):
        """Process a single print job with error handling and retry logic."""
        job_id = job["id"]
        data = {}
        handler_completed = False
        t0 = time.perf_counter()
        try:
            raw_data = job["data"]
            data = raw_data if isinstance(raw_data, dict) else json.loads(raw_data)
            if not isinstance(data, dict):
                raise TypeError("Print job data must be a JSON object")
            result = self.handler(data)
            handler_completed = True
            duration_ms = round((time.perf_counter() - t0) * 1000, 1)
            self.db.complete_job(job_id, result)
            logger.info(
                json.dumps(
                    {
                        "event": "job_complete",
                        "job_id": job_id,
                        "type": job["type"],
                        "duration_ms": duration_ms,
                    }
                )
            )
        except Exception as e:
            if handler_completed:
                # Storage acknowledgement failure cannot turn a confirmed
                # Windows submission into another invocation of the printer.
                try:
                    existing = self.db.get_job(job_id)
                    if not existing or existing["status"] != "completed":
                        self.db.complete_job(job_id, result)
                except Exception as storage_error:
                    self._stop_after_receipt_error(job_id, result, storage_error)
                return
            duration_ms = round((time.perf_counter() - t0) * 1000, 1)
            retry_count = job["retry_count"]
            failure_details = dict(getattr(e, "print_result", {}))
            failure_details.update(
                {key: getattr(e, key) for key in ("retry_safe", "submission_state", "spool_job_id") if hasattr(e, key)}
            )
            failure_details.setdefault("submission_state", "unknown")
            failure_details["retry_safe"] = (
                failure_details.get("retry_safe") is True and failure_details["submission_state"] == "not_submitted"
            )
            try:
                self.db.fail_job(job_id, str(e), details=failure_details)
            except Exception as storage_error:
                self._stop_after_receipt_error(job_id, {"error": str(e), **failure_details}, storage_error)
                return
            logger.info(
                json.dumps(
                    {
                        "event": "job_failed",
                        "job_id": job_id,
                        "type": job["type"],
                        "error": str(e),
                        "retry": retry_count + 1,
                        "max": job["max_retries"],
                        "duration_ms": duration_ms,
                    }
                )
            )
            auto_retry = data.get("auto_retry", True)
            retry_safe = failure_details["retry_safe"]
            if auto_retry and retry_safe and not failure_details.get("artifact_invalid") and retry_count < job["max_retries"]:
                delay = RETRY_DELAYS[min(retry_count, len(RETRY_DELAYS) - 1)]
                self._stop_event.wait(delay)
                self.db.requeue_job(job_id)

    def _stop_after_receipt_error(self, job_id: int, result: dict, error: Exception) -> None:
        """Retain the known printer evidence in diagnostics and stop new claims."""
        logger.error(
            json.dumps(
                {
                    "event": "print_receipt_unconfirmed",
                    "job_id": job_id,
                    "result": result,
                    "error": str(error),
                }
            )
        )
        self._running = False
        self._stop_event.set()
