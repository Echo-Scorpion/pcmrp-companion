"""Bounded read-only Graph acquisition inside an externally owned worker.

The host supplies its enrolled application token provider and a hard process
deadline. No credentials, source URLs or HTTP bodies are logged or persisted.
There are no redirects with credentials, source writes or automatic retries.
"""

import json
import re
import ssl
import time
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import PurePosixPath
from urllib.error import HTTPError
from urllib.parse import quote, urlsplit
from urllib.request import Request

from book_builder.pilot.enrollment_files import unique_object

from .library_diagnostics import AcquisitionError
from .library_http import DeadlineStream, LibraryHttpsClient, bounded_response_bytes
from .library_inventory import (
    MAX_BYTES,
    MAX_ITEMS,
    MAX_PAGES,
    SELECT,
    LibraryError,
    review_library_capture,
    validate_delta_link,
)
from .library_resources import LibraryFile, LibraryResource

MAX_RESPONSE_BYTES = 2 * 1024 * 1024


class GraphLibraryReader:
    """One complete acquisition, restricted to one protected resource binding."""

    def __init__(self, resource: LibraryResource, download_host: str, token, *, deadline_seconds: int = 900):
        if (
            not isinstance(resource, LibraryResource)
            or not isinstance(download_host, str)
            or re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.sharepoint\.com", download_host) is None
            or type(deadline_seconds) is not int
            or not 1 <= deadline_seconds <= 1800
            or not callable(token)
        ):
            raise LibraryError("Invalid library acquisition enrollment")
        self.resource, self._download_host, self._token = resource, download_host, token
        self._deadline = time.monotonic() + deadline_seconds
        self._started = False
        self._selection = {}
        # No user proxy/cookies/authentication state. Each credential domain has
        # its own direct TLS opener; Graph credentials are request-local.
        self._graph = LibraryHttpsClient("graph.microsoft.com", authorization=True)
        self._downloads = LibraryHttpsClient(download_host)

    def close(self):
        self._graph.close()
        self._downloads.close()

    def _remaining(self):
        remaining = self._deadline - time.monotonic()
        if remaining <= 0:
            raise AcquisitionError("deadline")
        return min(30.0, remaining)

    @contextmanager
    def _response(self, url, *, graph):
        try:
            parsed = urlsplit(url)
            host = "graph.microsoft.com" if graph else self._download_host
            if (
                parsed.scheme != "https"
                or parsed.netloc != host
                or not parsed.path.startswith("/")
                or parsed.fragment
                or len(url) > 16384
                or any(ord(char) < 32 for char in url)
            ):
                raise AcquisitionError("origin")
            headers = {"Accept-Encoding": "identity"}
            if graph:
                token = self._token()
                if not isinstance(token, str) or not 1 <= len(token) <= 32768 or any(char.isspace() for char in token):
                    raise LibraryError("Library application token is invalid")
                headers["Authorization"] = "Bearer " + token
            request = Request(url, headers=headers, method="GET")
            opener = self._graph if graph else self._downloads
            try:
                response = opener.open(request, timeout=self._remaining())
            except HTTPError as error:
                response = error
            with response as opened:
                self._remaining()
                yield opened
        except LibraryError:
            raise
        except ssl.SSLError:
            raise AcquisitionError("tls") from None
        except Exception:
            # Provider/HTTP exception text can include a bearer URL or token.
            raise AcquisitionError("transport") from None

    def _json(self, url):
        with self._response(url, graph=True) as response:
            if response.status != 200:
                raise AcquisitionError("metadata_http", http_status=response.status)
            data = bounded_response_bytes(response, MAX_RESPONSE_BYTES, self._remaining)
            try:
                value = json.loads(data, object_pairs_hook=unique_object)
            except (ValueError, UnicodeError, RecursionError):
                raise LibraryError("Library metadata JSON is invalid") from None
            if not isinstance(value, dict):
                raise LibraryError("Library metadata is not an object")
            return value, len(data)

    def capture(self) -> bytes:
        """Read every initial delta page once; never accept a partial inventory."""
        if self._started:
            raise LibraryError("Library reader already has an acquisition attempt")
        self._started = True
        observed = datetime.now(UTC).isoformat()
        url = f"https://graph.microsoft.com/v1.0/drives/{self.resource.drive_id}/root/delta?$top=200&$select={SELECT}"
        pages, seen = [], set()
        total_bytes, total_items = 0, 0
        while True:
            validate_delta_link(url, self.resource.drive_id)
            if url in seen or len(pages) >= MAX_PAGES:
                raise LibraryError("Library page bound or repeated continuation")
            seen.add(url)
            response, length = self._json(url)
            items = response.get("value")
            if not isinstance(items, list):
                raise LibraryError("Library page requires an item array")
            total_bytes += length
            total_items += len(items)
            if total_bytes > MAX_BYTES or total_items > MAX_ITEMS:
                raise LibraryError("Library inventory exceeds acquisition bounds")
            pages.append({"requestUrl": url, "response": response})
            next_url, terminal = response.get("@odata.nextLink"), response.get("@odata.deltaLink")
            if (next_url is None) == (terminal is None):
                raise LibraryError("Library page requires one continuation")
            if terminal is not None:
                break
            url = next_url
        raw = json.dumps(
            {
                "schema": "engineering-delta-capture-1",
                "driveId": self.resource.drive_id,
                "folderId": self.resource.folder_id,
                "observedAtUtc": observed,
                "completedAtUtc": datetime.now(UTC).isoformat(),
                "pages": pages,
            },
            separators=(",", ":"),
        ).encode()
        reviewed = review_library_capture(raw)
        self._selection = {
            entry["itemId"]: LibraryFile(entry["itemId"], entry["relativePath"], entry["bytes"], entry["eTag"])
            for entry in reviewed["files"]
        }
        return raw

    def _item_url(self, item_id):
        return f"https://graph.microsoft.com/v1.0/drives/{self.resource.drive_id}/items/{quote(item_id, safe='')}"

    def _verify(self, selected):
        item, _ = self._json(self._item_url(selected.item_id) + "?$select=" + SELECT)
        if (
            item.get("id") != selected.item_id
            or item.get("eTag") != selected.e_tag
            or type(item.get("size")) is not int
            or item["size"] != selected.byte_length
            or not isinstance(item.get("file"), dict)
            or item.get("folder") is not None
            or item.get("deleted") is not None
            or item.get("remoteItem") is not None
        ):
            raise AcquisitionError("item_changed")
        components = PurePosixPath(selected.relative_path).parts
        seen, chain = set(), []
        for expected_name in reversed(components):
            key, parent = item.get("id"), item.get("parentReference")
            if (
                not isinstance(key, str)
                or not 1 <= len(key) <= 512
                or key in seen
                or item.get("name") != expected_name
                or not isinstance(parent, dict)
                or parent.get("driveId") != self.resource.drive_id
                or not isinstance(parent.get("id"), str)
                or not 1 <= len(parent["id"]) <= 512
            ):
                raise AcquisitionError("ancestry_changed")
            seen.add(key)
            chain.append((key, parent["id"]))
            if parent["id"] == self.resource.folder_id:
                if len(chain) != len(components):
                    raise AcquisitionError("ancestry_changed")
                return tuple(chain)
            ancestor_id = parent["id"]
            item, _ = self._json(self._item_url(ancestor_id) + "?$select=" + SELECT)
            if (
                item.get("id") != ancestor_id
                or not isinstance(item.get("folder"), dict)
                or item.get("deleted") is not None
                or item.get("remoteItem") is not None
            ):
                raise AcquisitionError("ancestry_changed")
        raise AcquisitionError("ancestry_changed")

    @contextmanager
    def download(self, selected: LibraryFile):
        """Verify selected item/ancestry on both sides of an unauthenticated GET."""
        if self._selection.get(selected.item_id) != selected:
            raise LibraryError("Library drawing was not selected by this acquisition")
        before = self._verify(selected)
        with self._response(self._item_url(selected.item_id) + "/content", graph=True) as response:
            if response.status != 302:
                raise AcquisitionError("content_http", http_status=response.status)
            url = response.headers.get("Location")
            if not isinstance(url, str):
                raise LibraryError("Library content requires a download location")
        with self._response(url, graph=False) as response:
            if response.status != 200:
                raise AcquisitionError("download_http", http_status=response.status)
            if response.headers.get("Content-Encoding", "identity").lower() != "identity":
                raise AcquisitionError("content_encoding")
            length = response.headers.get("Content-Length")
            if length is not None and length != str(selected.byte_length):
                raise AcquisitionError("content_length")
            yield DeadlineStream(response, self._remaining)
        if self._verify(selected) != before:
            raise AcquisitionError("ancestry_changed")
