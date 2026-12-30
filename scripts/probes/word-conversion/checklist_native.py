"""Own and observe the native renderer and its separate UNO content controller."""

import json
import os
import sys
import time
import uuid
from collections import Counter
from pathlib import Path

import win32api
import win32job
from checklist_probe import CONTENT_SEED
from checklist_reference import admit_reference
from checklist_reference_fill import verify_filled_reference
from docx_content import admit
from libreoffice_live import BINARIES, digest, verify_no_crash_dump, verify_renderer_processes, visible_owned_windows
from libreoffice_probe import child_environment, clear_frozen_dll_override, launch_record, prepare, publish
from libreoffice_witness import observe_members, receipt, verified_pipe
from owned_process import CreationCleanupUnverified, Job, create_suspended


def verify_prepared_content(folder, prepared):
    """Re-admit retained content inside the outer Job, before native import."""
    with (folder / "filled.docx").open("rb") as stream:
        content = stream.read(16 * 1024 * 1024 + 1)
    if prepared.get("sourceKind") == "accepted-reference":
        reference, _ = admit_reference(content)
        if reference.sha256 != prepared["inputSha256"] or digest(folder / "input.docx") != reference.sha256:
            raise ValueError("Unmodified reference input differs")
    elif prepared.get("sourceKind") == "accepted-reference-filled":
        with (folder / "input.docx").open("rb") as source:
            original = source.read(16 * 1024 * 1024 + 1)
        evidence = verify_filled_reference(original, content)
        if any(prepared.get(name) != value for name, value in evidence.items()):
            raise ValueError("Filled reference preparation differs from the reviewed transformation")
    elif prepared.get("sourceKind", "synthetic") == "synthetic":
        admit(content)
    else:
        raise ValueError("Unsupported content source kind")


