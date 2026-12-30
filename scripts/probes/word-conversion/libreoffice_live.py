"""Admitted inert conversion only; never imported by the application.

The CLI supervisor admits the inspected installation. Its already-contained
helper owns a nested Job for the vendor launcher and its binary, so both parent
death and ordinary cleanup retain the original process-ownership boundary.
"""

from __future__ import annotations

import hashlib
import json
import os
import stat
import time
import winreg
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from xml.etree import ElementTree

import win32api
import win32gui
import win32job
import win32process
from inert_document import bootstrap_bytes
from owned_process import CreationCleanupUnverified, Job, Process, create_suspended

BUILD = "8221e31b3ac356a1623c672912a3d2b492f7e3d1"
# Conservative proof envelope, leaving room for observed 136-unit cache suffixes.
# Neither a universal Windows limit nor a guarantee for every path of this size.
MAX_PROFILE_UNITS = 120
BINARIES = {
    "program/soffice.com": "ff9414529bfdf970ae51d54c6e79cd6aa05b19409adcdb8391d423bd0857a5f2",
    "program/soffice.bin": "c3a06d38b8f43bd46aeb1e4ea6a98f4d041cec5b6cfb1495c0e594673cc09a0b",
    "program/soffice.exe": "3adade273e58d049a1dc0458482bd3bd0a83c7203f71856fc15ca8bbdf7b1d08",
}


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify_no_crash_dump(profile):
    """A native crash can report exit code zero; inspect only this fresh profile."""
    crash = profile / "crash"
    if crash.exists() and any(item.suffix.casefold() == ".dmp" for item in crash.iterdir()):
        raise RuntimeError("Renderer retained a native crash dump")


def installation_path_state(path):
    info = path.lstat()
    if info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError("Installed proof paths must not use reparse points")
    # Directory timestamps can change for unrelated siblings. Retain identity
    # for directories, and identity plus content metadata for inspected files.
    content = None if stat.S_ISDIR(info.st_mode) else (info.st_size, info.st_mtime_ns)
    return info.st_dev, info.st_ino, info.st_mode, content


def no_reparse(path, observed):
    # This dictionary exists for one admission only. A previously checked
    # ancestor already includes its complete chain; do not rebuild that chain.
    while path not in observed:
        observed[path] = installation_path_state(path)
        path = path.parent


def verify_profile_path(folder):
    length = len(str(folder.resolve() / "profile").encode("utf-16-le")) // 2
    if length > MAX_PROFILE_UNITS:
        raise ValueError("Proof profile path exceeds the 120 UTF-16-unit cap; choose a shorter new run directory")


def admit_installation(path, expected_digest):
    if path is None or not expected_digest or digest(path) != expected_digest.lower():
        raise ValueError("Installation admission digest does not match")
    admission = json.loads(path.read_text(encoding="utf-8"))
    if admission.get("build") != BUILD or admission.get("installationOptionsVerified") is not True:
        raise ValueError("Reviewed installation options/build are required")
    for view in (winreg.KEY_WOW64_32KEY, winreg.KEY_WOW64_64KEY):
        for name in ("CLSID/{F1924D0C-9B35-4A46-BCDE-CFEF2CE67A17}", "LOSPSupport.OpenDocuments"):
            try:
                key = winreg.OpenKey(
                    winreg.HKEY_LOCAL_MACHINE,
                    "SOFTWARE\\Classes\\" + name.replace("/", "\\"),
                    0,
                    winreg.KEY_READ | view,
                )
            except FileNotFoundError:
                continue
            key.Close()
            raise ValueError("LibreOffice SharePoint registration must remain disabled")
    root = Path(admission["root"])
    if not root.is_absolute():
        raise ValueError("Installation root must be absolute")
    observed = {}
    no_reparse(root, observed)
    files = admission["files"]
    required = {
        *BINARIES,
        "program/version.ini",
        "program/bootstrap.ini",
        "program/fundamental.ini",
        "share/registry/main.xcd",
    }
    if not required.issubset(files) or any(files.get(name) != value for name, value in BINARIES.items()):
        raise ValueError("Installation does not match the inspected release")
    installed_files = []
    for name in files:
        relative = Path(name)
        if relative.is_absolute() or ".." in relative.parts:
            raise ValueError("Invalid installation fingerprint path")
        installed = root / relative
        no_reparse(installed, observed)
        installed_files.append(installed)
    # Independent local reads only. The context joins every reader even on an
    # error; no worker survives admission or overlaps a renderer launch.
    with ThreadPoolExecutor(max_workers=4, thread_name_prefix="PCMRP-Admission") as readers:
        for actual, expected in zip(readers.map(digest, installed_files), files.values(), strict=True):
            if actual != expected:
                raise ValueError("Installed file fingerprint changed")
    if (root / "program/fundamental.override.ini").exists():
        raise ValueError("Unreviewed loader override")
    if f"buildid={BUILD}" not in (root / "program/version.ini").read_text(encoding="utf-8"):
        raise ValueError("Installed build changed")
    for installed, before in observed.items():
        if installation_path_state(installed) != before:
            raise ValueError("Installed path changed during admission")
    return admission


