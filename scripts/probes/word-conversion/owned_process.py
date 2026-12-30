"""Windows process containment for the standalone synthetic Word proof.

Not imported by the application. A Job handle, not a PID or process name, is
the authority for forced cleanup. All native handles use pointer-sized types.
"""

from __future__ import annotations

import ctypes as c
import subprocess
import time
import uuid
from ctypes import wintypes as w

import win32api
import win32job
import win32security

kernel = c.WinDLL("kernel32", use_last_error=True)
user = c.WinDLL("user32", use_last_error=True)


class StartupInfo(c.Structure):
    _fields_ = [
        ("cb", w.DWORD),
        ("reserved", w.LPWSTR),
        ("desktop", w.LPWSTR),
        ("title", w.LPWSTR),
        ("x", w.DWORD),
        ("y", w.DWORD),
        ("width", w.DWORD),
        ("height", w.DWORD),
        ("xchars", w.DWORD),
        ("ychars", w.DWORD),
        ("fill", w.DWORD),
        ("flags", w.DWORD),
        ("show", w.WORD),
        ("reserved_size", w.WORD),
        ("reserved_bytes", c.c_void_p),
        ("stdin", w.HANDLE),
        ("stdout", w.HANDLE),
        ("stderr", w.HANDLE),
    ]


class StartupInfoEx(c.Structure):
    _fields_ = [("startup", StartupInfo), ("attributes", c.c_void_p)]


class ProcessInfo(c.Structure):
    _fields_ = [("process", w.HANDLE), ("thread", w.HANDLE), ("pid", w.DWORD), ("tid", w.DWORD)]


kernel.InitializeProcThreadAttributeList.argtypes = [c.c_void_p, w.DWORD, w.DWORD, c.POINTER(c.c_size_t)]
kernel.InitializeProcThreadAttributeList.restype = w.BOOL
kernel.UpdateProcThreadAttribute.argtypes = [
    c.c_void_p,
    w.DWORD,
    c.c_size_t,
    c.c_void_p,
    c.c_size_t,
    c.c_void_p,
    c.c_void_p,
]


class SecurityAttributes(c.Structure):
    _fields_ = [("length", w.DWORD), ("descriptor", c.c_void_p), ("inherit", w.BOOL)]


