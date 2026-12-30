"""Direct, redirect-free TLS and bounded reads for library credential domains."""

import re
import ssl
from contextlib import contextmanager
from http.client import HTTPSConnection
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, HTTPSHandler, ProxyHandler, build_opener

from .library_diagnostics import AcquisitionError
from .library_inventory import LibraryError


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def direct_https_opener():
    return build_opener(ProxyHandler({}), HTTPSHandler(context=ssl.create_default_context()), _NoRedirect())


class _ReadResponse:
    def __init__(self, response):
        self._response = response
        self.status, self.headers = response.status, response.headers
        self.complete = response.length == 0

    def read(self, size=None):
        value = self._response.read(size)
        remaining = self._response.length
        eof = size != 0 and (not value or size is None or size < 0)
        if eof and remaining is not None and remaining > 0:
            raise AcquisitionError("content_length")
        self.complete |= remaining == 0 or (remaining is None and eof)
        return value


class LibraryHttpsClient:
    """One sequential GET connection to one immutable credential domain.

    No redirects, proxies, cookies, authentication negotiation or retries. Only
    a completely consumed response permits reuse; an interrupted read discards
    the socket. The caller owns body bounds and the native hard deadline.
    """

    def __init__(self, host: str, *, authorization: bool = False):
        if not isinstance(host, str) or re.fullmatch(r"[a-z0-9][a-z0-9.-]{0,252}", host) is None:
            raise LibraryError("Invalid library HTTPS origin")
        self._host, self._authorization = host, authorization
        self._context = ssl.create_default_context()
        self._context.set_alpn_protocols(["http/1.1"])
        self._connection = None
        self._active = self._closed = False

    def _discard(self):
        if self._connection is not None:
            self._connection.close()
            self._connection = None

    def close(self):
        self._closed = True
        self._discard()

    @contextmanager
    def open(self, request, *, timeout):
        url = urlsplit(request.full_url)
        headers = dict(request.header_items())
        allowed = {"accept-encoding", "authorization"} if self._authorization else {"accept-encoding"}
        if (
            self._closed
            or self._active
            or request.get_method() != "GET"
            or request.data is not None
            or url.scheme != "https"
            or url.netloc != self._host
            or not url.path.startswith("/")
            or url.fragment
            or len(request.full_url) > 16384
            or any(ord(char) < 32 for char in request.full_url)
            or any(name.lower() not in allowed for name in headers)
            or not 0 < timeout <= 30
        ):
            raise LibraryError("Invalid library HTTPS request")
        self._active = True
        response = None
        try:
            if self._connection is None:
                self._connection = HTTPSConnection(self._host, timeout=timeout, context=self._context)
            else:
                self._connection.timeout = timeout
                if self._connection.sock is not None:
                    self._connection.sock.settimeout(timeout)
            target = url.path + ("?" + url.query if url.query else "")
            self._connection.request("GET", target, headers=headers)
            response = self._connection.getresponse()
            exposed = _ReadResponse(response)
            yield exposed
            if response.will_close or not exposed.complete:
                self._discard()
        except BaseException:
            self._discard()
            raise
        finally:
            if response is not None:
                response.close()
            self._active = False


class DeadlineStream:
    def __init__(self, response, remaining):
        self._response, self._remaining = response, remaining

    def read(self, size):
        self._remaining()
        value = self._response.read(size)
        self._remaining()
        return value


def bounded_response_bytes(response, limit, remaining):
    stream = DeadlineStream(response, remaining)
    data = bytearray()
    while True:
        chunk = stream.read(min(65536, limit + 1 - len(data)))
        if not chunk:
            return bytes(data)
        data.extend(chunk)
        if len(data) > limit:
            raise AcquisitionError("response_limit")