def personal_profile_presence():
    # Metadata only. Never traverse or read a personal office profile.
    base = Path(os.environ["APPDATA"])
    return {name: (base / name).exists() for name in ("LibreOffice", "OpenOffice", "OpenOffice.org")}


def profile_values(folder, section, property_name):
    root = ElementTree.parse(folder / "profile/user/registrymodifications.xcu").getroot()
    namespace = "{http://openoffice.org/2001/registry}"
    return [
        prop.findtext("value")
        for item in root.findall("item")
        if item.get(namespace + "path") == section
        for prop in item.findall("prop")
        if prop.get(namespace + "name") == property_name
    ]


def migration_completed(folder):
    return profile_values(folder, "/org.openoffice.Setup/Office", "MigrationCompleted") == ["true"]


def visible_owned_windows(job, *, deadline):
    pids = set(job.process_ids(deadline=deadline))
    found = []

    def inspect(hwnd, _):
        if win32process.GetWindowThreadProcessId(hwnd)[1] in pids and win32gui.IsWindowVisible(hwnd):
            found.append(win32gui.GetClassName(hwnd))

    win32gui.EnumWindows(inspect, None)
    return found


def verify_renderer_processes(rows, total, root, console, *, complete=False):
    binary = os.path.normcase(str(root / "program/soffice.bin"))
    limits = {
        os.path.normcase(str(root / "program/soffice.com")): 1,
        os.path.normcase(str(console)): 1,
        binary: 2,
    }
    images = Counter(os.path.normcase(row.get("image", "")) for row in rows)
    if total > 4 or any(name not in limits or count > limits[name] for name, count in images.items()):
        raise RuntimeError("Unexpected renderer descendant or restart")
    binaries = sorted(
        (row for row in rows if os.path.normcase(row.get("image", "")) == binary),
        key=lambda row: row.get("creation", 0),
    )
    # The pinned vendor loader preserves all arguments only for normal restart
    # 81. Crash restart 79 drops headless/no-recovery arguments and is rejected.
    if len(binaries) == 2 and (
        binaries[0].get("exitCode") != 81 or not 0 < binaries[0].get("creation", 0) < binaries[1].get("creation", 0)
    ):
        raise RuntimeError("Unexpected renderer restart without prior normal exit 81")
    if any(row.get("exitCode") == 79 for row in binaries):
        raise RuntimeError("Unexpected renderer crash restart")
    if complete and (total not in (3, 4) or total != len(rows) or set(images) != set(limits)):
        raise RuntimeError("Incomplete renderer process observation")


def render(folder):
    # Imported here to avoid a module cycle; caller already checked its Job.
    from libreoffice_probe import PROFILE_SEED, child_environment, clear_frozen_dll_override, launch_record, publish

    approval = json.loads((folder / "live-admission.json").read_text(encoding="utf-8"))
    root = Path(approval["root"])
    console = Path(win32api.GetSystemDirectory()) / "conhost.exe"
    # Recheck the actual launch bytes and fresh state immediately before startup.
    for name, expected in BINARIES.items():
        if digest(root / name) != expected:
            raise ValueError("Renderer binary changed after admission")
    if (folder / "input.docx").read_bytes() != bootstrap_bytes(letter=True):
        raise ValueError("Only the exact inert DOCX is admitted")
    if (folder / "profile/user/registrymodifications.xcu").read_bytes() != PROFILE_SEED or not migration_completed(
        folder
    ):
        raise ValueError("Migration seed changed")
    if list((folder / "out").iterdir()):
        raise ValueError("Renderer output must be empty")
    clear_frozen_dll_override()
    command = [
        str(root / "program/soffice.com"),
        "-env:UserInstallation=" + (folder / "profile").as_uri(),
        "--headless",
        "--nologo",
        "--nodefault",
        "--norestore",
        "--quickstart=no",
        "--convert-to",
        "pdf:writer_pdf_Export",
        "--outdir",
        str(folder / "out"),
        str(folder / "input.docx"),
    ]
    result = {"outcome": "failed", "cleanupVerified": False}
    job = Job()
    process = None
    observed = {}
    observation_handles = []
    started = time.monotonic()
    try:
        process = create_suspended(
            command, job=job, environment=child_environment(folder, prepared_helper=True), cwd=folder
        )
        publish(folder / "renderer-started.json", launch_record(process, None))
        process.resume()
        while process.alive or job.active:
            accounting = win32job.QueryInformationJobObject(job.handle, win32job.JobObjectBasicAccountingInformation)
            result["totalProcesses"] = accounting["TotalProcesses"]
            for pid in job.process_ids(deadline=approval["deadline"]):
                if pid in observed:
                    continue
                member = None
                try:
                    member = Process.observe(pid)
                    if not job.contains(member):
                        raise RuntimeError("Observed renderer process left its Job")
                    observed[pid] = {"pid": pid, "creation": member.creation, "image": member.image_path}
                    observation_handles.append(member)
                    member = None  # Retain this read-only identity through exit.
                except OSError as error:
                    observed[pid] = {"pid": pid, "observationError": type(error).__name__}
                finally:
                    if member:
                        member.close()
            result["observedProcesses"] = list(observed.values())
            for member in observation_handles:
                if not member.alive:
                    observed[member.pid]["exitCode"] = member.exit_code
            verify_renderer_processes(result["observedProcesses"], accounting["TotalProcesses"], root, console)
            if visible_owned_windows(job, deadline=approval["deadline"]):
                raise RuntimeError("Unexpected renderer user interface")
            if time.monotonic() >= approval["deadline"]:
                raise TimeoutError("Total proof deadline expired")
            time.sleep(0.02)
        accounting = win32job.QueryInformationJobObject(job.handle, win32job.JobObjectBasicAccountingInformation)
        result.update(exitCode=process.exit_code, totalProcesses=accounting["TotalProcesses"])
        for member in observation_handles:
            if not member.alive:
                observed[member.pid]["exitCode"] = member.exit_code
        verify_renderer_processes(list(observed.values()), accounting["TotalProcesses"], root, console, complete=True)
        result["consoleHostSha256"] = digest(console)
        if process.exit_code == 0:
            result["outcome"] = "exited"
    except BaseException as error:
        if isinstance(error, CreationCleanupUnverified):
            process = error.process
        result["errorType"] = type(error).__name__
        result["error"] = str(error)
    finally:
        cleanup_deadline = time.monotonic() + 10
        result.update(job.finalize([process] if process else [], timeout=10))
        for member in observation_handles:
            try:
                while member.alive and time.monotonic() < cleanup_deadline:
                    time.sleep(0.02)
                if member.alive:
                    result["cleanupErrors"].append("Observed process did not signal before cleanup deadline")
                if not member.alive:
                    observed[member.pid]["exitCode"] = member.exit_code
            except BaseException as error:
                result["cleanupErrors"].append(f"Observation exit status: {type(error).__name__}: {error}")
            finally:
                try:
                    member.close()
                except BaseException as error:
                    result["cleanupErrors"].append(f"Observation handle close: {type(error).__name__}: {error}")
        if result["cleanupErrors"]:
            result["cleanupVerified"] = False
        result["elapsedSeconds"] = round(time.monotonic() - started, 4)
        publish(folder / "renderer-result.json", result)
    return 0 if result["outcome"] == "exited" and result["cleanupVerified"] else 1


