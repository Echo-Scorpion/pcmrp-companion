"""Actual-renderer acceptance with one independent unsaved synthetic document.

Standalone source coordinator, never application code. All three process trees
have separate owned Jobs. Neither conversion nor its failure injection can
control the witness Job. Each invocation uses new profiles and retained receipts.
"""

import argparse
import ctypes
import os
import sys
import time
import traceback
import uuid
from ctypes import wintypes
from dataclasses import dataclass
from pathlib import Path

import win32api
import win32security
from libreoffice_live import (
    admit_installation,
    digest,
    personal_profile_presence,
    verify_profile_path,
    visible_owned_windows,
)
from libreoffice_probe import child_environment, launch_record, prepare, publish
from libreoffice_witness_model import poll_receipt, receipt
from owned_process import CreationCleanupUnverified, Job, Process, checked, create_suspended, kernel


def wait_until(predicate, deadline, description):
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.02)
    raise TimeoutError(description)


@dataclass
class Observation:
    process: Process
    image: str
    creation: int

    def record(self):
        alive = self.process.alive
        return {
            "pid": self.process.pid,
            "creation": self.creation,
            "image": self.image,
            "alive": alive,
            "exitCode": None if alive else self.process.exit_code,
        }


def observe_members(job, observed, *, deadline):
    for pid in job.process_ids(deadline=deadline):
        if pid in observed:
            continue
        try:
            process = Process.observe(pid)
        except OSError:
            continue  # A short-lived member can disappear; accounting is retained.
        try:
            if not job.contains(process):
                raise RuntimeError("Observed process is not in its owned Job")
            observed[pid] = Observation(process, process.image_path, process.creation)
            process = None
        finally:
            if process:
                process.close()


def supervisor_fault_target(folder, job, expected_image):
    """Authorize a test fault only for our already-contained exact supervisor."""
    identity = receipt(folder / "supervisor-started.json")
    if identity is None:
        raise RuntimeError("Supervisor identity receipt is missing")
    # This is deliberately stronger than read-only Process.observe: fault tests
    # get terminate rights only after verifying identity and our own Job.
    target = Process(checked(kernel.OpenProcess(0x1000 | 0x100000 | 1, False, identity["pid"])), identity["pid"])
    try:
        if target.creation != identity["creation"] or not target.alive or not job.contains(target):
            raise RuntimeError("Fault target is not the owned live supervisor")
        if os.path.normcase(target.image_path) != os.path.normcase(str(expected_image)):
            raise RuntimeError("Fault target interpreter image changed")
        return target
    except BaseException:
        target.close()
        raise


def verified_pipe(pipe_name, job, root):
    """Query the exact new pipe before the UNO helper sends work to it."""
    token = win32security.OpenProcessToken(win32api.GetCurrentProcess(), 8)
    try:
        sid = win32security.ConvertSidToStringSid(win32security.GetTokenInformation(token, 1)[0])
    finally:
        token.Close()
    path = "\\\\.\\pipe\\OSL_PIPE_" + sid + "_" + pipe_name
    kernel.CreateFileW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.HANDLE,
    ]
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.GetNamedPipeServerProcessId.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.ULONG)]
    kernel.GetNamedPipeServerProcessId.restype = wintypes.BOOL
    handle = kernel.CreateFileW(path, 0xC0000000, 0, None, 3, 0, None)
    if handle == ctypes.c_void_p(-1).value:
        error = ctypes.get_last_error()
        if error in (2, 231):
            return None
        raise ctypes.WinError(error)
    try:
        pid = wintypes.ULONG()
        checked(kernel.GetNamedPipeServerProcessId(handle, ctypes.byref(pid)))
        process = Process.observe(pid.value)
        try:
            if not process.alive or not job.contains(process):
                raise RuntimeError("Pipe server is not the owned sentinel")
            if os.path.normcase(process.image_path) != os.path.normcase(str(root / "program/soffice.bin")):
                raise RuntimeError("Pipe server image is not the admitted renderer")
            return process  # Retain identity through every subsequent observation.
        except BaseException:
            process.close()
            raise
    finally:
        checked(kernel.CloseHandle(handle))


