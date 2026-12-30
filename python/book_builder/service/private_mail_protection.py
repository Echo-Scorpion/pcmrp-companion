"""Windows DPAPI under the enrolled service account. No shared machine scope or plaintext fallback."""

import ctypes
import os
from ctypes import wintypes


class _Blob(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("data", ctypes.c_void_p)]


def _apply(value, binding, *, protect):
    if os.name != "nt" or not 1 <= len(value) <= 4096 or len(binding) != 64:
        raise ValueError("Private delivery protection unavailable")
    # System32 only. Neither the deployment nor request can name a library.
    crypto = ctypes.WinDLL("crypt32.dll", winmode=0x800)
    memory = ctypes.WinDLL("kernel32.dll", winmode=0x800)
    function = crypto.CryptProtectData if protect else crypto.CryptUnprotectData
    pointer = ctypes.POINTER(_Blob)
    function.argtypes = [pointer, ctypes.c_void_p, pointer, ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, pointer]
    function.restype = wintypes.BOOL
    free = memory.LocalFree
    free.argtypes = [ctypes.c_void_p]
    free.restype = ctypes.c_void_p
    data = ctypes.create_string_buffer(value)
    extra = ctypes.create_string_buffer(binding)
    source = _Blob(len(value), ctypes.addressof(data))
    entropy = _Blob(len(binding), ctypes.addressof(extra))
    result = _Blob()
    try:
        # CRYPTPROTECT_UI_FORBIDDEN. The service must never prompt on a desktop.
        if not function(ctypes.byref(source), None, ctypes.byref(entropy), None, None, 1, ctypes.byref(result)):
            raise ValueError("Private delivery protection unavailable")
        if not result.data or not 1 <= result.size <= 4096:
            raise ValueError("Invalid protected payload")
        return ctypes.string_at(result.data, result.size)
    finally:
        ctypes.memset(ctypes.addressof(data), 0, len(value))
        if result.data:
            ctypes.memset(result.data, 0, result.size)
            free(result.data)


def seal(code, binding):
    return _apply(code.encode("ascii"), binding, protect=True)


def open_code(value, binding):
    return _apply(value, binding, protect=False).decode("ascii")
