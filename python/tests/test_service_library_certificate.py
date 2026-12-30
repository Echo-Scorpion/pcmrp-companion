"""Signing rejects unsafe enrollment or inputs before any Windows key access."""

import pytest

from book_builder.service import library_certificate
from book_builder.service.library_certificate import MachineCertificateSigner
from book_builder.service.library_inventory import LibraryError


@pytest.mark.parametrize(
    "thumbprint,pin",
    [
        ("a" * 40, "b" * 64),
        ("A" * 39, "b" * 64),
        ("A" * 40, "B" * 64),
        (None, "b" * 64),
        ("A" * 40, "not-a-hash"),
    ],
)
def test_bad_certificate_enrollment_is_refused(thumbprint, pin):
    with pytest.raises(LibraryError):
        MachineCertificateSigner(thumbprint, pin)


@pytest.mark.parametrize("message", [b"", b"x" * 4097, "text"], ids=["empty", "oversized", "not-bytes"])
def test_bad_message_never_loads_key_api(message, monkeypatch):
    monkeypatch.setattr(library_certificate, "_api", lambda: pytest.fail("must not open a key"))
    with pytest.raises(LibraryError):
        MachineCertificateSigner("A" * 40, "b" * 64)(message)


def test_non_windows_signing_fails_explicitly(monkeypatch):
    monkeypatch.setattr(library_certificate.sys, "platform", "not-windows")
    with pytest.raises(LibraryError):
        MachineCertificateSigner("A" * 40, "b" * 64)(b"test")


def test_native_error_diagnostic_is_fixed(monkeypatch):
    def unavailable():
        raise OSError("private provider configuration")

    monkeypatch.setattr(library_certificate.sys, "platform", "win32")
    monkeypatch.setattr(library_certificate, "_api", unavailable)
    with pytest.raises(LibraryError) as failure:
        MachineCertificateSigner("A" * 40, "b" * 64)(b"test")
    assert str(failure.value) == "Library certificate signing failed"
    assert failure.value.__suppress_context__
