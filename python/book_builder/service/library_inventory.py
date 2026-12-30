"""Shared initial Graph inventory admission without network or file writes.

The caller owns bounded HTTP acquisition and stores captures privately. This
owner proves the page chain and selected metadata, not PDF bytes, service access
or a source cut. Migration probes and candidate generation use the same rules.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from urllib.parse import unquote, urlsplit


class LibraryError(ValueError):
    """Fixed library admission diagnostics contain no source configuration."""


MAX_BYTES = 64 * 1024 * 1024
MAX_PAGES = 100
MAX_ITEMS = 20000
LEGACY_SELECT = "id,name,size,file,folder,parentReference,eTag,deleted,root"
SELECT = LEGACY_SELECT + ",remoteItem"


def _text(value, limit=512):
    if not isinstance(value, str) or not value or len(value) > limit or any(ord(c) < 32 for c in value):
        raise LibraryError("Library metadata text is invalid")
    return value


def validate_delta_link(value, drive):
    """Admit only the enrolled drive's HTTPS delta continuation endpoint."""
    value = _text(value, 16384)
    try:
        url = urlsplit(value)
        valid = (
            url.scheme == "https"
            and url.netloc == "graph.microsoft.com"
            and not url.fragment
            and unquote(url.path) == f"/v1.0/drives/{drive}/root/delta"
            and bool(url.query)
        )
    except ValueError:
        valid = False
    if not valid:
        raise LibraryError("Library continuation is outside the selected delta endpoint")
    return value


def _component(value):
    _text(value, 255)
    if (
        value in {".", ".."}
        or value.endswith((" ", "."))
        or any(c in '<>:"/\\|?*' for c in value)
        or re.fullmatch(r"(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\..*)?", value, re.IGNORECASE)
    ):
        raise LibraryError("Selected library name cannot be retained safely on Windows")
    return value


def _json_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise LibraryError("Library capture has duplicate JSON keys")
        result[key] = value
    return result


def _capture(raw):
    if not isinstance(raw, bytes) or not raw or len(raw) > MAX_BYTES:
        raise LibraryError("Library capture byte bound exceeded")
    try:
        capture = json.loads(raw, object_pairs_hook=_json_object)
    except (UnicodeError, ValueError, RecursionError) as exc:
        raise LibraryError("Library capture JSON is invalid") from exc
    if not isinstance(capture, dict) or capture.get("schema") != "engineering-delta-capture-1":
        raise LibraryError("Library capture schema is unsupported")
    drive = _text(capture.get("driveId"))
    if not re.fullmatch(r"[A-Za-z0-9_!-]+", drive):
        raise LibraryError("Library drive identity is invalid")
    folder = _text(capture.get("folderId"))
    pages = capture.get("pages")
    if not isinstance(pages, list) or not 1 <= len(pages) <= MAX_PAGES:
        raise LibraryError("Library page bound exceeded")
    return capture, drive, folder, pages


def _items(pages, drive, allow_legacy_metadata):
    expected = f"https://graph.microsoft.com/v1.0/drives/{drive}/root/delta?$top=200&$select={SELECT}"
    legacy = f"https://graph.microsoft.com/v1.0/drives/{drive}/root/delta?$top=200&$select={LEGACY_SELECT}"
    if allow_legacy_metadata and isinstance(pages[0], dict) and pages[0].get("requestUrl") == legacy:
        expected = legacy
    seen, items, deleted = set(), {}, set()
    occurrences = 0
    for index, page in enumerate(pages):
        if not isinstance(page, dict) or page.get("requestUrl") != expected or expected in seen:
            raise LibraryError("Library page chain is incomplete or repeated")
        seen.add(expected)
        response = page.get("response")
        if not isinstance(response, dict) or not isinstance(response.get("value"), list):
            raise LibraryError("Library response is invalid")
        next_link = response.get("@odata.nextLink")
        delta_link = response.get("@odata.deltaLink")
        last = index == len(pages) - 1
        if (last and (next_link is not None or delta_link is None)) or (
            not last and (next_link is None or delta_link is not None)
        ):
            raise LibraryError("Library inventory requires every page and a terminal cursor")
        expected = validate_delta_link(delta_link if last else next_link, drive)
        if last and response.get("@microsoft.graph.hasMoreData", False) is not False:
            raise LibraryError("Library terminal page still reports more data")
        occurrences += len(response["value"])
        if occurrences > MAX_ITEMS:
            raise LibraryError("Library item bound exceeded")
        for item in response["value"]:
            if not isinstance(item, dict):
                raise LibraryError("Library item is invalid")
            key = _text(item.get("id"))
            if "deleted" in item:
                if not isinstance(item["deleted"], dict):
                    raise LibraryError("Library deletion facet is invalid")
                parent = item.get("parentReference")
                if parent is not None and (not isinstance(parent, dict) or parent.get("driveId", drive) != drive):
                    raise LibraryError("Library deletion contradicts the selected drive")
                items.pop(key, None)
                deleted.add(key)
            else:
                # Graph may repeat identities; only the last occurrence survives.
                items[key] = item
                deleted.discard(key)
    return items, deleted, expected, occurrences