kernel.UpdateProcThreadAttribute.restype = w.BOOL
kernel.DeleteProcThreadAttributeList.argtypes = [c.c_void_p]
kernel.DeleteProcThreadAttributeList.restype = None
kernel.CreateProcessW.argtypes = [
    w.LPCWSTR,
    w.LPWSTR,
    c.c_void_p,
    c.c_void_p,
    w.BOOL,
    w.DWORD,
    c.c_void_p,
    w.LPCWSTR,
    c.POINTER(StartupInfoEx),
    c.POINTER(ProcessInfo),
]
kernel.CreateProcessW.restype = w.BOOL
kernel.CreateJobObjectW.argtypes = [c.c_void_p, w.LPCWSTR]
kernel.CreateJobObjectW.restype = w.HANDLE
kernel.OpenJobObjectW.argtypes = [w.DWORD, w.BOOL, w.LPCWSTR]
kernel.OpenJobObjectW.restype = w.HANDLE
kernel.TerminateProcess.argtypes = [w.HANDLE, w.UINT]
kernel.TerminateProcess.restype = w.BOOL
kernel.CloseHandle.argtypes = [w.HANDLE]
kernel.CloseHandle.restype = w.BOOL
kernel.ResumeThread.argtypes = [w.HANDLE]
kernel.ResumeThread.restype = w.DWORD
kernel.WaitForSingleObject.argtypes = [w.HANDLE, w.DWORD]
kernel.WaitForSingleObject.restype = w.DWORD
kernel.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
kernel.OpenProcess.restype = w.HANDLE
kernel.IsProcessInJob.argtypes = [w.HANDLE, w.HANDLE, c.POINTER(w.BOOL)]
kernel.IsProcessInJob.restype = w.BOOL
kernel.QueryInformationJobObject.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD, c.POINTER(w.DWORD)]
kernel.QueryInformationJobObject.restype = w.BOOL
kernel.GetProcessTimes.argtypes = [
    w.HANDLE,
    c.POINTER(w.FILETIME),
    c.POINTER(w.FILETIME),
    c.POINTER(w.FILETIME),
    c.POINTER(w.FILETIME),
]
kernel.GetProcessTimes.restype = w.BOOL
kernel.GetExitCodeProcess.argtypes = [w.HANDLE, c.POINTER(w.DWORD)]
kernel.GetExitCodeProcess.restype = w.BOOL
kernel.QueryFullProcessImageNameW.argtypes = [w.HANDLE, w.DWORD, w.LPWSTR, c.POINTER(w.DWORD)]
kernel.QueryFullProcessImageNameW.restype = w.BOOL
kernel.GetCurrentThreadId.restype = w.DWORD
user.GetThreadDesktop.argtypes = [w.DWORD]
user.GetThreadDesktop.restype = w.HANDLE
user.GetProcessWindowStation.restype = w.HANDLE
user.GetUserObjectInformationW.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD, c.POINTER(w.DWORD)]
user.GetUserObjectInformationW.restype = w.BOOL
user.CreateDesktopW.argtypes = [w.LPCWSTR, w.LPCWSTR, c.c_void_p, w.DWORD, w.DWORD, c.c_void_p]
user.CreateDesktopW.restype = w.HANDLE
user.SetThreadDesktop.argtypes = [w.HANDLE]
user.SetThreadDesktop.restype = w.BOOL
user.CloseDesktop.argtypes = [w.HANDLE]
user.CloseDesktop.restype = w.BOOL
user.CreateWindowStationW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, c.POINTER(SecurityAttributes)]
user.CreateWindowStationW.restype = w.HANDLE
user.SetProcessWindowStation.argtypes = [w.HANDLE]
user.SetProcessWindowStation.restype = w.BOOL
user.CloseWindowStation.argtypes = [w.HANDLE]
user.CloseWindowStation.restype = w.BOOL


def checked(ok):
    if not ok:
        raise c.WinError(c.get_last_error())
    return ok


def object_name(handle):
    name = c.create_unicode_buffer(1024)
    needed = w.DWORD()
    checked(user.GetUserObjectInformationW(handle, 2, name, c.sizeof(name), c.byref(needed)))
    return name.value


def desktop_state():
    desktop = checked(user.GetThreadDesktop(kernel.GetCurrentThreadId()))
    receiving_input = w.BOOL()
    needed = w.DWORD()
    checked(
        user.GetUserObjectInformationW(desktop, 6, c.byref(receiving_input), c.sizeof(receiving_input), c.byref(needed))
    )
    return {
        "desktop": object_name(desktop),
        "station": object_name(user.GetProcessWindowStation()),
        "receivingInput": bool(receiving_input.value),
    }


class Desktop:
    """Private desktop; never switch the user's input desktop or edit its ACL."""

    def __init__(self):
        original = checked(user.GetThreadDesktop(kernel.GetCurrentThreadId()))
        self.name = "PCMRP-Word-Proof-" + uuid.uuid4().hex
        station = object_name(checked(user.GetProcessWindowStation()))
        self.path = station + "\\" + self.name
        self.handle = checked(user.CreateDesktopW(self.name, None, None, 0, 0xC7, None))
        # CreateDesktop can assign the calling thread. Restore its borrowed
        # original desktop handle before returning; never close that handle.
        try:
            if checked(user.GetThreadDesktop(kernel.GetCurrentThreadId())) != original:
                checked(user.SetThreadDesktop(original))
            if checked(user.GetThreadDesktop(kernel.GetCurrentThreadId())) != original:
                raise RuntimeError("Supervisor thread desktop was not restored")
        except BaseException:
            self.close()
            raise

    def close(self):
        if self.handle:
            checked(user.CloseDesktop(self.handle))
            self.handle = None


