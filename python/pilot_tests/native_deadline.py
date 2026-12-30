"""Enroll a finite app deadline for temporary native-supervisor fixtures."""

import ctypes
from uuid import uuid4


def write_service_deadline(root):
    uptime = ctypes.WinDLL("kernel32", use_last_error=True).GetTickCount64
    uptime.argtypes = []
    uptime.restype = ctypes.c_ulonglong
    instance = (root / "backend/instance.id").read_text(encoding="ascii")
    boot = (root / "runtime/boot.id").read_text(encoding="ascii")
    (root / "runtime/deadline.txt").write_text(
        f"pilot-app-deadline-1\n{instance}\n{boot}\n{uuid4().hex}\n{uptime() + 1800000}",
        encoding="ascii",
        newline="\n",
    )