def run(folder, admission_path, admission_sha256, frozen, case, *, proof="inert", template=None, fill=False):
    from checklist_reference import REFERENCE_CASES

    if template is not None and (proof != "content" or case not in REFERENCE_CASES):
        raise ValueError("Reference templates require a reviewed content case")
    if fill and template is None:
        raise ValueError("Reference filling requires an exact original template")
    if case == "missing-font" and template is None:
        raise ValueError("Missing-font case requires an exact original template")
    reference_identity = None
    if template is not None:
        from checklist_reference import read_reference

        _, reference_identity = read_reference(template)
    admission = admit_installation(admission_path, admission_sha256)
    if any(personal_profile_presence().values()):
        raise RuntimeError("Witness requires separately reviewed personal-profile absence")
    root = Path(admission["root"])
    for child in ("sentinel", "controller", "conversion"):
        verify_profile_path(folder / child)
    folder = prepare(folder, "unsaved-witness", 120)
    current = Process.observe(os.getpid())
    try:
        publish(folder / "supervisor-started.json", launch_record(current, None))
    finally:
        current.close()
    sentinel = prepare(folder / "sentinel", "synthetic-witness", 120)
    helper = prepare(folder / "controller", "synthetic-controller", 120)
    token = uuid.uuid4().hex
    pipe_name = "pcmrp_sentinel_" + token
    started = time.monotonic()
    deadline = started + 120
    result = {"outcome": "failed", "case": case, "token": token, "scope": "owned unsaved synthetic Writer only"}
    jobs = {}
    job_names = {}
    launches = {}
    observed = {}
    sentinel_observed = {}
    server = None
    fault_target = None

    def launch(name, command, environment, cwd):
        job_names[name] = "PCMRP-Witness-" + uuid.uuid4().hex
        jobs[name] = Job(name=job_names[name])
        launches[name] = []
        try:
            process = create_suspended(command, job=jobs[name], environment=environment, cwd=cwd)
        except CreationCleanupUnverified as error:
            launches[name].append(error.process)
            raise
        launches[name].append(process)
        return process

    try:
        office = launch(
            "sentinel",
            [
                str(root / "program/soffice.com"),
                "-env:UserInstallation=" + (sentinel / "profile").as_uri(),
                "--nologo",
                "--nodefault",
                "--norestore",
                "--quickstart=no",
                "--accept=pipe,name=" + pipe_name + ";urp;StarOffice.ComponentContext",
            ],
            child_environment(sentinel),
            sentinel,
        )
        publish(folder / "sentinel-started.json", launch_record(office, None))
        office.resume()

        def sentinel_ready():
            observe_members(jobs["sentinel"], sentinel_observed, deadline=deadline)
            result["sentinelProcesses"] = [value.record() for value in sentinel_observed.values()]
            result["sentinelVisibleWindowClasses"] = visible_owned_windows(jobs["sentinel"], deadline=deadline)
            if not office.alive:
                raise RuntimeError(f"Sentinel launcher exited before its pipe: {office.exit_code}")
            return verified_pipe(pipe_name, jobs["sentinel"], root)

        server = wait_until(
            sentinel_ready,
            min(deadline, time.monotonic() + 40),
            "Sentinel pipe startup",
        )
        result["server"] = {**launch_record(server, None), "image": server.image_path}

        environment = child_environment(helper)
        for name in list(environment):
            if name.upper().startswith("PYTHON"):
                del environment[name]
        environment["UserInstallation"] = (helper / "profile").as_uri()
        model_script = Path(__file__).with_name("libreoffice_witness_model.py").resolve()
        publish(
            helper / "controller-request.json",
            {
                "token": token,
                "pipeName": pipe_name,
                "deadline": deadline,
                "helperProfile": environment["UserInstallation"],
                "sentinelProfile": (sentinel / "profile").as_uri(),
            },
        )
        controller = launch(
            "controller",
            [str(root / "program/python.exe"), "-s", "-B", str(model_script), str(helper)],
            environment,
            helper,
        )
        publish(helper / "controller-started.json", launch_record(controller, job_names["controller"]))
        controller.resume()

        def controller_receipt(path, *, allow_shutdown=False):
            error = receipt(helper / "controller-error.json")
            if error:
                raise RuntimeError("Witness controller failed: " + error["error"])
            if not allow_shutdown and (not server.alive or not jobs["sentinel"].contains(server)):
                raise RuntimeError("Witness server identity no longer alive")
            return poll_receipt(path)

        ready = wait_until(
            lambda: controller_receipt(helper / "controller-ready.json"),
            min(deadline, time.monotonic() + 30),
            "Witness model creation",
        )
        result["before"] = ready["observation"]
        script = "checklist_probe.py" if proof == "content" else "libreoffice_probe.py"
        converter = [str(frozen)] if frozen else [sys.executable, str(Path(__file__).with_name(script))]
        result["converterSha256"] = digest(Path(converter[-1]))
        conversion_folder = folder / "conversion"
        seconds = (
            (20 if proof == "content" else 2)
            if case == "timeout"
            else max(1, min(120, deadline - time.monotonic() - 10))
        )
        runner = launch(
            "converter",
            [
                *converter,
                "live",
                str(conversion_folder),
                "--admission",
                str(admission_path),
                "--admission-sha256",
                admission_sha256,
                "--seconds",
                str(seconds),
                *(["--case", case] if proof == "content" else []),
                *(["--template", str(template.resolve())] if template is not None else []),
                *(["--fill-reference"] if fill else []),
            ],
            dict(os.environ),
            folder,
        )
        runner.resume()
        killed = False
        while runner.alive or jobs["converter"].active or any(value.process.alive for value in observed.values()):
            observe_members(jobs["converter"], observed, deadline=deadline)
            if time.monotonic() >= deadline:
                raise TimeoutError("Whole witness case deadline")
            if (
                case == "parent-death"
                and not killed
                and any(value.process.alive and Path(value.image).name == "soffice.bin" for value in observed.values())
                and (proof != "content" or (conversion_folder / "controller/loaded.json").exists())
            ):
                # A venv redirector is not the interpreter that owns the Job.
                expected_image = frozen.resolve() if frozen else Path(sys._base_executable).resolve()
                fault_target = supervisor_fault_target(conversion_folder, jobs["converter"], expected_image)
                result["faultTarget"] = launch_record(fault_target, None)
                checked(kernel.TerminateProcess(fault_target.handle, 87))
                killed = True
                result["parentDeathInjected"] = True
                fault_deadline = min(deadline, time.monotonic() + 10)
            if killed and time.monotonic() >= fault_deadline:
                raise TimeoutError("Converter descendants survived supervisor death")
            time.sleep(0.02)
        result["converterExitCode"] = runner.exit_code
        result["converterJobEmptyBeforeCleanup"] = jobs["converter"].active == 0
        result["observedConverterProcesses"] = [value.record() for value in observed.values()]
        if not any(Path(value.image).name == "soffice.bin" for value in observed.values()):
            raise RuntimeError("Case did not observe the actual renderer")
        conversion_result = receipt(conversion_folder / "result.json")
        result["conversion"] = conversion_result
        if case == "parent-death":
            if not killed or conversion_result is not None:
                raise RuntimeError("Parent death was not established")
        elif not conversion_result or not conversion_result["cleanupVerified"]:
            raise RuntimeError("Conversion cleanup was not verified")
        elif case == "success" and conversion_result["outcome"] != "passed":
            raise RuntimeError("Actual conversion failed")
        elif case == "timeout" and conversion_result["conversion"]["outcome"] != "timeout":
            raise RuntimeError("Actual conversion did not reach timeout")
        if proof == "content":
            from checklist_acceptance import verify_case

            verify_case(
                conversion_folder, case, conversion_result, reference_identity=reference_identity, reference_fill=fill
            )
            if reference_identity is not None:
                result["referenceSha256"] = reference_identity
                result["referenceFilled"] = fill
                result["fidelityAccepted"] = False

        from libreoffice_witness_model import publish as publish_command

        for sequence, action in ((1, "observe"), (2, "finish")):
            publish_command(
                helper / f"command-{sequence}.json", {"token": token, "sequence": sequence, "action": action}
            )
            response = wait_until(
                lambda sequence=sequence, action=action: controller_receipt(
                    helper / f"receipt-{sequence}.json", allow_shutdown=action == "finish"
                ),
                min(deadline, time.monotonic() + 10),
                "Witness " + action,
            )
            if response["observation"] != result["before"]:
                raise RuntimeError("Unsaved witness content/state changed")
            result["after" if action == "observe" else "finalObservation"] = response["observation"]
        wait_until(
            lambda: (
                not office.alive
                and not controller.alive
                and jobs["sentinel"].active == 0
                and jobs["controller"].active == 0
            ),
            min(deadline, time.monotonic() + 10),
            "Normal witness shutdown",
        )
        result["normalWitnessShutdown"] = True
        if proof == "content":
            from libreoffice_live import verify_no_crash_dump

            verify_no_crash_dump(sentinel / "profile")
            result["nativeCrashChecks"] = "passed"
        result["outcome"] = "passed"
    except BaseException as error:
        result.update(error=str(error), errorType=type(error).__name__, errorTrace=traceback.format_exc())
    finally:
        cleanup_deadline = time.monotonic() + 10
        result["cleanup"] = {}
        for name in reversed(jobs):
            retained = list(launches[name])
            if name == "converter":
                retained += [value.process for value in observed.values()]
                if fault_target:
                    retained.append(fault_target)
            elif name == "sentinel":
                retained += [value.process for value in sentinel_observed.values()]
                if server:
                    retained.append(server)
            result["cleanup"][name] = jobs[name].finalize(retained, max(0, cleanup_deadline - time.monotonic()))
        result["observationErrors"] = []
        for value in [
            *(value.process for value in observed.values()),
            *(value.process for value in sentinel_observed.values()),
            *([server] if server else []),
            *([fault_target] if fault_target else []),
        ]:
            try:
                value.close()
            except BaseException as error:
                result["observationErrors"].append(f"{type(error).__name__}: {error}")
        result["cleanupVerified"] = all(value["cleanupVerified"] for value in result["cleanup"].values())
        try:
            result["personalProfilesAbsent"] = not any(personal_profile_presence().values())
        except BaseException as error:
            result["personalProfilesAbsent"] = False
            result["observationErrors"].append(f"{type(error).__name__}: {error}")
        result["elapsedSeconds"] = round(time.monotonic() - started, 4)
        if not result["cleanupVerified"] or not result["personalProfilesAbsent"] or result["observationErrors"]:
            result["outcome"] = "failed"
        publish(folder / "witness-result.json", result)
    return 0 if result["outcome"] == "passed" else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--admission", type=Path, required=True)
    parser.add_argument("--admission-sha256", required=True)
    parser.add_argument("--frozen", type=Path)
    parser.add_argument("--proof", choices=("inert", "content"), default="inert")
    parser.add_argument("--template", type=Path, help="Exact accepted reference for reviewed content cases")
    parser.add_argument("--fill-reference", action="store_true", help="Fixed synthetic fill of the exact reference")
    parser.add_argument(
        "--case",
        choices=(
            "success",
            "timeout",
            "parent-death",
            "cancel",
            "helper-death",
            "load-failure",
            "export-failure",
            "partial-output",
            "changed-input",
            "missing-font",
        ),
        default="success",
    )
    args = parser.parse_args()
    raise SystemExit(
        run(
            args.folder.absolute(),
            args.admission.absolute(),
            args.admission_sha256,
            args.frozen,
            args.case,
            proof=args.proof,
            template=args.template,
            fill=args.fill_reference,
        )
    )