class PrivateStation:
    """Standalone proof only: create isolated user objects, restore this process.

    Do not use this process-wide setup inside the multithreaded application.
    An unnamed create-only request never reuses an unknown window station and
    works without assuming administrator membership.
    """

    def __init__(self):
        original_station = checked(user.GetProcessWindowStation())
        original_desktop = checked(user.GetThreadDesktop(kernel.GetCurrentThreadId()))
        self.station_handle = None
        self.desktop_handle = None
        token = win32security.OpenProcessToken(win32api.GetCurrentProcess(), win32security.TOKEN_QUERY)
        errors = []
        try:
            groups = win32security.GetTokenInformation(token, win32security.TokenGroups)
        finally:
            token.Close()
        logon_sid = next(sid for sid, flags in groups if flags & 0xC0000000 == 0xC0000000)
        sid_text = win32security.ConvertSidToStringSid(logon_sid)
        descriptor = win32security.ConvertStringSecurityDescriptorToSecurityDescriptor(
            f"D:P(A;;GA;;;SY)(A;;GA;;;{sid_text})", 1
        )
        descriptor_bytes = c.create_string_buffer(bytes(descriptor))
        attributes = SecurityAttributes(c.sizeof(SecurityAttributes), c.cast(descriptor_bytes, c.c_void_p), False)
        try:
            self.station_handle = user.CreateWindowStationW(None, 1, 0x33F, c.byref(attributes))
            if not self.station_handle and c.get_last_error() == 183:
                # The generated logon name is already used. A unique named
                # create-only attempt may be denied to this token; never reuse
                # the existing station or change privileges to make it work.
                self.station_handle = user.CreateWindowStationW(
                    "PCMRP-Word-Proof-" + uuid.uuid4().hex, 1, 0x33F, c.byref(attributes)
                )
            checked(self.station_handle)
            checked(user.SetProcessWindowStation(self.station_handle))
            self.station = object_name(self.station_handle)
            self.name = "PCMRP-Word-Proof-" + uuid.uuid4().hex
            self.desktop_handle = checked(user.CreateDesktopW(self.name, None, None, 0, 0xC7, c.byref(attributes)))
            self.path = self.station + "\\" + self.name
        except BaseException as error:
            errors.append(error)
        finally:
            for restore, handle in (
                (user.SetProcessWindowStation, original_station),
                (user.SetThreadDesktop, original_desktop),
            ):
                try:
                    checked(restore(handle))
                except BaseException as error:
                    errors.append(error)
        if errors:
            try:
                self.close()
            except BaseException as error:
                errors.append(error)
            failure = IsolationSetupUnverified(self, errors)
            interruption = next((error for error in errors if not isinstance(error, Exception)), None)
            if interruption is not None:
                raise interruption from failure
            raise failure

    def close(self):
        errors = []
        for name, close in (("desktop_handle", user.CloseDesktop), ("station_handle", user.CloseWindowStation)):
            if handle := getattr(self, name):
                try:
                    checked(close(handle))
                    setattr(self, name, None)
                except BaseException as error:
                    errors.append(error)
        if errors:
            raise BaseExceptionGroup("Isolation handles could not all be closed", errors)


class IsolationSetupUnverified(RuntimeError):
    def __init__(self, resources, errors):
        super().__init__("Isolation setup failed; all eligible cleanup was attempted")
        self.resources = resources
        self.errors = errors


class Process:
    """Retained creation/open handles identify an exact process object."""

    def __init__(self, handle, pid, thread=None):
        self.handle = handle
        self.pid = pid
        self.thread = thread

    @property
    def creation(self):
        created, ended, kernel_time, user_time = (w.FILETIME() for _ in range(4))
        checked(
            kernel.GetProcessTimes(
                self.handle, c.byref(created), c.byref(ended), c.byref(kernel_time), c.byref(user_time)
            )
        )
        return (created.dwHighDateTime << 32) | created.dwLowDateTime

    @property
    def alive(self):
        status = kernel.WaitForSingleObject(self.handle, 0)
        if status == 0xFFFFFFFF:
            raise c.WinError(c.get_last_error())
        return status == 258

    def resume(self):
        if not self.thread or kernel.ResumeThread(self.thread) == 0xFFFFFFFF:
            raise c.WinError(c.get_last_error())

    @property
    def exit_code(self):
        value = w.DWORD()
        checked(kernel.GetExitCodeProcess(self.handle, c.byref(value)))
        return value.value

    @property
    def image_path(self):
        size = w.DWORD(32768)
        path = c.create_unicode_buffer(size.value)
        checked(kernel.QueryFullProcessImageNameW(self.handle, 0, path, c.byref(size)))
        return path.value

    def close(self):
        for key in ("thread", "handle"):
            handle = getattr(self, key)
            if handle:
                checked(kernel.CloseHandle(handle))
                setattr(self, key, None)

    @classmethod
    def observe(cls, pid):
        # Query + synchronize only: an observed PID never grants termination.
        handle = checked(kernel.OpenProcess(0x1000 | 0x100000, False, pid))
        return cls(handle, pid)