def _topology(items, deleted, drive):
    roots, parents = [], {}
    for key, item in items.items():
        _text(item.get("name"), 255)
        parent = item.get("parentReference")
        if not isinstance(parent, dict) or parent.get("driveId") != drive:
            raise LibraryError("Library parent belongs to an unknown drive")
        if "root" in item:
            if (
                not isinstance(item["root"], dict)
                or not isinstance(item.get("folder"), dict)
                or parent.get("id") is not None
            ):
                raise LibraryError("Library root is invalid")
            roots.append(key)
            parents[key] = None
        else:
            parents[key] = _text(parent.get("id"))
        folder, file = item.get("folder"), item.get("file")
        if (folder is None) == (file is None) or not isinstance(folder if folder is not None else file, dict):
            raise LibraryError("Library item requires one file or folder facet")
        if "remoteItem" in item:
            raise LibraryError("Remote library shortcuts require separate admission")
    if len(roots) != 1:
        raise LibraryError("Library inventory requires one drive root")
    # Memoized ancestry keeps wide/deep inventories bounded. A deleted parent
    # excludes its descendants even when Graph omits individual child tombstones.
    chains = {roots[0]: ()}
    for key in items:
        trail, visiting, cursor = [], set(), key
        while cursor not in chains and cursor not in deleted:
            if cursor in visiting or len(trail) >= 128:
                raise LibraryError("Library parent chain is cyclic or too deep")
            if cursor not in items:
                raise LibraryError("Library inventory has an unresolved parent")
            visiting.add(cursor)
            trail.append(cursor)
            parent = parents[cursor]
            if parent in items and not isinstance(items[parent].get("folder"), dict):
                raise LibraryError("Library parent is not a folder")
            cursor = parent
        ancestry = None if cursor in deleted else chains[cursor]
        for child in reversed(trail):
            ancestry = None if ancestry is None else (*ancestry, parents[child])
            if ancestry is not None and len(ancestry) > 128:
                raise LibraryError("Library parent chain is too deep")
            chains[child] = ancestry
    return chains


def review_library_capture(raw: bytes, *, allow_legacy_metadata: bool = False) -> dict:
    """Return a source-bound PDF metadata manifest, never publication authority.

    Only a complete initial delta is admitted. Incremental merge and 410 recovery
    belong to the later refresh owner; passing a latest-only cursor is rejected.
    This function performs no I/O and does not trust reported page/item counts.
    Only the historical probe opts into metadata that omitted remoteItem;
    runtime candidate preparation requires that facet to detect shortcuts.
    """
    capture, drive, folder, pages = _capture(raw)
    items, deleted, terminal, occurrences = _items(pages, drive, allow_legacy_metadata)
    chains = _topology(items, deleted, drive)
    if folder not in items or not isinstance(items[folder].get("folder"), dict) or chains[folder] is None:
        raise LibraryError("Selected library folder is absent or deleted")
    files, paths = [], set()
    selected_files, encoded_bytes = 0, 0
    for key, item in items.items():
        chain = chains[key]
        if chain is None or folder not in chain:
            continue
        branch = (*chain[chain.index(folder) + 1 :], key)
        components = [_component(items[ancestor]["name"]) for ancestor in branch]
        path = "/".join(components)
        if len(path) > 4096:
            raise LibraryError("Selected library relative path is too long")
        normalized = unicodedata.normalize("NFC", path).casefold()
        if normalized in paths:
            raise LibraryError("Selected library has ambiguous Windows paths")
        paths.add(normalized)
        if not isinstance(item.get("file"), dict):
            continue
        selected_files += 1
        if not item["name"].lower().endswith(".pdf"):
            continue
        size = item.get("size")
        if type(size) is not int or size < 5 or size > 1024 * 1024 * 1024:
            raise LibraryError("Selected PDF size is invalid")
        entry = {"itemId": key, "relativePath": path, "bytes": size, "eTag": _text(item.get("eTag"), 2048)}
        encoded_bytes += len(json.dumps(entry, ensure_ascii=True).encode())
        if encoded_bytes > MAX_BYTES:
            raise LibraryError("Selected library manifest exceeds the byte bound")
        files.append(entry)
    files.sort(key=lambda file: file["relativePath"])
    encoded = json.dumps(files, sort_keys=True, ensure_ascii=True, separators=(",", ":")).encode()
    return {
        "schema": "engineering-library-inventory-1",
        "captureSha256": hashlib.sha256(raw).hexdigest(),
        "driveId": drive,
        "folderId": folder,
        "observedAtUtc": _text(capture.get("observedAtUtc"), 64),
        "completedAtUtc": _text(capture.get("completedAtUtc"), 64),
        "pageCount": len(pages),
        "itemOccurrenceCount": occurrences,
        "currentItemCount": len(items),
        "selectedFileCount": selected_files,
        "pdfCount": len(files),
        "pdfBytes": sum(file["bytes"] for file in files),
        "selectionSha256": hashlib.sha256(encoded).hexdigest(),
        "terminalCursor": terminal,
        "files": files,
        "inventoryComplete": True,
        "contentVerified": False,
        "publicationReady": False,
    }
