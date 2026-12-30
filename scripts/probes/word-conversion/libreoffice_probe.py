"""Standalone conversion supervisor with explicit installed-release admission.

The application never imports this module. Synthetic processes exercise the
same owned Job/deadline/output boundary needed before admitting a renderer.
"""

from __future__ import annotations

import argparse
import ctypes
import hashlib
import json
import os
import stat
import sys
import time
import uuid
from pathlib import Path

from inert_document import BOOTSTRAP_TEXT, bootstrap_bytes
from owned_process import CreationCleanupUnverified, Job, Process, checked, create_suspended, kernel

MAX_PDF_BYTES = 2 * 1024 * 1024
CASES = (
    "success",
    "nonzero",
    "invalid-pdf",
    "wrong-text",
    "wrong-page",
    "missing-pdf",
    "hang",
    "orphan",
    "restart",
    "nested-environment",
)
PROFILE_SEED = b"""<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
  <item oor:path="/org.openoffice.Setup/Office">
    <prop oor:name="MigrationCompleted" oor:op="fuse"><value>true</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Common/Misc">
    <prop oor:name="UseOpenCL" oor:op="fuse"><value>false</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Update/Update">
    <prop oor:name="Enabled" oor:op="fuse"><value>false</value></prop>
  </item>
</oor:items>
"""


def publish(path, value):
    # Fresh run directories and create-only receipts; never replace evidence.
    with path.open("x", encoding="utf-8") as stream:
        json.dump(value, stream, indent=2)


def self_command(*args):
    prefix = [sys.executable] if getattr(sys, "frozen", False) else [sys.executable, str(Path(__file__).resolve())]
    return prefix + [str(arg) for arg in args]


def child_environment(folder, *, prepared_helper=False):
    environment = dict(os.environ)
    if prepared_helper:
        if environment.get("SAL_DISABLE_USERMIGRATION") != "1" or any(
            environment.get(name) != str(folder / "temp") for name in ("TEMP", "TMP")
        ):
            raise ValueError("Prepared helper environment changed")
        # The caller has claimed the supervisor's Job. Only its exact injected
        # guard is admitted; all other inherited bootstrap overrides still fail.
        del environment["SAL_DISABLE_USERMIGRATION"]
    overrides = [
        name
        for name in environment
        if name.upper().startswith(("SAL_", "UNO_", "URE_", "OOO_", "PYUNO_", "LIBO_UPDATER_"))
        or name.upper()
        in {"USERINSTALLATION", "BRAND_BASE_DIR", "INIFILENAME", "CONFIGURATION_LAYERS", "SC_FORCE_CALCULATION"}
    ]
    if overrides:
        raise ValueError("Inherited office bootstrap overrides are not admitted")
    environment["SAL_DISABLE_USERMIGRATION"] = "1"
    environment["TEMP"] = environment["TMP"] = str(folder / "temp")
    if getattr(sys, "frozen", False):
        bundle = Path(sys._MEIPASS).resolve()
        environment["PATH"] = os.pathsep.join(
            item
            for item in environment.get("PATH", "").split(os.pathsep)
            if item and not Path(item).resolve().is_relative_to(bundle)
        )
    return environment


def prepare(folder, case, seconds, *, content=None, profile_seed=PROFILE_SEED, inherited_guard_folder=None):
    # Reject junctions/aliases before canonicalizing. This is accidental alias
    # protection under the existing account, not a hostile-same-user sandbox.
    folder = folder.absolute()
    for ancestor in (folder, *folder.parents):
        try:
            attributes = ancestor.lstat().st_file_attributes
        except FileNotFoundError:
            continue
        if attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("Proof paths must not use reparse points")
    folder = folder.resolve()
    folder.mkdir()
    for name in ("out", "temp", "profile/user"):
        (folder / name).mkdir(parents=True)
    content = bootstrap_bytes(letter=True) if content is None else content
    (folder / "input.docx").write_bytes(content)
    (folder / "profile/user/registrymodifications.xcu").write_bytes(profile_seed)
    child_environment(inherited_guard_folder or folder, prepared_helper=inherited_guard_folder is not None)
    request = {
        "case": case,
        "inputSha256": hashlib.sha256(content).hexdigest(),
        "seconds": seconds,
        "profileUrl": (folder / "profile").as_uri(),
        "profileSeedSha256": hashlib.sha256(profile_seed).hexdigest(),
        "rendererAdmission": "requires-separate-live-admission"
        if case == "live-inert"
        else "disabled-pending-installation-review",
        "candidateVersion": "26.2.6.3",
        "candidateBuild": "8221e31b3ac356a1623c672912a3d2b492f7e3d1",
        "environmentPolicy": "child-only migration guard, owned temp, reject bootstrap overrides, remove frozen bundle PATH",
    }
    publish(folder / "request.json", request)
    return folder