class CreationCleanupUnverified(RuntimeError):
    def __init__(self, process):
        super().__init__("Suspended creation cleanup could not be verified")
        self.process = process  # Keep the exact handles available for observation.


class Job:
    def __init__(self, name=None):
        self.handle = checked(kernel.CreateJobObjectW(None, name))
        try:
            if name and c.get_last_error() == 183:
                raise FileExistsError("An existing Job cannot be adopted")
            info = win32job.QueryInformationJobObject(self.handle, win32job.JobObjectExtendedLimitInformation)
            info["BasicLimitInformation"]["LimitFlags"] = win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            win32job.SetInformationJobObject(self.handle, win32job.JobObjectExtendedLimitInformation, info)
        except BaseException:
            self.close()
            raise

    def contains(self, process):
        member = w.BOOL()
        checked(kernel.IsProcessInJob(process.handle, int(self.handle), c.byref(member)))
        return bool(member.value)

    def process_ids(self, *, deadline):
        """Read a complete bounded snapshot without pywin32's unfilled tuple slots.

        b311 allocates NumberOfAssignedProcesses slots but fills only the
        returned count. Never expose those possible NULL objects to Python.
        PID observations still require held-handle membership/identity checks.
        """
        if not self.handle:
            raise RuntimeError("Cannot query a closed Job")
        capacity = 64
        for _ in range(8):
            if time.monotonic() >= deadline:
                raise TimeoutError("Job process list deadline expired")
            buffer = c.create_string_buffer(8 + c.sizeof(c.c_size_t) * capacity)
            ok = kernel.QueryInformationJobObject(self.handle, 3, buffer, c.sizeof(buffer), None)
            error = c.get_last_error() if not ok else 0
            if error not in (0, 234):  # ERROR_MORE_DATA requests a larger buffer.
                raise c.WinError(error)
            assigned, returned = (w.DWORD * 2).from_buffer(buffer)
            if assigned > 4096 or returned > capacity or returned > assigned:
                raise RuntimeError("Invalid or excessive Job process list counts")
            if time.monotonic() >= deadline:
                raise TimeoutError("Job process list deadline expired")
            if ok and assigned == returned:
                return tuple((c.c_size_t * returned).from_buffer(buffer, 8))
            capacity = min(4096, max(capacity * 2, assigned))
            time.sleep(min(0.001, max(0, deadline - time.monotonic())))
        raise RuntimeError("Could not obtain a complete process list within bounded retries")

    @staticmethod
    def verify_named_member(name, process):
        """Read-only membership check; opening a named Job grants no cleanup."""
        handle = checked(kernel.OpenJobObjectW(4, False, name))  # JOB_OBJECT_QUERY
        try:
            member = w.BOOL()
            checked(kernel.IsProcessInJob(process.handle, handle, c.byref(member)))
            if not member.value:
                raise RuntimeError("Helper is outside the supervisor's Job")
        finally:
            checked(kernel.CloseHandle(handle))

    @property
    def active(self):
        return win32job.QueryInformationJobObject(self.handle, win32job.JobObjectBasicAccountingInformation)[
            "ActiveProcesses"
        ]

    def terminate(self, processes, timeout=10):
        win32job.TerminateJobObject(self.handle, 71)
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if self.active == 0 and all(not process.alive for process in processes):
                return True
            time.sleep(0.02)
        return self.active == 0 and all(not process.alive for process in processes)

    def finalize(self, processes, timeout=10):
        """Attempt every owned cleanup and retain failures for a stage receipt."""
        result = {"cleanupVerified": False, "cleanupErrors": []}
        try:
            result["cleanupVerified"] = self.terminate(processes, timeout)
        except BaseException as error:
            result["cleanupErrors"].append("terminate: " + type(error).__name__)
        try:
            result["activeProcesses"] = self.active
        except BaseException as error:
            result["cleanupErrors"].append("query: " + type(error).__name__)
        try:
            self.close()
        except BaseException as error:
            result["cleanupErrors"].append("close Job: " + type(error).__name__)
        for process in processes:
            try:
                process.close()
            except BaseException as error:
                result["cleanupErrors"].append("close process: " + type(error).__name__)
        if result["cleanupErrors"]:
            result["cleanupVerified"] = False
        return result

    def close(self):
        if self.handle is not None:
            checked(kernel.CloseHandle(self.handle))
            self.handle = None


