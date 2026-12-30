"""App-only Graph token lifetime; no interactive or persisted user credentials."""

import base64
import json
import re
import time
from datetime import UTC, datetime
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request
from uuid import UUID, uuid4

from book_builder.pilot.enrollment_files import unique_object

from .library_certificate import MachineCertificateSigner
from .library_http import bounded_response_bytes, direct_https_opener
from .library_inventory import LibraryError


def _encoded(value):
    raw = json.dumps(value, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).rstrip(b"=")


class EntraCertificateToken:
    """One worker's short in-memory token cache for its enrolled application."""

    def __init__(self, tenant_id: str, application_id: str, signer: MachineCertificateSigner, *, deadline_seconds=900):
        try:
            for value in (tenant_id, application_id):
                if str(UUID(value)) != value or not UUID(value).int:
                    raise ValueError
            if type(deadline_seconds) is not int or not 1 <= deadline_seconds <= 1800:
                raise ValueError
            if not callable(signer) or re.fullmatch(r"[a-f0-9]{64}", signer.certificate_sha256) is None:
                raise ValueError
        except (ValueError, TypeError, AttributeError):
            raise LibraryError("Invalid library application enrollment") from None
        self._application_id, self._signer = application_id, signer
        self._url = f"https://login.microsoftonline.com/{tenant_id}/oauth2/v2.0/token"
        self._deadline = time.monotonic() + deadline_seconds
        self._expires, self._token = 0.0, None
        self._http = direct_https_opener()

    def _remaining(self):
        remaining = self._deadline - time.monotonic()
        if remaining <= 0:
            raise LibraryError("Library application token deadline exceeded")
        return min(30.0, remaining)

    def _assertion(self):
        now = int(datetime.now(UTC).timestamp())
        thumbprint = base64.urlsafe_b64encode(bytes.fromhex(self._signer.certificate_sha256)).rstrip(b"=").decode()
        header = _encoded({"alg": "PS256", "typ": "JWT", "x5t#S256": thumbprint})
        payload = _encoded(
            {
                "aud": self._url,
                "iss": self._application_id,
                "sub": self._application_id,
                "jti": str(uuid4()),
                "nbf": now - 30,
                "iat": now,
                "exp": now + 300,
            }
        )
        unsigned = header + b"." + payload
        signature = self._signer(unsigned)
        return (unsigned + b"." + base64.urlsafe_b64encode(signature).rstrip(b"=")).decode()

    def __call__(self) -> str:
        self._remaining()
        if self._token is not None and time.monotonic() < self._expires:
            return self._token
        started = time.monotonic()
        try:
            body = urlencode(
                {
                    "client_id": self._application_id,
                    "scope": "https://graph.microsoft.com/.default",
                    "grant_type": "client_credentials",
                    "client_assertion_type": "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
                    "client_assertion": self._assertion(),
                }
            ).encode("ascii")
            request = Request(
                self._url,
                data=body,
                method="POST",
                headers={
                    "Content-Type": "application/x-www-form-urlencoded",
                    "Accept-Encoding": "identity",
                },
            )
            with self._http.open(request, timeout=self._remaining()) as response:
                if response.status != 200:
                    raise LibraryError("Library application token was refused")
                raw = bounded_response_bytes(response, 65536, self._remaining)
            value = json.loads(raw, object_pairs_hook=unique_object)
            token, lifetime = value.get("access_token"), value.get("expires_in")
            if (
                not isinstance(token, str)
                or not 1 <= len(token) <= 32768
                or re.fullmatch(r"[A-Za-z0-9._~+/=-]+", token) is None
                or value.get("token_type", "").lower() != "bearer"
                or type(lifetime) is not int
                or not 60 < lifetime <= 86400
            ):
                raise LibraryError("Library application token response is invalid")
            expires = started + lifetime - 60
            if expires <= time.monotonic():
                raise LibraryError("Library application token arrived too late to use")
            self._token, self._expires = token, expires
            return token
        except LibraryError:
            raise
        except HTTPError as error:
            error.close()
            raise LibraryError("Library application token was refused") from None
        except Exception:
            # Never include assertions, endpoint bodies or native provider text.
            raise LibraryError("Library application token request failed") from None
