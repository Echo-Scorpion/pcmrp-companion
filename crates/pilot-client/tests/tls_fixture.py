"""One synthetic loopback TLS connection, without Windows trust-store changes."""

import datetime
import ipaddress
import json
import socket
import ssl
import sys
import tempfile
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID


def read_request(tls):
    content = b""
    while b"\r\n\r\n" not in content and len(content) < 8192:
        part = tls.recv(8192 - len(content))
        if not part:
            break
        content += part
    if not content:
        return content
    head, separator, body = content.partition(b"\r\n\r\n")
    if not separator:
        raise ValueError("Incomplete fixture headers")
    lengths = [
        line.split(b":", 1)[1].strip()
        for line in head.split(b"\r\n")
        if line.lower().startswith(b"content-length:")
    ]
    length = int(lengths[0]) if lengths else 0
    if length > 4096:
        raise ValueError("Fixture body limit")
    # Reading the whole body before responding avoids a reset discarding data.
    while len(body) < length:
        part = tls.recv(length - len(body))
        if not part:
            raise ValueError("Incomplete fixture body")
        body += part
        content += part
    return content


def main():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name(
        [x509.NameAttribute(NameOID.COMMON_NAME, "Pilot loopback fixture")]
    )
    now = datetime.datetime.now(datetime.UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=1))
        .not_valid_after(now + datetime.timedelta(minutes=5))
        .add_extension(
            x509.SubjectAlternativeName(
                [x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]
            ),
            False,
        )
        .sign(key, hashes.SHA256())
    )
    with tempfile.TemporaryDirectory(prefix="pcmrp-native-tls-") as temporary:
        root = Path(temporary)
        (root / "cert.pem").write_bytes(
            certificate.public_bytes(serialization.Encoding.PEM)
        )
        (root / "key.pem").write_bytes(
            key.private_bytes(
                serialization.Encoding.PEM,
                serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption(),
            )
        )
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(root / "cert.pem", root / "key.pem")
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen(1)
            listener.settimeout(5)
            print(
                json.dumps(
                    {
                        "port": listener.getsockname()[1],
                        "pin": certificate.fingerprint(hashes.SHA256()).hex(),
                    }
                ),
                flush=True,
            )
            content = b""
            requests_received = 0
            connection, _ = listener.accept()
            with connection:
                connection.settimeout(3)
                try:
                    with context.wrap_socket(connection, server_side=True) as tls:
                        content = read_request(tls)
                        if content:
                            requests_received += 1
                            reuse = "--reuse" in sys.argv
                            response = (
                                b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: "
                                + (b"keep-alive" if reuse else b"close")
                                + b"\r\n\r\n{}"
                            )
                            tls.sendall(response)
                            if reuse:
                                second = read_request(tls)
                                if not second:
                                    raise ValueError("Missing pooled TLS request")
                                requests_received += 1
                                content += second
                                tls.sendall(response)
                                # Two successful requests prove TLS reuse. The
                                # third's deliberately wrong pin must stop bytes.
                                extra = tls.recv(8192)
                                requests_received += bool(extra)
                                content += extra
                            tls.unwrap().close()
                except (ssl.SSLError, OSError):
                    pass
            print(
                json.dumps(
                    {
                        "requestBytes": len(content),
                        "requestsReceived": requests_received,
                        "authorization": b"authorization:" in content.lower(),
                    }
                ),
                flush=True,
            )


if __name__ == "__main__":
    main()
