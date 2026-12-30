"""Sign with an enrolled non-exportable Windows machine certificate, silently.

No key creation, export, enrollment repair or permission changes occur here.
The protected host owns the certificate binding and service-key ACL.
"""

import ctypes
import hashlib
import re
import sys
from ctypes import wintypes
from dataclasses import dataclass
from datetime import UTC, datetime

from cryptography import x509
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from .library_inventory import LibraryError

_MACHINE_STORE = 0x00020000
_READ_EXISTING = 0x0000C000
_ACQUIRE_FLAGS = 0x0004004C  # ONLY_NCRYPT | SILENT | NO_HEALING | COMPARE_KEY
_SIGN_FLAGS = 0x48  # NCRYPT_PAD_PSS_FLAG | NCRYPT_SILENT_FLAG


class _Blob(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("data", ctypes.POINTER(wintypes.BYTE))]


class _Certificate(ctypes.Structure):
    _fields_ = [
        ("encoding", wintypes.DWORD),
        ("encoded", ctypes.POINTER(wintypes.BYTE)),
        ("size", wintypes.DWORD),
        ("info", ctypes.c_void_p),
        ("store", wintypes.HANDLE),
    ]


class _Pss(ctypes.Structure):
    _fields_ = [("algorithm", wintypes.LPCWSTR), ("salt_bytes", wintypes.DWORD)]


def _api():
    # Resolve only system DLLs, never a worker-current-directory substitute.
    crypto = ctypes.WinDLL("crypt32.dll", winmode=0x800, use_last_error=True)
    ncrypt = ctypes.WinDLL("ncrypt.dll", winmode=0x800, use_last_error=True)
    context = ctypes.POINTER(_Certificate)
    crypto.CertOpenStore.argtypes = [ctypes.c_void_p, wintypes.DWORD, wintypes.HANDLE, wintypes.DWORD, ctypes.c_void_p]
    crypto.CertOpenStore.restype = wintypes.HANDLE
    crypto.CertFindCertificateInStore.argtypes = [
        wintypes.HANDLE,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_void_p,
        context,
    ]
    crypto.CertFindCertificateInStore.restype = context
    crypto.CryptAcquireCertificatePrivateKey.argtypes = [
        context,
        wintypes.DWORD,
        ctypes.c_void_p,
        ctypes.POINTER(wintypes.HANDLE),
        ctypes.POINTER(wintypes.DWORD),
        ctypes.POINTER(wintypes.BOOL),
    ]
    crypto.CryptAcquireCertificatePrivateKey.restype = wintypes.BOOL
    crypto.CertFreeCertificateContext.argtypes = [context]
    crypto.CertFreeCertificateContext.restype = wintypes.BOOL
    crypto.CertCloseStore.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    crypto.CertCloseStore.restype = wintypes.BOOL
    ncrypt.NCryptSignHash.argtypes = [
        wintypes.HANDLE,
        ctypes.c_void_p,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
        wintypes.DWORD,
    ]
    ncrypt.NCryptSignHash.restype = wintypes.LONG
    ncrypt.NCryptFreeObject.argtypes = [wintypes.HANDLE]
    ncrypt.NCryptFreeObject.restype = wintypes.LONG
    return crypto, ncrypt


@dataclass(frozen=True)
class MachineCertificateSigner:
    thumbprint: str
    certificate_sha256: str

    def __post_init__(self):
        if (
            not isinstance(self.thumbprint, str)
            or re.fullmatch(r"[0-9A-F]{40}", self.thumbprint) is None
            or not isinstance(self.certificate_sha256, str)
            or re.fullmatch(r"[a-f0-9]{64}", self.certificate_sha256) is None
        ):
            raise LibraryError("Invalid library certificate enrollment")

    def __call__(self, message: bytes) -> bytes:
        """Return verified RSA-PSS/SHA-256 output without extracting the key."""
        if sys.platform != "win32" or not isinstance(message, bytes) or not 1 <= len(message) <= 4096:
            raise LibraryError("Library certificate signing is unavailable")
        try:
            return self._sign(message)
        except Exception:
            raise LibraryError("Library certificate signing failed") from None

    def _sign(self, message):
        crypto, ncrypt = _api()
        store = crypto.CertOpenStore(
            ctypes.c_void_p(10),
            0,
            None,
            _MACHINE_STORE | _READ_EXISTING,
            ctypes.cast(ctypes.c_wchar_p("MY"), ctypes.c_void_p),
        )
        if not store:
            raise LibraryError("Library certificate store is unavailable")
        certificate = None
        key, caller_owns, specification = wintypes.HANDLE(), wintypes.BOOL(), wintypes.DWORD()
        try:
            thumbprint = (wintypes.BYTE * 20).from_buffer_copy(bytes.fromhex(self.thumbprint))
            blob = _Blob(20, thumbprint)
            certificate = crypto.CertFindCertificateInStore(store, 0x10001, 0, 0x10000, ctypes.byref(blob), None)
            if not certificate or not 1 <= certificate.contents.size <= 16384:
                raise LibraryError("Library certificate is unavailable")
            der = ctypes.string_at(certificate.contents.encoded, certificate.contents.size)
            if hashlib.sha256(der).hexdigest() != self.certificate_sha256:
                raise LibraryError("Library certificate binding changed")
            parsed = x509.load_der_x509_certificate(der)
            public = parsed.public_key()
            if (
                not parsed.not_valid_before_utc <= datetime.now(UTC) < parsed.not_valid_after_utc
                or not isinstance(public, rsa.RSAPublicKey)
                or not 2048 <= public.key_size <= 8192
            ):
                raise LibraryError("Library certificate is expired or unsuitable")
            if (
                not crypto.CryptAcquireCertificatePrivateKey(
                    certificate,
                    _ACQUIRE_FLAGS,
                    None,
                    ctypes.byref(key),
                    ctypes.byref(specification),
                    ctypes.byref(caller_owns),
                )
                or specification.value != 0xFFFFFFFF
            ):
                raise LibraryError("Library certificate private key is unavailable")
            digest = (wintypes.BYTE * 32).from_buffer_copy(hashlib.sha256(message).digest())
            pss, length = _Pss("SHA256", 32), wintypes.DWORD()
            if (
                ncrypt.NCryptSignHash(key, ctypes.byref(pss), digest, 32, None, 0, ctypes.byref(length), _SIGN_FLAGS)
                != 0
            ):
                raise LibraryError("Library certificate signature is unavailable")
            if length.value != public.key_size // 8:
                raise LibraryError("Library certificate signature size is invalid")
            output = (wintypes.BYTE * length.value)()
            if (
                ncrypt.NCryptSignHash(
                    key, ctypes.byref(pss), digest, 32, output, len(output), ctypes.byref(length), _SIGN_FLAGS
                )
                != 0
            ):
                raise LibraryError("Library certificate signature is unavailable")
            if length.value != len(output):
                raise LibraryError("Library certificate signature size changed")
            signature = bytes(output)
            public.verify(
                signature, message, padding.PSS(mgf=padding.MGF1(hashes.SHA256()), salt_length=32), hashes.SHA256()
            )
            return signature
        finally:
            if key.value and caller_owns.value:
                ncrypt.NCryptFreeObject(key)
            if certificate:
                crypto.CertFreeCertificateContext(certificate)
            crypto.CertCloseStore(store, 0)
