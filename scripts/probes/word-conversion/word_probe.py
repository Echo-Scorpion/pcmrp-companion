"""Standalone, inert-input Word experiment. Never imported by the application."""

from __future__ import annotations

import argparse
import ctypes as c
import faulthandler
import gc
import hashlib
import json
import os
import sys
import time
import winreg
from pathlib import Path

from inert_document import BOOTSTRAP_TEXT, bootstrap_bytes
from owned_process import CreationCleanupUnverified, Job, Process, checked, create_suspended, desktop_state, kernel
from read_isolation import read_record, verify_ready

EXPERIMENT = "safe-bootstrap-v2"


def require_safe_mode_experiment(experiment):
    # Both same-profile Safe Mode variants failed to expose the native document
    # window. Keep their evidence and mockable scaffold, but admit no more live
    # runs until a separate-profile experiment is designed and reviewed.
    raise RuntimeError("Live Word proof suspended after the Safe Mode startup experiments failed")


def publish(path, value):
    if path.exists():
        raise FileExistsError("Proof events and receipts are immutable")
    stage = path.with_suffix(".writing")
    stage.write_text(json.dumps(value), encoding="utf-8")
    stage.replace(path)


class CleanupUnverified(RuntimeError):
    """Retain ownership for observation; this supervisor admits no further work."""

    def __init__(self, job, processes, result):
        super().__init__("Owned process cleanup remains unverified")
        self.job = job
        self.processes = processes
        self.result = result


def cleanup_owned(job, processes):
    try:
        return bool(job.terminate(processes, timeout=10)), None
    except BaseException as error:
        return False, {"errorType": type(error).__name__, "winerror": getattr(error, "winerror", None)}


def retain_for_inspection(folder, job, processes, reason):
    result = {
        "outcome": "preservation-required",
        "reason": reason,
        "cleanupVerified": False,
        "terminationRequested": False,
        "preservationRequiresLiveSupervisor": True,
        "published": False,
    }
    # Enter the nonterminating path even when receipt I/O or interruption fails.
    try:
        publish(folder / "result.json", result)
    except BaseException as error:
        result["receiptError"] = type(error).__name__
    finally:
        raise CleanupUnverified(job, processes, result)


