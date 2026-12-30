"""Real TLS connections preserve request isolation and bounded response ownership."""

import ssl
import threading
from datetime import UTC, datetime, timedelta
from http.client import RemoteDisconnected
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.request import Request

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

from book_builder.service import library_http
from book_builder.service.library_inventory import LibraryError


@pytest.fixture
def endpoint(tmp_path):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "localhost")])
    now = datetime.now(UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=1))
        .not_valid_after(now + timedelta(hours=1))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName("localhost")]), critical=False)
        .sign(key, hashes.SHA256())
    )
    cert_path, key_path = tmp_path / "certificate.pem", tmp_path / "key.pem"
    cert_path.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(
        key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    )
    observations = []

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def handle(self):
            try:
                super().handle()
            except (ConnectionError, ssl.SSLError):
                pass  # A deliberately abandoned response closes its socket.

        def do_GET(self):
            observations.append((self.client_address, self.path, dict(self.headers)))
            if self.path == "/disconnect":
                self.close_connection = True
                return
            self.send_response(302 if self.path == "/redirect" else 200)
            body = b"payload"
            if self.path == "/truncated":
                self.close_connection = True
            chunked = self.path == "/chunked"
            self.send_header(
                "Transfer-Encoding" if chunked else "Content-Length",
                "chunked" if chunked else "10" if self.path == "/truncated" else str(len(body)),
            )
            if self.path == "/redirect":
                self.send_header("Location", "https://elsewhere.invalid/private")
            if self.path == "/close":
                self.send_header("Connection", "close")
            self.send_header("Set-Cookie", "synthetic=not-authority")
            self.end_headers()
            try:
                self.wfile.write(b"7\r\npayload\r\n0\r\n\r\n" if chunked else body)
            except (ConnectionError, ssl.SSLError):
                pass

        def log_message(self, *_args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert_path, key_path)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    trusted = ssl.create_default_context(cafile=str(cert_path))
    try:
        yield server.server_port, observations, trusted
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=3)
        assert not thread.is_alive()


@pytest.fixture
def client(endpoint, monkeypatch):
    port, observations, trusted = endpoint
    connection = library_http.HTTPSConnection
    monkeypatch.setattr(library_http, "HTTPSConnection", lambda host, **options: connection(host, port=port, **options))
    monkeypatch.setattr(library_http.ssl, "create_default_context", lambda: trusted)
    client = library_http.LibraryHttpsClient("localhost", authorization=True)
    try:
        yield client, observations
    finally:
        client.close()


def test_repeated_complete_reads_reuse_one_tls_connection(client):
    client, observations = client
    for index in range(6):
        with client.open(Request(f"https://localhost/{index}"), timeout=2) as response:
            assert response.read() == b"payload"
    assert len({row[0] for row in observations}) == 1


def test_request_headers_are_not_retained_as_credentials_or_cookies(client):
    client, observations = client
    for headers in ({"Authorization": "Bearer synthetic"}, {}):
        with client.open(Request("https://localhost/read", headers=headers), timeout=2) as response:
            assert response.read() == b"payload"
    assert observations[0][2]["Authorization"] == "Bearer synthetic"
    assert "Authorization" not in observations[1][2]
    assert all("Cookie" not in row[2] and "Proxy-Authorization" not in row[2] for row in observations)


@pytest.mark.parametrize("path,partial", [("/read", True), ("/close", False)])
def test_partial_and_server_closed_responses_cannot_reuse_socket(client, path, partial):
    client, observations = client
    with client.open(Request("https://localhost" + path), timeout=2) as response:
        assert response.read(1 if partial else None)
    with client.open(Request("https://localhost/next"), timeout=2) as response:
        assert response.read() == b"payload"
    assert len({row[0] for row in observations}) == 2


def test_redirect_is_exposed_without_following_or_draining_body(client):
    client, observations = client
    with client.open(Request("https://localhost/redirect"), timeout=2) as response:
        assert response.status == 302
    assert len(observations) == 1
    assert client._connection is None