def create_suspended(argv, *, job=None, desktop=None, environment=None, cwd=None):
    """No child code runs before ownership is established.

    With job=None the caller must itself already be in the target Job; normal
    CreateProcess inheritance contains the child. No breakaway is requested.
    """
    startup = StartupInfoEx()
    startup.startup.cb = c.sizeof(StartupInfoEx) if job else c.sizeof(StartupInfo)
    startup.startup.flags = 1  # STARTF_USESHOWWINDOW
    startup.startup.show = 0  # SW_HIDE
    startup.startup.desktop = desktop
    flags = 0x4 | 0x08000000  # CREATE_SUSPENDED | CREATE_NO_WINDOW
    attributes = None
    initialized = False
    info = ProcessInfo()
    environment_block = None
    if environment is not None:
        if any(not key or "=" in key or "\0" in key or "\0" in value for key, value in environment.items()):
            raise ValueError("Invalid child environment")
        environment_block = c.create_unicode_buffer(
            "\0".join(f"{key}={value}" for key, value in sorted(environment.items(), key=lambda item: item[0].upper()))
            + "\0\0"
        )
        flags |= 0x00000400  # CREATE_UNICODE_ENVIRONMENT; only this child.
    try:
        if job:
            flags |= 0x00080000  # EXTENDED_STARTUPINFO_PRESENT
            size = c.c_size_t()
            kernel.InitializeProcThreadAttributeList(None, 1, 0, c.byref(size))
            if not size.value:
                raise c.WinError(c.get_last_error())
            attributes = c.create_string_buffer(size.value)
            checked(kernel.InitializeProcThreadAttributeList(attributes, 1, 0, c.byref(size)))
            initialized = True
            jobs = (w.HANDLE * 1)(int(job.handle))
            checked(kernel.UpdateProcThreadAttribute(attributes, 0, 0x0002000D, jobs, c.sizeof(jobs), None, None))
            startup.attributes = c.cast(attributes, c.c_void_p)
        command = c.create_unicode_buffer(subprocess.list2cmdline([str(item) for item in argv]))
        checked(
            kernel.CreateProcessW(
                str(argv[0]),
                command,
                None,
                None,
                False,
                flags,
                environment_block,
                str(cwd) if cwd is not None else None,
                c.byref(startup),
                c.byref(info),
            )
        )
        result = Process(info.process, info.pid, info.thread)
        try:
            if job and not job.contains(result):
                raise RuntimeError("Atomic Job membership was not established")
        except BaseException:
            # This exact creation handle remains authoritative even if the
            # expected atomic assignment could not be verified. Never resume.
            try:
                checked(kernel.TerminateProcess(result.handle, 72))
                if kernel.WaitForSingleObject(result.handle, 10000) != 0:
                    raise OSError("Owned process exit was not observed")
            except BaseException as cleanup_error:
                raise CreationCleanupUnverified(result) from cleanup_error
            result.close()
            raise
        return result
    finally:
        if initialized:
            kernel.DeleteProcThreadAttributeList(attributes)
