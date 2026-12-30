"""Attach through an HWND belonging to a retained, owned Word process only."""

import ctypes as c
import time
import uuid
from ctypes import wintypes as w

import pythoncom
import win32com.client
import win32gui
import win32process
from owned_process import kernel, user

ENUM_CALLBACK = c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
user.EnumDesktopWindows.argtypes = [w.HANDLE, ENUM_CALLBACK, w.LPARAM]
user.EnumDesktopWindows.restype = w.BOOL
user.EnumChildWindows.argtypes = [w.HWND, ENUM_CALLBACK, w.LPARAM]
user.EnumChildWindows.restype = w.BOOL


def desktop_windows():
    handles = []

    @ENUM_CALLBACK
    def collect(hwnd, _context):
        handles.append(hwnd)
        return True

    desktop = user.GetThreadDesktop(kernel.GetCurrentThreadId())
    c.set_last_error(0)
    result = user.EnumDesktopWindows(desktop, collect, 0)
    if not result and (error := c.get_last_error()):
        raise c.WinError(error)
    return handles


def window_pid(hwnd):
    return win32process.GetWindowThreadProcessId(int(hwnd) & 0xFFFFFFFF)[1]


def require_owned_window(hwnd, process):
    if not process.alive or window_pid(hwnd) != process.pid:
        raise RuntimeError("Window does not belong to the retained Word process")


def find_document_window(process, deadline, progress=None):
    next_progress = time.monotonic() + 5
    while process.alive and time.monotonic() < deadline:
        matches = []
        classes = []

        @ENUM_CALLBACK
        def collect(hwnd, _context, found=matches):
            found.append(hwnd)
            return True

        for hwnd in desktop_windows():
            if window_pid(hwnd) == process.pid:
                classes.append(win32gui.GetClassName(hwnd))
                user.EnumChildWindows(hwnd, collect, 0)
        for hwnd in matches:
            if window_pid(hwnd) == process.pid and win32gui.GetClassName(hwnd) == "_WwG":
                return hwnd
        if progress is not None and time.monotonic() >= next_progress:
            progress(classes[:32])
            next_progress = time.monotonic() + 10
        time.sleep(0.05)
    raise TimeoutError("Owned Word document window did not become available")


def attach_owned_window(hwnd, process):
    require_owned_window(hwnd, process)
    oleacc = c.WinDLL("oleacc", use_last_error=True)
    interface_id = (c.c_ubyte * 16).from_buffer_copy(uuid.UUID(str(pythoncom.IID_IDispatch)).bytes_le)
    pointer = c.c_void_p()
    function = oleacc.AccessibleObjectFromWindow
    function.argtypes = [w.HWND, w.DWORD, c.c_void_p, c.POINTER(c.c_void_p)]
    function.restype = c.c_long
    result = function(hwnd, 0xFFFFFFF0, c.byref(interface_id), c.byref(pointer))
    if result < 0 or not pointer.value:
        raise OSError(result, "Owned-window native object attachment failed")
    try:
        # pywin32 ObjectFromAddress obtains its own QueryInterface reference.
        dispatch = pythoncom.ObjectFromAddress(pointer.value, pythoncom.IID_IDispatch)
    finally:
        vtable = c.cast(pointer, c.POINTER(c.POINTER(c.c_void_p))).contents
        release = c.WINFUNCTYPE(w.ULONG, c.c_void_p)(vtable[2])
        release(pointer)
    window = win32com.client.Dispatch(dispatch)
    require_owned_window(window.Hwnd, process)
    application = window.Application
    count = application.Windows.Count
    if count < 1 or count > 8:
        raise RuntimeError("Unexpected owned Word bootstrap window count")
    for index in range(1, count + 1):
        require_owned_window(application.Windows.Item(index).Hwnd, process)
    return window, application