def render(folder):
    approval = json.loads((folder / "live-admission.json").read_text(encoding="utf-8"))
    prepared = json.loads((folder / "prepared.json").read_text(encoding="utf-8"))
    root = Path(approval["root"])
    deadline = approval["deadline"]
    case = approval["case"]
    console = Path(win32api.GetSystemDirectory()) / "conhost.exe"
    for name, expected in BINARIES.items():
        if digest(root / name) != expected:
            raise ValueError("Renderer launch binary changed")
    if (
        digest(folder / "filled.docx") != prepared["filledSha256"]
        or digest(folder / "policy.json") != prepared["policySha256"]
    ):
        raise ValueError("Content preparation identity changed")
    policy = json.loads((folder / "policy.json").read_text(encoding="utf-8"))
    vendor_sources = Path(sys._MEIPASS) / "vendor-helper" if getattr(sys, "frozen", False) else Path(__file__).parent
    for name in ("libreoffice_content_model.py", "libreoffice_content_contract.py", "libreoffice_witness_model.py"):
        if digest(vendor_sources / name) != policy["implementation"][name]:
            raise ValueError("Vendor-Python helper source identity differs")
    verify_prepared_content(folder, prepared)
    if (folder / "profile/user/registrymodifications.xcu").read_bytes() != CONTENT_SEED or list(
        (folder / "out").iterdir()
    ):
        raise ValueError("Fresh native load profile/output differs")
    helper = prepare(
        folder / "controller", "content-controller", 120, profile_seed=CONTENT_SEED, inherited_guard_folder=folder
    )
    environment = child_environment(folder, prepared_helper=True)
    helper_environment = dict(environment)
    for name in list(helper_environment):
        if name.upper().startswith("PYTHON"):
            del helper_environment[name]
    helper_environment["TEMP"] = helper_environment["TMP"] = str(helper / "temp")
    helper_environment["UserInstallation"] = (helper / "profile").as_uri()
    pipe_name = "pcmrp_content_" + uuid.uuid4().hex
    jobs, processes, observations = {}, {}, {}
    server = None
    started = time.monotonic()
    result = {"outcome": "failed", "cleanupVerified": False, "case": case}
    clear_frozen_dll_override()

    def launch(name, command, env, cwd):
        job_name = "PCMRP-Content-" + uuid.uuid4().hex
        jobs[name] = Job(name=job_name)
        observations[name] = {}
        try:
            process = create_suspended(command, job=jobs[name], environment=env, cwd=cwd)
        except CreationCleanupUnverified as error:
            processes[name] = error.process
            raise
        processes[name] = process
        return process, job_name

    def observe_renderer(*, complete=False):
        observe_members(jobs["renderer"], observations["renderer"], deadline=deadline)
        rows = [value.record() for value in observations["renderer"].values()]
        total = win32job.QueryInformationJobObject(
            jobs["renderer"].handle, win32job.JobObjectBasicAccountingInformation
        )["TotalProcesses"]
        verify_renderer_processes(rows, total, root, console, complete=complete)
        result["rendererProcesses"] = rows
        result["rendererTotalProcesses"] = total
        if visible_owned_windows(jobs["renderer"], deadline=deadline):
            raise RuntimeError("Unexpected renderer user interface")

    def check_deadline():
        if time.monotonic() >= deadline:
            raise TimeoutError("Native content proof deadline")

    def observe_controller(*, complete=False):
        observe_members(jobs["controller"], observations["controller"], deadline=deadline)
        rows = [value.record() for value in observations["controller"].values()]
        counts = Counter(os.path.normcase(row["image"]) for row in rows)
        required = {
            os.path.normcase(str(root / name))
            for name in ("program/python.exe", "program/python-core-3.12.14/bin/python.exe")
        }
        allowed = required | {os.path.normcase(str(console))}
        total = win32job.QueryInformationJobObject(
            jobs["controller"].handle, win32job.JobObjectBasicAccountingInformation
        )["TotalProcesses"]
        if total > 3 or counts.keys() - allowed or any(count != 1 for count in counts.values()):
            raise RuntimeError("Unexpected content-controller descendant")
        if complete and (total != len(rows) or not required <= counts.keys()):
            raise RuntimeError("Incomplete content-controller process observation")
        result["controllerTotalProcesses"] = total

    try:
        office, _ = launch(
            "renderer",
            [
                str(root / "program/soffice.com"),
                "-env:UserInstallation=" + (folder / "profile").as_uri(),
                "--headless",
                "--nologo",
                "--nodefault",
                "--norestore",
                "--quickstart=no",
                "--accept=pipe,name=" + pipe_name + ";urp;StarOffice.ComponentContext",
            ],
            environment,
            folder,
        )
        publish(folder / "renderer-started.json", launch_record(office, None))
        office.resume()
        while server is None:
            observe_renderer()
            check_deadline()
            if not office.alive:
                raise RuntimeError("Renderer exited before its verified pipe")
            server = verified_pipe(pipe_name, jobs["renderer"], root)
            if server is None:
                time.sleep(0.02)
        result["pipeServer"] = {**launch_record(server, None), "image": server.image_path}
        if case == "changed-input":
            with (folder / "filled.docx").open("ab") as stream:
                stream.write(b"INERT changed input after admission")
        publish(
            helper / "controller-request.json",
            {
                "case": case,
                "pipeName": pipe_name,
                "deadline": deadline,
                "helperProfile": helper_environment["UserInstallation"],
                "rendererProfile": (folder / "profile").as_uri(),
                "inputSha256": prepared["filledSha256"],
                "policySha256": prepared["policySha256"],
                "referenceFonts": prepared.get("sourceKind") in {"accepted-reference", "accepted-reference-filled"},
            },
        )
        controller, controller_job = launch(
            "controller",
            [
                str(root / "program/python.exe"),
                "-s",
                "-B",
                str(vendor_sources / "libreoffice_content_model.py"),
                str(helper),
            ],
            helper_environment,
            helper,
        )
        publish(helper / "controller-started.json", launch_record(controller, controller_job))
        controller.resume()
        while controller.alive or jobs["controller"].active:
            observe_renderer()
            observe_controller()
            check_deadline()
            if not server.alive or not jobs["renderer"].contains(server):
                if receipt(helper / "controller-result.json") is None:
                    raise RuntimeError("Renderer exited before controller completion")
            time.sleep(0.02)
        result["controllerExitCode"] = controller.exit_code
        observe_controller(complete=True)
        result["controller"] = receipt(helper / "controller-result.json")
        result["controllerError"] = receipt(helper / "controller-error.json")
        if result["controller"] is None:
            raise RuntimeError("Native content controller did not complete")
        while office.alive or jobs["renderer"].active:
            observe_renderer()
            check_deadline()
            time.sleep(0.02)
        observe_renderer(complete=True)
        if controller.exit_code == 0 and office.exit_code == 0 and result["controller"]["outcome"] == "passed":
            result["outcome"] = "exited"
    except BaseException as error:
        result.update(error=str(error), errorType=type(error).__name__)
    finally:
        cleanup_deadline = time.monotonic() + 10
        result["cleanup"] = {}
        result["observationErrors"] = []
        for name in reversed(jobs):
            retained = ([processes[name]] if name in processes else []) + [
                value.process for value in observations[name].values()
            ]
            if name == "renderer" and server:
                retained.append(server)
            try:
                result[name + "ProcessesBeforeCleanup"] = [value.record() for value in observations[name].values()]
            except BaseException as error:
                result["observationErrors"].append(type(error).__name__)
            result["cleanup"][name] = jobs[name].finalize(retained, max(0, cleanup_deadline - time.monotonic()))
        result["cleanupVerified"] = all(value["cleanupVerified"] for value in result["cleanup"].values())
        for process in [value.process for group in observations.values() for value in group.values()] + (
            [server] if server else []
        ):
            try:
                process.close()
            except BaseException as error:
                result["observationErrors"].append(type(error).__name__)
        if result["observationErrors"]:
            result["cleanupVerified"] = False
        try:
            verify_no_crash_dump(folder / "profile")
            result["nativeCrashCheck"] = "passed"
        except Exception as error:
            result["nativeCrashCheck"] = "failed"
            result["outcome"] = "failed"
            result["crashCheckError"] = str(error)
        result["elapsedSeconds"] = round(time.monotonic() - started, 4)
        publish(folder / "renderer-result.json", result)
    return 0 if result["outcome"] == "exited" and result["cleanupVerified"] else 1
