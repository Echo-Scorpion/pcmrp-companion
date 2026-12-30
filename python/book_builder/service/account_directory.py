"""Read employee choices from the Companion host's Windows account directory."""

import ctypes
import os
from contextlib import contextmanager
from ctypes import wintypes
from dataclasses import dataclass

from pcmrp.search import SearchQuery

from . import windows_accounts
from .store import StoreConflict


# NetUserEnum supports USER_INFO_20, which has flags, the username, full name
# and RID. There are no password fields in this information level.
class _UserInfo20(ctypes.Structure):
    _fields_ = (
        ("name", wintypes.LPWSTR),
        ("full_name", wintypes.LPWSTR),
        ("comment", wintypes.LPWSTR),
        ("flags", wintypes.DWORD),
        ("rid", wintypes.DWORD),
    )


@dataclass(frozen=True)
class _Account:
    name: str
    display: str | None
    flags: int
    rid: int


@dataclass(frozen=True)
class AccountChoice:
    sid: str
    account_name: str
    display_name: str | None


def _host():
    if os.name != "nt":
        raise StoreConflict("Windows employee directory is unavailable")
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    size = wintypes.DWORD(16)  # MAX_COMPUTERNAME_LENGTH + NUL
    name = ctypes.create_unicode_buffer(size.value)
    if not kernel.GetComputerNameW(name, ctypes.byref(size)):
        raise StoreConflict("Windows computer name is unavailable")
    return name.value


@contextmanager
def _buffer(free):
    pointer = ctypes.c_void_p()
    try:
        yield pointer
    finally:
        if pointer.value:
            free(pointer)


def _netapi():
    return ctypes.WinDLL("netapi32", use_last_error=True)


def _raw_user(row):
    return _Account(row.name or "", row.full_name or None, row.flags, row.rid)


def _local_accounts():
    net = _netapi()
    with _buffer(net.DsRoleFreeMemory) as role:
        if net.DsRoleGetPrimaryDomainInformation(None, 1, ctypes.byref(role)) or not role:
            raise StoreConflict("Windows machine role is unavailable")
        if ctypes.cast(role, ctypes.POINTER(wintypes.DWORD))[0] in (4, 5):
            # A DC's local account database IS the domain. Require an exact
            # qualified lookup there instead of enumerating the domain.
            return []
    resume = wintypes.DWORD(0)
    accounts = []
    while True:
        count, total = wintypes.DWORD(), wintypes.DWORD()
        prior = resume.value
        with _buffer(net.NetApiBufferFree) as buffer:
            status = net.NetUserEnum(
                None, 20, 2, ctypes.byref(buffer), 65536, ctypes.byref(count), ctypes.byref(total), ctypes.byref(resume)
            )
            if status not in (0, 234) or (count.value and not buffer):
                raise StoreConflict("Local Windows account directory is unavailable")
            rows = ctypes.cast(buffer, ctypes.POINTER(_UserInfo20))
            accounts.extend(_raw_user(rows[i]) for i in range(count.value))
        if status == 0:
            return accounts
        if resume.value == prior or not count.value:
            raise StoreConflict("Local Windows account directory did not advance")


def _exact_account(host, qualified):
    resolved = windows_accounts.resolve_person(qualified)
    if not resolved:
        return None
    sid, canonical = resolved
    domain, user = canonical.split("\\", 1)
    net = _netapi()
    with _buffer(net.NetApiBufferFree) as dc:
        server = None
        if domain.casefold() != host.casefold():
            # Use only the canonical authority returned by the local Windows
            # account lookup, and ask Windows for a *trusted* domain's DC.
            status = net.NetGetAnyDCName(None, ctypes.c_wchar_p(domain), ctypes.byref(dc))
            if status in (1355, 2453):  # not a trusted domain, or no DC
                return None
            if status or not dc:
                raise StoreConflict("Windows domain account information is unavailable")
            server = ctypes.cast(dc, ctypes.c_wchar_p)
        with _buffer(net.NetApiBufferFree) as record:
            status = net.NetUserGetInfo(server, ctypes.c_wchar_p(user), 20, ctypes.byref(record))
            if status == 2221:  # NERR_UserNotFound
                return None
            if status or not record:
                raise StoreConflict("Windows employee information is unavailable")
            row = _raw_user(ctypes.cast(record, ctypes.POINTER(_UserInfo20)).contents)
    return _choice(row, domain, (sid, canonical))


def _eligible(row, authority):
    return (
        row.rid >= 1000
        and row.flags & 0x200  # UF_NORMAL_ACCOUNT
        and not row.flags & (0x2 | 0x10 | 0x800 | 0x1000 | 0x2000)  # disabled, locked, trust or machine
        and windows_accounts.qualified_account(authority + "\\" + row.name)
    )


def _choice(row, authority, resolved):
    if not _eligible(row, authority) or not resolved:
        return None
    sid, name = resolved
    # An account could have changed or been reissued between enumeration and
    # lookup. Match both the Windows RID and canonical account name.
    if not sid.endswith("-" + str(row.rid)) or name.casefold() != (authority + "\\" + row.name).casefold():
        return None
    display = (row.display or "").strip()
    return AccountChoice(sid, name, display if display and len(display) <= 256 and display.isprintable() else None)


def eligible_selection(name):
    choice = _exact_account(_host(), name)
    return (choice.sid, choice.account_name) if choice else None


def employee_display_name(sid, qualified_name):
    """Best-effort display name for the same immutable identity; never adopt a reissued username."""
    try:
        choice = _exact_account(_host(), qualified_name)
    except (StoreConflict, OSError):
        return None
    return choice.display_name if choice and choice.sid == sid else None


def search_people(query, enrolled, limit):
    host = _host()
    needle = query.casefold()
    if "\\" in query and not needle.startswith(host.casefold() + "\\"):
        # Never send a user-specified network address to NetUserEnum or
        # NetUserGetInfo. Only an exact, locally resolved personal account can
        # trigger a single-account lookup against its confirmed domain.
        choice = _exact_account(host, query) if windows_accounts.qualified_account(query) else None
        return host, [choice] if choice and choice.sid not in enrolled else []
    if "\\" in needle:
        needle = needle.split("\\", 1)[1]
    matcher = SearchQuery(needle)
    candidates = []
    for row in _local_accounts():
        user = row.name.casefold()
        display = (row.display or "").casefold()
        if _eligible(row, host) and matcher.matches(row.name, row.display):
            rank = 0 if needle == user else 1 if user.startswith(needle) or display.startswith(needle) else 2
            candidates.append((rank, user, row.rid, row))
    result = []
    for _, _, _, row in sorted(candidates, key=lambda c: c[:3]):
        choice = _choice(row, host, windows_accounts.resolve_person(host + "\\" + row.name))
        if choice and choice.sid not in enrolled:
            result.append(choice)
            if len(result) == limit:
                break
    return host, result
