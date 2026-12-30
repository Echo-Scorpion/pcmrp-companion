"""Resolve a named Windows person on the service host, without creating OS accounts."""

import ctypes
import os
import struct
from ctypes import wintypes

from book_builder.bridge_assertions import valid_sid

from .store import StoreConflict


def qualified_account(value: str) -> bool:
    parts = value.split("\\")
    return (
        len(value) <= 256
        and len(parts) == 2
        and all(part and part == part.strip() and part not in {".", ".."} for part in parts)
        and not value.endswith("$")
        and all(c.isprintable() and c not in '/:@*?"<>|;' for c in value)
    )


def _lookup(function, first_args, outputs):
    # The Win32 size query returns capacities including terminating wide NULs.
    sizes = [wintypes.DWORD(0) for _ in outputs]
    use = wintypes.DWORD()
    if function(None, *first_args, None, ctypes.byref(sizes[0]), None, ctypes.byref(sizes[1]), ctypes.byref(use)):
        raise StoreConflict("Windows account lookup returned invalid sizes")
    code = ctypes.get_last_error()
    if code == 1332:  # ERROR_NONE_MAPPED
        return None
    if code != 122 or not all(0 < size.value <= maximum for size, (_, maximum) in zip(sizes, outputs, strict=True)):
        raise StoreConflict("Windows account lookup unavailable")
    buffers = [factory(size.value) for (factory, _), size in zip(outputs, sizes, strict=True)]
    if not function(
        None, *first_args, buffers[0], ctypes.byref(sizes[0]), buffers[1], ctypes.byref(sizes[1]), ctypes.byref(use)
    ):
        if ctypes.get_last_error() == 1332:
            return None
        raise StoreConflict("Windows account lookup unavailable")
    if use.value != 1:  # SidTypeUser; groups, domains, machines and aliases are not employees.
        return None
    return buffers


def name_for_sid(sid: str) -> str | None:
    if os.name != "nt" or not valid_sid(sid):
        return None
    fields = [int(field) for field in sid.split("-")[3:]]
    binary = ctypes.create_string_buffer(struct.pack("<BB6s5I", 1, 5, (5).to_bytes(6, "big"), *fields))
    api = ctypes.WinDLL("advapi32", use_last_error=True)
    found = _lookup(
        api.LookupAccountSidW, (binary,), ((ctypes.create_unicode_buffer, 1024), (ctypes.create_unicode_buffer, 1024))
    )
    if found:
        user, domain = found
        account = f"{domain.value}\\{user.value}"
        if qualified_account(account):
            return account
    return None


def resolve_person(account: str) -> tuple[str, str] | None:
    if os.name != "nt" or not qualified_account(account):
        return None
    api = ctypes.WinDLL("advapi32", use_last_error=True)
    found = _lookup(
        api.LookupAccountNameW,
        (ctypes.c_wchar_p(account),),
        ((ctypes.create_string_buffer, 68), (ctypes.create_unicode_buffer, 1024)),
    )
    if not found:
        return None
    binary, _ = found
    if len(binary.raw) != 28:
        return None
    revision, count, authority, *parts = struct.unpack("<BB6s5I", binary.raw)
    sid = "-".join(map(str, ("S", revision, int.from_bytes(authority, "big"), *parts)))
    if count != 5 or not valid_sid(sid) or parts[-1] < 1000:
        return None
    canonical = name_for_sid(sid)
    return (sid, canonical) if canonical else None