def clear_frozen_dll_override():
    # This is a dedicated, single-purpose supervisor, never the live sidecar.
    if getattr(sys, "frozen", False):
        kernel.SetDllDirectoryW.argtypes = [ctypes.c_wchar_p]
        kernel.SetDllDirectoryW.restype = ctypes.c_int
        checked(kernel.SetDllDirectoryW(None))


def launch_record(process, job_name):
    return {"pid": process.pid, "creation": process.creation, "jobName": job_name}


def claim_helper(folder, stage):
    """Require the retained launch, its Job and one fresh stage before work."""
    if stage is None:
        raise RuntimeError("Internal helper requires a supervisor launch")
    context = json.loads((folder / f"{stage}-started.json").read_text(encoding="utf-8"))
    current = Process.observe(os.getpid())
    launcher = None
    try:
        launcher = Process.observe(context["pid"])
        if context["creation"] != launcher.creation or not launcher.alive:
            raise RuntimeError("Helper launch identity does not match")
        # Windows venv Python uses a redirector process. Accept its contained
        # interpreter, rather than confusing the redirector PID with Python.
        Job.verify_named_member(context["jobName"], launcher)
        Job.verify_named_member(context["jobName"], current)
        publish(folder / f"{stage}-claimed.json", {"membershipVerified": True})
    finally:
        if launcher:
            launcher.close()
        current.close()
    return context


def run_owned(command, folder, stage, deadline, *, cancel_when=None):
    """Return only after natural exit or a bounded cleanup attempt of our Job."""
    started = time.monotonic()
    result = {"outcome": "failed", "cleanupVerified": False}
    job_name = "PCMRP-Conversion-" + uuid.uuid4().hex
    job = Job(name=job_name)
    process = None
    try:
        if started >= deadline:
            raise TimeoutError("Total proof deadline expired")
        process = create_suspended(
            [*command, "--stage", stage], job=job, environment=child_environment(folder), cwd=folder
        )
        publish(folder / f"{stage}-started.json", launch_record(process, job_name))
        process.resume()
        while process.alive or job.active:
            if cancel_when is not None and cancel_when():
                raise InterruptedError("Owned proof operation cancelled")
            if time.monotonic() >= deadline:
                raise TimeoutError("Total proof deadline expired")
            time.sleep(0.02)
        result.update(exitCode=process.exit_code, activeProcesses=job.active)
        result["outcome"] = "exited" if process.exit_code == 0 else "nonzero-exit"
    except BaseException as error:
        if isinstance(error, CreationCleanupUnverified):
            process = error.process
        result.update(
            outcome="timeout"
            if isinstance(error, TimeoutError)
            else "cancelled"
            if isinstance(error, InterruptedError)
            else "failed",
            errorType=type(error).__name__,
        )
    finally:
        result.update(job.finalize([process] if process else [], timeout=10))
        result["elapsedSeconds"] = round(time.monotonic() - started, 4)
    return result


def validate_pdf(folder):
    """Runs in a separate owned process so a parser failure shares the deadline."""
    from pypdf import PdfReader

    output = folder / "out" / "input.pdf"
    if not 0 < output.stat().st_size <= MAX_PDF_BYTES:
        raise ValueError("Synthetic PDF exceeds the proof size limit")
    content = output.read_bytes()
    if not content.startswith(b"%PDF-"):
        raise ValueError("Output is not a PDF")
    reader = PdfReader(output, strict=True)
    if reader.is_encrypted or len(reader.pages) != 1:
        raise ValueError("Unexpected synthetic PDF structure")
    page = reader.pages[0]
    if tuple(page.mediabox) != (0, 0, 612, 792) or tuple(page.cropbox) != (0, 0, 612, 792) or page.rotation != 0:
        raise ValueError("Synthetic PDF must be an uncropped, unrotated Letter page")
    text = " ".join(reader.pages[0].extract_text().split())
    if text != BOOTSTRAP_TEXT:
        raise ValueError("Synthetic PDF content changed")
    publish(
        folder / "validated.json",
        {
            "pages": 1,
            "text": text,
            "sha256": hashlib.sha256(content).hexdigest(),
            "pageSizePoints": [float(reader.pages[0].mediabox.width), float(reader.pages[0].mediabox.height)],
        },
    )


