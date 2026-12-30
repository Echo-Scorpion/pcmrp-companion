"""Path and filename helpers for filesystem-safe output artifacts."""

import os
import re

_WINDOWS_INVALID_PATH_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1F]')
_WINDOWS_RESERVED_NAMES = {
    "CON",
    "PRN",
    "AUX",
    "NUL",
    "COM1",
    "COM2",
    "COM3",
    "COM4",
    "COM5",
    "COM6",
    "COM7",
    "COM8",
    "COM9",
    "LPT1",
    "LPT2",
    "LPT3",
    "LPT4",
    "LPT5",
    "LPT6",
    "LPT7",
    "LPT8",
    "LPT9",
}


def sanitize_path_component(name: str, fallback: str = "run") -> str:
    """Return a Windows-safe single path component.

    Replaces invalid characters, strips trailing spaces/dots, and avoids reserved
    DOS device names.
    """
    sanitized = _WINDOWS_INVALID_PATH_CHARS.sub("_", str(name))
    sanitized = sanitized.strip().rstrip(". ")

    if not sanitized or sanitized in {".", ".."}:
        return fallback

    stem = sanitized.split(".")[0].upper()
    if stem in _WINDOWS_RESERVED_NAMES:
        sanitized = f"_{sanitized}"

    return sanitized


def compress_serials(serial_numbers: list[str], *, separator: str = ", ", empty: str = "Unknown") -> str:
    """Compress serial numbers into a short display string.

    Examples:
        Single: "UTLN34088"
        Contiguous range: "UTLN34044-6" (34044 through 34046)
        Non-contiguous: "UTLN34044, UTLN34050"
    """
    if not serial_numbers:
        return empty
    if len(serial_numbers) == 1:
        return serial_numbers[0]

    prefix = os.path.commonprefix(serial_numbers)

    suffixes = []
    for sn in serial_numbers:
        suffix_str = sn[len(prefix) :]
        if not suffix_str or not suffix_str.isdigit():
            return separator.join(serial_numbers)
        suffixes.append(int(suffix_str))

    sorted_suffixes = sorted(suffixes)
    is_contiguous = all(sorted_suffixes[i] == sorted_suffixes[i - 1] + 1 for i in range(1, len(sorted_suffixes)))

    if not is_contiguous:
        return separator.join(serial_numbers)

    sorted_parts = sorted(serial_numbers, key=lambda p: int(p[len(prefix) :]))
    first = sorted_parts[0]
    last = sorted_parts[-1]

    common_len = 0
    for i in range(min(len(first), len(last))):
        if first[i] == last[i]:
            common_len += 1
        else:
            break
    diff_suffix = last[common_len:]

    return f"{first}-{diff_suffix}"