@pytest.mark.parametrize(
    "url,headers,method",
    [
        ("https://elsewhere.invalid/read", {}, "GET"),
        ("https://localhost:443/read", {}, "GET"),
        ("http://localhost/read", {}, "GET"),
        ("https://localhost/read#fragment", {}, "GET"),
        ("https://localhost/read", {"Cookie": "no"}, "GET"),
        ("https://localhost/read", {"Host": "elsewhere.invalid"}, "GET"),
        ("https://localhost/read", {}, "POST"),
    ],
)
def test_invalid_requests_are_refused_before_network(client, url, headers, method):
    client, observations = client
    with pytest.raises(LibraryError):
        with client.open(Request(url, headers=headers, method=method), timeout=2):
            pytest.fail("Invalid request opened")
    assert not observations


def test_download_client_rejects_authorization(endpoint):
    client = library_http.LibraryHttpsClient("localhost")
    try:
        with pytest.raises(LibraryError):
            with client.open(
                Request("https://localhost/read", headers={"Authorization": "Bearer synthetic"}), timeout=2
            ):
                pytest.fail("Download client admitted credentials")
    finally:
        client.close()


def test_exception_and_closed_client_never_reuse_socket(client):
    client, observations = client
    with pytest.raises(ValueError, match="consumer"):
        with client.open(Request("https://localhost/read"), timeout=2) as response:
            response.read(1)
            raise ValueError("consumer")
    assert client._connection is None
    client.close()
    with pytest.raises(LibraryError):
        with client.open(Request("https://localhost/read"), timeout=2):
            pytest.fail("Closed client opened")
    assert len(observations) == 1


def test_disconnected_request_is_not_retried(client):
    client, observations = client
    with pytest.raises(RemoteDisconnected):
        with client.open(Request("https://localhost/disconnect"), timeout=2):
            pytest.fail("Disconnected response opened")
    assert len(observations) == 1
    assert client._connection is None


def test_reused_socket_gets_current_timeout_and_refuses_overlap(client):
    client, _ = client
    for timeout in (2, 1):
        with client.open(Request("https://localhost/read"), timeout=timeout) as response:
            assert client._connection.sock.gettimeout() == timeout
            with pytest.raises(LibraryError):
                with client.open(Request("https://localhost/overlap"), timeout=timeout):
                    pytest.fail("Overlapping request opened")
            assert response.read() == b"payload"


def test_tls_certificate_validation_remains_enabled(endpoint, monkeypatch):
    port, observations, _ = endpoint
    connection = library_http.HTTPSConnection
    monkeypatch.setattr(library_http, "HTTPSConnection", lambda host, **options: connection(host, port=port, **options))
    client = library_http.LibraryHttpsClient("localhost")
    try:
        with pytest.raises(ssl.SSLCertVerificationError):
            with client.open(Request("https://localhost/read"), timeout=2):
                pytest.fail("Untrusted certificate admitted")
        assert not observations
        assert client._connection is None
    finally:
        client.close()


@pytest.mark.parametrize("complete", [False, True])
def test_chunked_response_reuse_requires_observed_eof(client, complete):
    client, observations = client
    with client.open(Request("https://localhost/chunked"), timeout=2) as response:
        assert response.read(1) == b"p"
        if complete:
            assert response.read(6) == b"ayload"
            assert response.read(1) == b""
        else:
            assert response.read(0) == b""
    with client.open(Request("https://localhost/next"), timeout=2) as response:
        assert response.read() == b"payload"
    assert len({row[0] for row in observations}) == (1 if complete else 2)


def test_truncated_fixed_length_body_is_rejected_and_socket_discarded(client):
    client, observations = client
    with pytest.raises(LibraryError, match="incomplete"):
        with client.open(Request("https://localhost/truncated"), timeout=2) as response:
            assert response.read(64) == b"payload"
            response.read(64)
    assert client._connection is None
    assert len(observations) == 1
