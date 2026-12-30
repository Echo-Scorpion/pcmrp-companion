"""Windows filename notifications. Always arm before checking the expected file.

A signal may cover multiple changes, including unrelated or pending files.
Callers must recheck the exact name and verify the message after every wake.
"""

import ctypes
from contextlib import contextmanager
from ctypes import wintypes


@contextmanager
def directory_changes(directory):
    """Sleep until a filename changes without polling the idle service disk."""
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    first = kernel.FindFirstChangeNotificationW
    first.argtypes = [wintypes.LPCWSTR, wintypes.BOOL, wintypes.DWORD]
    first.restype = wintypes.HANDLE
    handle = first(str(directory), False, 1)  # FILE_NOTIFY_CHANGE_FILE_NAME
    if handle == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    wait = kernel.WaitForSingleObject
    wait.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    wait.restype = wintypes.DWORD
    rearm = kernel.FindNextChangeNotification
    rearm.argtypes = [wintypes.HANDLE]
    close = kernel.FindCloseChangeNotification
    close.argtypes = [wintypes.HANDLE]

    def next_change(timeout_ms=0xFFFFFFFF):
        outcome = wait(handle, timeout_ms)
        if outcome == 258:  # WAIT_TIMEOUT leaves the notification armed.
            return False
        if outcome != 0 or not rearm(handle):
            raise ctypes.WinError(ctypes.get_last_error())
        return True

    try:
        yield next_change
    finally:
        close(handle)