def worker(folder, experiment=None):
    require_safe_mode_experiment(experiment)
    import pythoncom
    from word_attachment import attach_owned_window, find_document_window

    request = read_record(folder / "request.json")
    if request.get("experiment") != experiment:
        raise RuntimeError("Worker request does not match the Safe Mode experiment")
    bootstrap_path = folder / "bootstrap.docx"
    expected_bootstrap = bootstrap_bytes()
    with bootstrap_path.open("rb") as stream:
        if stream.read(len(expected_bootstrap) + 1) != expected_bootstrap:
            raise RuntimeError("Startup document is not the fixed inert bootstrap")
    fault_log = (folder / "native-fault.log").open("w", encoding="utf-8")
    faulthandler.enable(file=fault_log)
    started = time.monotonic()
    event_number = 0

    def report(stage, **details):
        nonlocal event_number
        if event_number >= 32:
            raise RuntimeError("Worker exceeded its event budget")
        value = {"stage": stage, "elapsed": round(time.monotonic() - started, 4), **details}
        # Immutable events avoid Windows read/replace sharing violations.
        publish(folder / f"event-{event_number:03}.json", value)
        event_number += 1
        with (folder / "events.jsonl").open("a", encoding="utf-8") as stream:
            stream.write(json.dumps(value) + "\n")

    def pause_for_fault(stage):
        if request["fault"] == stage:
            kernel.SuspendThread.argtypes = [c.c_void_p]
            kernel.SuspendThread.restype = c.c_ulong
            if kernel.SuspendThread(word.thread) == 0xFFFFFFFF:
                raise c.WinError(c.get_last_error())

    def preserve_bootstrap():
        report("preservation-required")
        while True:
            time.sleep(0.1)

    word = None
    initialized = False
    try:
        state = desktop_state()
        if state["station"] + "\\" + state["desktop"] != request["desktop"] or state["receivingInput"]:
            raise RuntimeError("Worker is outside the requested noninput desktop")
        report("worker-ready", workerPid=os.getpid(), desktopVerified=True)
        # A frozen worker must not pass its bundled DLL search path to Office.
        if getattr(sys, "frozen", False):
            from ctypes import wintypes

            from owned_process import checked

            kernel.SetDllDirectoryW.argtypes = [wintypes.LPCWSTR]
            kernel.SetDllDirectoryW.restype = wintypes.BOOL
            checked(kernel.SetDllDirectoryW(None))
            bundle = Path(sys._MEIPASS).resolve()
            os.environ["PATH"] = os.pathsep.join(
                item
                for item in os.environ.get("PATH", "").split(os.pathsep)
                if not item or not Path(item).resolve().is_relative_to(bundle)
            )
        word = create_suspended([request["wordExe"], "/safe", str(bootstrap_path)])
        report(
            "word-suspended",
            pid=word.pid,
            creation=word.creation,
            launchSwitch="/safe",
            bootstrapSha256=hashlib.sha256(expected_bootstrap).hexdigest(),
        )
        ack = folder / "ack.json"
        while not ack.exists():
            time.sleep(0.02)  # The supervisor's absolute deadline owns this wait.
        observed = read_record(ack)
        if observed != {"pid": word.pid, "creation": word.creation}:
            raise RuntimeError("Word ownership acknowledgement mismatch")
        if request["fault"] == "suspended":
            while True:
                time.sleep(0.1)
        word.resume()
        report("waiting-window")
        hwnd = find_document_window(
            word,
            time.monotonic() + 120,
            lambda classes: report("waiting-window", ownedTopWindowClasses=classes),
        )
        pythoncom.CoInitializeEx(pythoncom.COINIT_APARTMENTTHREADED)
        initialized = True
        report("attaching")
        pause_for_fault("attaching")
        window, application = attach_owned_window(hwnd, word)
        if application.Documents.Count != 1:
            preserve_bootstrap()
        bootstrap = application.Documents.Item(1)
        if (
            not bootstrap.Path
            or Path(bootstrap.FullName).resolve() != bootstrap_path
            or bootstrap.Content.Text.rstrip("\r") != BOOTSTRAP_TEXT
        ):
            preserve_bootstrap()
        report("bootstrap-verified")
        previous_security = application.AutomationSecurity
        application.AutomationSecurity = 3
        application.DisplayAlerts = 0
        report("opening")
        pause_for_fault("opening")
        document = application.Documents.Open(
            str(folder / "input.docx"),
            ConfirmConversions=False,
            ReadOnly=True,
            AddToRecentFiles=False,
            Visible=False,
            OpenAndRepair=False,
            NoEncodingDialog=True,
        )
        report("saving")
        pause_for_fault("saving")
        document.SaveAs(str(folder / "output.pdf"), FileFormat=17)
        # This directly launched instance exits when its last document closes.
        # Quit closes the known input without saving and avoids subsequent calls
        # through an already disconnected Application/Document proxy.
        application.AutomationSecurity = previous_security
        report("quitting")
        pause_for_fault("quitting")
        application.Quit(SaveChanges=0, RouteDocument=False)
        application = document = bootstrap = None
        del window
        gc.collect()
        report("finished")
    except BaseException as error:
        trace = error.__traceback__
        while trace is not None and trace.tb_next is not None:
            trace = trace.tb_next
        report(
            "failed",
            errorType=type(error).__name__,
            hresult=getattr(error, "hresult", None),
            winerror=getattr(error, "winerror", None),
            operation=getattr(error, "funcname", None),
            failureLine=trace.tb_lineno if trace else None,
        )
        raise
    finally:
        # Do not make possibly blocking COM cleanup calls after failure. The
        # supervisor terminates its Job and observes every retained handle.
        if word:
            word.close()
        if initialized:
            pythoncom.CoUninitialize()