def supervise(folder, seconds, admission_path, admission_sha256):
    from libreoffice_probe import launch_record, prepare, publish, run_owned, self_command

    if not 0 < seconds <= 120:
        raise ValueError("Proof deadline must be positive and at most 120 seconds")
    admission = admit_installation(admission_path, admission_sha256)
    verify_profile_path(folder)
    before = personal_profile_presence()
    if any(before.values()):
        raise ValueError("First-start proof requires separate review of an existing personal office profile")
    started = time.monotonic()
    deadline = started + seconds
    folder = prepare(folder, "live-inert", seconds)
    current = Process.observe(os.getpid())
    try:
        publish(folder / "supervisor-started.json", launch_record(current, None))
    finally:
        current.close()
    publish(
        folder / "live-admission.json", {"root": admission["root"], "deadline": deadline, "sha256": admission_sha256}
    )
    result = {"scope": "admitted inert LibreOffice proof only", "outcome": "failed", "build": BUILD}
    result["conversion"] = run_owned(self_command("renderer", folder), folder, "conversion", deadline)
    result["cleanupVerified"] = result["conversion"]["cleanupVerified"]
    if result["conversion"]["outcome"] == "exited" and result["cleanupVerified"]:
        result["validation"] = run_owned(self_command("validate", folder), folder, "validation", deadline)
        result["cleanupVerified"] = result["validation"]["cleanupVerified"]
        if result["validation"]["outcome"] == "exited" and result["cleanupVerified"]:
            result["pdf"] = json.loads((folder / "validated.json").read_text(encoding="utf-8"))
            result["outcome"] = "passed"
    checks = {
        "inputPreserved": lambda: (folder / "input.docx").read_bytes() == bootstrap_bytes(letter=True),
        "migrationCompleted": lambda: migration_completed(folder),
        "updaterDisabled": lambda: (
            profile_values(folder, "/org.openoffice.Office.Update/Update", "Enabled") == ["false"]
        ),
        "openClDisabled": lambda: (
            profile_values(folder, "/org.openoffice.Office.Common/Misc", "UseOpenCL") == ["false"]
        ),
        "personalProfilesAbsent": lambda: not any(personal_profile_presence().values()),
    }
    result["readbackErrors"] = []
    for key, check in checks.items():
        try:
            result[key] = check()
        except Exception as error:
            result[key] = False
            result["readbackErrors"].append(f"{key}: {type(error).__name__}: {error}")
    if not all(result[key] for key in checks):
        result["outcome"] = "failed"
    result["elapsedSeconds"] = round(time.monotonic() - started, 4)
    publish(folder / "result.json", result)
    return 0 if result["outcome"] == "passed" else 1
