"""Fixed acquisition failure codes; never serialize exception text or URLs."""

import re

from .library_inventory import LibraryError

KINDS = frozenset(
    {
        "deadline",
        "transport",
        "tls",
        "metadata_http",
        "content_http",
        "download_http",
        "item_changed",
        "ancestry_changed",
        "origin",
        "content_length",
        "content_encoding",
        "response_limit",
        "content_unavailable",
        "pdf_invalid",
        "candidate_write",
    }
)


class AcquisitionError(LibraryError):
    def __init__(self, kind, *, http_status=None, item_sha256=None):
        if (
            type(kind) is not str
            or kind not in KINDS
            or (http_status is not None and (type(http_status) is not int or not 100 <= http_status <= 599))
            or (
                item_sha256 is not None
                and (not isinstance(item_sha256, str) or re.fullmatch(r"[a-f0-9]{64}", item_sha256) is None)
            )
        ):
            raise ValueError("Invalid library failure diagnostic")
        message = "Library download/acquisition failed: " + kind
        if kind == "content_length":
            message += " (incomplete or inconsistent length)"
        if http_status is not None:
            message += " HTTP " + str(http_status)
        super().__init__(message)
        self.kind, self.http_status, self.item_sha256 = kind, http_status, item_sha256

    def diagnostic(self):
        return {
            "kind": self.kind,
            **({"http_status": self.http_status} if self.http_status is not None else {}),
            **({"item_sha256": self.item_sha256} if self.item_sha256 is not None else {}),
        }


def failure_diagnostic(error):
    return error.diagnostic() if isinstance(error, AcquisitionError) else {"kind": "unclassified"}