def executable():
    with winreg.OpenKey(
        winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\WINWORD.EXE"
    ) as key:
        path = Path(winreg.QueryValueEx(key, "")[0])
    if not path.is_absolute() or not path.is_file():
        raise RuntimeError("Installed Word executable is unavailable")
    return path


def run(isolation, folder, fault, timeout, worker_exe=None, experiment=None):
    require_safe_mode_experiment(experiment)
    if not 0 < timeout <= 120:
        raise ValueError("Proof timeout must be positive and at most 120 seconds")
    from docx import Document
    from pypdf import PdfReader

    ready = verify_ready(isolation)
    folder.mkdir(parents=True, exist_ok=False)
    startup_bytes = bootstrap_bytes()
    (folder / "bootstrap.docx").write_bytes(startup_bytes)
    document = Document()
    document.add_heading("Synthetic conversion checklist", 0)
    document.add_paragraph("Serial: PROOF-140\nModel: INERT-FIXTURE\nNo production information.")
    document.save(folder / "input.docx")
    source_hash = hashlib.sha256((folder / "input.docx").read_bytes()).hexdigest()
    publish(
        folder / "request.json",
        {
            "wordExe": str(executable()),
            "desktop": ready["desktopPath"],
            "fault": fault,
            "experiment": experiment,
        },
    )
    original = desktop_state()
    job = Job()
    processes = []
    status = {"stage": "not-started"}
    started = time.monotonic()
    outcome = "timeout"
    cleanup = False
    cleanup_authorized = True  # Only the still-suspended helper exists so far.
    try:
        command = [str(worker_exe)] if worker_exe else [sys.executable, str(Path(__file__).resolve())]
        helper = create_suspended(command + ["--safe-worker", str(folder)], job=job, desktop=ready["desktopPath"])
        processes.append(helper)
        # Resume may run Word even if the API subsequently reports an error.
        # Shared-profile bootstrap content is unknown until explicitly checked.
        cleanup_authorized = False
        helper.resume()
        acknowledged = False
        next_event = 0
        read_retries = 0
        while time.monotonic() - started < timeout:
            event_path = folder / f"event-{next_event:03}.json"
            if event_path.exists():
                try:
                    status = read_record(event_path)
                except PermissionError:
                    # Windows can briefly deny a newly renamed file. Keep the
                    # same sequence number and the original absolute deadline.
                    read_retries += 1
                    time.sleep(0.02)
                    continue
                next_event += 1
                if status["stage"] == "preservation-required":
                    cleanup_authorized = False
                    retain_for_inspection(folder, job, processes, "unexpected-bootstrap")
                if status["stage"] == "word-suspended" and not acknowledged:
                    if status.get("launchSwitch") != "/safe":
                        raise RuntimeError("Worker did not attest the requested Safe Mode launch")
                    if status.get("bootstrapSha256") != hashlib.sha256(startup_bytes).hexdigest():
                        raise RuntimeError("Worker did not attest the fixed inert bootstrap")
                    word = Process.observe(status["pid"])
                    processes.append(word)
                    if word.creation != status["creation"] or not word.alive or not job.contains(word):
                        raise RuntimeError("Suspended Word does not match the supervisor's Job")
                    publish(folder / "ack.json", {"pid": word.pid, "creation": word.creation})
                    acknowledged = True
                if status["stage"] == "bootstrap-verified":
                    if not acknowledged:
                        raise RuntimeError("Bootstrap verification preceded process ownership")
                    cleanup_authorized = True
                if status["stage"] == "failed":
                    outcome = "worker-failed"
                    break
            if not helper.alive:
                if (folder / f"event-{next_event:03}.json").exists():
                    continue
                if status["stage"] == "finished" and job.active != 0:
                    time.sleep(0.02)
                    continue
                outcome = "worker-finished" if status["stage"] == "finished" else "worker-exited"
                break
            time.sleep(0.02)
        conversion_elapsed = time.monotonic() - started
        if not cleanup_authorized:
            retain_for_inspection(folder, job, processes, "bootstrap-unverified")
        kernel.GetExitCodeProcess.argtypes = [c.c_void_p, c.POINTER(c.c_ulong)]
        kernel.GetExitCodeProcess.restype = c.c_int
        helper_exit = c.c_ulong()
        checked(kernel.GetExitCodeProcess(helper.handle, c.byref(helper_exit)))
        if outcome == "worker-finished" and (helper_exit.value != 0 or not acknowledged):
            outcome = "invalid-worker-completion"
        natural_exit = job.active == 0 and all(not process.alive for process in processes)
        cleanup, cleanup_error = cleanup_owned(job, processes)
        result = {
            "experiment": experiment,
            "outcome": outcome,
            "lastStage": status["stage"],
            "elapsedSeconds": round(conversion_elapsed, 3),
            "totalSeconds": round(time.monotonic() - started, 3),
            "cleanupVerified": cleanup,
            "cleanupError": cleanup_error,
            "supervisorDesktopUnchanged": desktop_state() == original,
            "wordOwnershipAcknowledged": acknowledged,
            "published": False,
            "helperExitBeforeCleanup": helper_exit.value,
            "naturalProcessExitObserved": natural_exit,
            "eventReadRetries": read_retries,
            "inputBytesUnchanged": hashlib.sha256((folder / "input.docx").read_bytes()).hexdigest() == source_hash,
        }
        if cleanup and outcome == "worker-finished":
            pdf = PdfReader(folder / "output.pdf")
            text = "\n".join(page.extract_text() for page in pdf.pages)
            if "PROOF-140" not in text or "INERT-FIXTURE" not in text:
                raise RuntimeError("Synthetic PDF content mismatch")
            result["syntheticPdfVerified"] = True
            result["pages"] = len(pdf.pages)
        publish(folder / "result.json", result)
        print(json.dumps(result), flush=True)
        if not cleanup:
            raise CleanupUnverified(job, processes, result)
        return result
    except CleanupUnverified:
        raise
    except BaseException as error:
        if isinstance(error, CreationCleanupUnverified):
            processes.append(error.process)
        if not cleanup_authorized:
            retain_for_inspection(folder, job, processes, "failure-before-bootstrap-verification")
        cleanup, cleanup_error = cleanup_owned(job, processes)
        failure = {
            "errorType": type(error).__name__,
            "winerror": getattr(error, "winerror", None),
            "cleanupVerified": cleanup,
            "cleanupError": cleanup_error,
            "published": False,
        }
        try:
            publish(folder / "supervisor-failure.json", failure)
        finally:
            if not cleanup:
                raise CleanupUnverified(job, processes, failure) from error
        raise
    finally:
        if cleanup:
            job.close()
            for process in processes:
                process.close()


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--safe-worker":
        worker(Path(sys.argv[2]).resolve(), experiment=EXPERIMENT)
    else:
        parser = argparse.ArgumentParser()
        parser.add_argument("isolation", type=Path)
        parser.add_argument("output", type=Path)
        parser.add_argument(
            "--fault", choices=("none", "suspended", "attaching", "opening", "saving", "quitting"), default="none"
        )
        parser.add_argument("--timeout", type=float, default=120)
        parser.add_argument("--worker-exe", type=Path)
        parser.add_argument("--experiment", choices=(EXPERIMENT,))
        args = parser.parse_args()
        try:
            run(
                args.isolation.resolve(),
                args.output.resolve(),
                args.fault,
                args.timeout,
                args.worker_exe,
                args.experiment,
            )
        except CleanupUnverified as retained:
            print(json.dumps(retained.result), flush=True)
            # The bounded result is already available. Hold ownership and make
            # no further submissions while independently observing later exit.
            while True:
                try:
                    exited = retained.job.active == 0 and all(not item.alive for item in retained.processes)
                except Exception:
                    exited = False
                if exited:
                    publish(args.output.resolve() / "later-cleanup.json", {"cleanupVerified": True})
                    retained.job.close()
                    for item in retained.processes:
                        item.close()
                    break
                time.sleep(0.5)
