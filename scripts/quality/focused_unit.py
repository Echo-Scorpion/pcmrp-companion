"""Run the opt-in Windows unit group inside one private, bounded job.

The normal validator owns the handle and can never join this job. A short-lived
Python child joins before it starts Node. No test worker can start on a failed
assignment. The job closes with the validator, including on interruption.
"""

from __future__ import annotations

import ctypes as c
from ctypes import wintypes as w
import os
import subprocess
import sys

_MIB = 1024**2
_LIMIT = 576 * _MIB
_EXTENDED_LIMITS = 9  # JobObjectExtendedLimitInformation
_JOB_MEMORY = 0x200
_CLOSE_WITH_OWNER = 0x2000


class _Basic(c.Structure):
    _fields_ = [
        ("process_time", c.c_longlong),
        ("job_time", c.c_longlong),
        ("flags", w.DWORD),
        ("min_working_set", c.c_size_t),
        ("max_working_set", c.c_size_t),
        ("processes", w.DWORD),
        ("affinity", c.c_size_t),
        ("priority", w.DWORD),
        ("schedule", w.DWORD),
    ]


class _Limits(c.Structure):
    _fields_ = [
        ("basic", _Basic),
        ("io", c.c_uint64 * 6),
        ("process_memory", c.c_size_t),
        ("job_memory", c.c_size_t),
        ("peak_process", c.c_size_t),
        ("peak_job", c.c_size_t),
    ]


def _function(name, result, *parameters):
    function = getattr(c.WinDLL("kernel32", use_last_error=True), name)
    function.argtypes = parameters
    function.restype = result
    return function


def _check(ok):
    if not ok:
        raise c.WinError(c.get_last_error())


def _close(handle):
    _check(_function("CloseHandle", w.BOOL, w.HANDLE)(handle))


def _read(handle):
    query = _function(
        "QueryInformationJobObject",
        w.BOOL,
        w.HANDLE,
        c.c_int,
        c.c_void_p,
        w.DWORD,
        c.c_void_p,
    )
    limits = _Limits()
    _check(query(handle, _EXTENDED_LIMITS, c.byref(limits), c.sizeof(limits), None))
    if (
        limits.job_memory != _LIMIT
        or limits.basic.flags != _JOB_MEMORY | _CLOSE_WITH_OWNER
    ):
        raise OSError("Cannot confirm the focused unit job limits")
    return limits


def _worker(handle, command):
    # Only this helper inherits the handle. Descendants inherit membership,
    # never ownership of the job.
    try:
        _read(handle)
        assign = _function("AssignProcessToJobObject", w.BOOL, w.HANDLE, w.HANDLE)
        current = _function("GetCurrentProcess", w.HANDLE)
        _check(assign(handle, current()))
    finally:
        _close(handle)
    return subprocess.call(command, close_fds=True, stdin=subprocess.DEVNULL)


def _line(line):
    # Node writes UTF-8. A redirected Windows log can use an older code page.
    encoding = sys.stdout.encoding or "utf-8"
    print(
        line.encode(encoding, "backslashreplace").decode(encoding), end="", flush=True
    )


def run(command, *, cwd, env, flags):
    if os.name != "nt":
        raise ValueError("Focused unit checks require a Windows job")
    create = _function("CreateJobObjectW", w.HANDLE, c.c_void_p, w.LPCWSTR)
    configure = _function(
        "SetInformationJobObject", w.BOOL, w.HANDLE, c.c_int, c.c_void_p, w.DWORD
    )
    handle = create(None, None)
    _check(handle)
    try:
        limits = _Limits()
        limits.basic.flags = _JOB_MEMORY | _CLOSE_WITH_OWNER
        limits.job_memory = _LIMIT
        _check(configure(handle, _EXTENDED_LIMITS, c.byref(limits), c.sizeof(limits)))
        _read(handle)
        # The validator is single-threaded. Limit inheritance to this Popen.
        startup = subprocess.STARTUPINFO(lpAttributeList={"handle_list": [handle]})
        os.set_handle_inheritable(handle, True)
        try:
            child = subprocess.Popen(
                [
                    sys.executable,
                    "-I",
                    "-S",
                    "-B",
                    os.path.abspath(__file__),
                    str(handle),
                    *command,
                ],
                cwd=cwd,
                env=env,
                startupinfo=startup,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                encoding="utf-8",
                errors="replace",
                close_fds=True,
                creationflags=flags | subprocess.CREATE_NO_WINDOW,
            )
        finally:
            os.set_handle_inheritable(handle, False)
        with child:
            # Keep Vitest diagnostics visible without buffering a complete run.
            for line in child.stdout:
                _line(line)
            code = child.wait()
        peak = _read(handle).peak_job
        print(
            f"Focused Windows job peak {peak / _MIB:.1f} MiB of {_LIMIT // _MIB} MiB.",
            flush=True,
        )
        if not peak or peak > _LIMIT:
            raise OSError("Cannot verify the focused unit job peak")
        # Reserve 75 for preflight refusal. A started test failure is a failure.
        return 1 if code == 75 else code
    finally:
        _close(handle)


if __name__ == "__main__":
    raise SystemExit(_worker(int(sys.argv[1]), sys.argv[2:]))