def synthetic_child(folder, case, context):
    if case == "nonzero":
        raise SystemExit(23)
    if case == "hang":
        time.sleep(180)
        return
    if case in {"orphan", "restart"}:
        child_case = "hang" if case == "orphan" else "success"
        child = create_suspended(self_command("synthetic-child", folder, "--case", child_case, "--stage", "descendant"))
        try:
            publish(folder / "descendant-started.json", launch_record(child, context["jobName"]))
            publish(folder / "descendant.json", {"pid": child.pid, "creation": child.creation})
            child.resume()
            if case == "restart":
                while child.alive:
                    time.sleep(0.02)
                if child.exit_code:
                    raise SystemExit(child.exit_code)
        finally:
            child.close()
        return
    if case == "missing-pdf":
        return
    if case == "invalid-pdf":
        (folder / "out" / "input.pdf").write_bytes(b"Not a PDF")
        return
    publish(
        folder / "child-environment.json",
        {
            "migrationDisabled": os.environ.get("SAL_DISABLE_USERMIGRATION"),
            "temp": os.environ.get("TEMP"),
            "nestedGuardAccepted": (
                child_environment(folder, prepared_helper=True)["SAL_DISABLE_USERMIGRATION"] == "1"
                if case == "nested-environment"
                else False
            ),
        },
    )
    from reportlab.pdfgen.canvas import Canvas

    output = folder / "out" / "input.pdf"
    canvas = Canvas(str(output), pagesize=(300, 400) if case == "wrong-page" else (612, 792), invariant=True)
    canvas.drawString(72, 720, "Wrong document" if case == "wrong-text" else BOOTSTRAP_TEXT)
    canvas.save()


def supervise_fixture(folder, case, seconds):
    if not 0 < seconds <= 120:
        raise ValueError("Proof deadline must be positive and at most 120 seconds")
    started = time.monotonic()
    deadline = started + seconds
    folder = prepare(folder, case, seconds)
    result = {
        "scope": "synthetic-process preparation only; no LibreOffice startup",
        "outcome": "failed",
        "cleanupVerified": False,
    }
    clear_frozen_dll_override()
    result["conversion"] = run_owned(
        self_command("synthetic-child", folder, "--case", case), folder, "conversion", deadline
    )
    result["cleanupVerified"] = result["conversion"]["cleanupVerified"]
    if result["conversion"]["outcome"] == "exited" and result["cleanupVerified"]:
        result["validation"] = run_owned(self_command("validate", folder), folder, "validation", deadline)
        result["cleanupVerified"] = result["validation"]["cleanupVerified"]
        if result["validation"]["outcome"] == "exited" and result["cleanupVerified"]:
            result["pdf"] = json.loads((folder / "validated.json").read_text(encoding="utf-8"))
            result["outcome"] = "passed"
    result["inputPreserved"] = (folder / "input.docx").read_bytes() == bootstrap_bytes(letter=True)
    if not result["inputPreserved"]:
        result["outcome"] = "failed"
    result["elapsedSeconds"] = round(time.monotonic() - started, 4)
    publish(folder / "result.json", result)
    return 0 if result["outcome"] == "passed" else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("prepare", "fixture", "live", "renderer", "synthetic-child", "validate"))
    parser.add_argument("folder", type=Path)
    parser.add_argument("--case", choices=CASES, default="success")
    parser.add_argument("--seconds", type=float, default=120)
    parser.add_argument("--admission", type=Path)
    parser.add_argument("--admission-sha256")
    parser.add_argument("--stage", choices=("conversion", "validation", "descendant"), help=argparse.SUPPRESS)
    args = parser.parse_args()
    folder = args.folder.absolute()
    if args.mode == "prepare":
        prepare(folder, args.case, args.seconds)
        return 0
    if args.mode == "fixture":
        return supervise_fixture(folder, args.case, args.seconds)
    if args.mode == "live":
        from libreoffice_live import supervise

        return supervise(folder, args.seconds, args.admission, args.admission_sha256)
    context = claim_helper(folder, args.stage)
    if args.mode == "synthetic-child":
        synthetic_child(folder, args.case, context)
    elif args.mode == "renderer":
        from libreoffice_live import render

        return render(folder)
    else:
        validate_pdf(folder)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
