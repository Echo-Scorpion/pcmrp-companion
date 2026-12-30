"""Carry the existing native BOM protocol to the enrolled data host over mutual TLS."""

import hashlib
import json
import re
import socket
import ssl
import struct
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

from book_builder.pilot.enrollment_files import read_bytes, unique_object

from .bom_direct_transport import LIMIT, local_path
from .bom_production_transport import INVALID, ReleaseUnavailable, parse_window, production_request


def _receive(sock, count, deadline):
    data = bytearray()
    while len(data) < count:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("BOM host did not complete its response")
        sock.settimeout(remaining)
        block = sock.recv(min(count - len(data), 65536))
        if not block:
            raise ValueError("Incomplete BOM host reply")
        data.extend(block)
    return data


@dataclass(frozen=True)
class RemoteSession:
    target_id: str
    label: str
    parent: str
    enrollment_sha256: str
    host: str
    port: int
    tls: ssl.SSLContext
    peer_digest: str
    route_file: Path
    route_digest: bytes
    scope: str = "existing_bom"
    routine_company: str | None = None

    def run(
        self, operation, operation_id, parent, *, expected=None, desired=None, new_master=None, convert_master=None
    ):
        if hashlib.sha256(read_bytes(local_path(self.route_file, file=True), 8192)).digest() != self.route_digest:
            raise ReleaseUnavailable("The production release destination changed. Reopen the proposal.")
        envelope = production_request(
            self.parent,
            self.enrollment_sha256,
            operation,
            operation_id,
            parent,
            expected=expected,
            desired=desired,
            new_master=new_master,
            convert_master=convert_master,
            scope=self.scope,
        )
        raw = json.dumps(envelope, ensure_ascii=True, allow_nan=False, separators=(",", ":")).encode("ascii")
        if len(raw) > LIMIT:
            raise ValueError("BOM release exceeds the size limit")
        with socket.create_connection((self.host, self.port), timeout=5) as connection:
            with self.tls.wrap_socket(connection, server_hostname=self.host) as sock:
                if hashlib.sha256(sock.getpeercert(binary_form=True)).hexdigest().upper() != self.peer_digest:
                    raise ValueError("BOM host identity changed")
                # The data host runs one bounded native command for each authenticated frame.
                deadline = time.monotonic() + (8 if operation == "probe" else 100)
                sock.sendall(struct.pack("!I", len(raw)) + raw)
                size = struct.unpack("!I", _receive(sock, 4, deadline))[0]
                if not 0 < size <= LIMIT:
                    raise ValueError("Invalid BOM host response size")
                reply = json.loads(_receive(sock, size, deadline), object_pairs_hook=unique_object)
        if not isinstance(reply, dict) or reply.get("operation_id") != str(operation_id):
            raise ValueError("BOM host returned a different operation")
        return reply


class RemoteProductionWriter:
    def __init__(self, enrollment: Path, service_id, source_id):
        self.enrollment = enrollment
        self.service_id = str(service_id)
        self.source_id = str(source_id)

    def _file(self, name):
        return local_path(self.enrollment / name, file=True)

    def _binding(self, parent):
        route = self._file("bom-release-remote.json")
        settings_bytes = read_bytes(route, 8192)
        settings = json.loads(settings_bytes, object_pairs_hook=unique_object)
        if not isinstance(settings, dict) or settings.get("schema") not in {
            "companion-bom-remote-1",
            "companion-bom-routine-remote-1",
        }:
            raise ValueError("Invalid BOM relay configuration")
        routine = settings["schema"] == "companion-bom-routine-remote-1"
        digest_key = "policy_sha256" if routine else "window_sha256"
        if set(settings) != {
            "schema",
            "host",
            "port",
            digest_key,
            "server_certificate_sha256",
        }:
            raise ValueError("Invalid BOM relay configuration")
        host, port = settings["host"], settings["port"]
        if (
            not isinstance(host, str)
            or len(host) > 253
            or not all(re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", x) for x in host.split("."))
            or type(port) is not int
            or not 1 <= port <= 65535
            or not all(re.fullmatch(r"[A-F0-9]{64}", settings[k]) for k in (digest_key, "server_certificate_sha256"))
        ):
            raise ValueError("Invalid BOM relay binding")
        raw = read_bytes(self._file("bom-peer/routine.json" if routine else "bom-peer/window.json"), 8192)
        digest = hashlib.sha256(raw).hexdigest().upper()
        if digest != settings[digest_key]:
            raise ValueError("The data host enrollment changed")
        row, label = parse_window(raw, self.service_id, self.source_id, parent, datetime.now(UTC), routine=routine)
        return route, settings_bytes, settings, row, label, digest, routine

    def routine_company(self, parent):
        try:
            _, _, _, row, _, _, routine = self._binding(parent)
            return row["target_id"] + ":" + row["data_identity"] if routine else None
        except (TypeError, ValueError, KeyError, OSError):
            return None

    def for_parent(self, parent):
        try:
            route, settings_bytes, settings, row, label, digest, routine = self._binding(parent)
            tls = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            tls.minimum_version = ssl.TLSVersion.TLSv1_2
            tls.verify_flags |= ssl.VERIFY_X509_PARTIAL_CHAIN
            tls.load_verify_locations(cafile=str(self._file("bom-peer/server.pem")))
            tls.load_cert_chain(str(self._file("bom-peer/client.pem")), str(self._file("bom-peer/client-key.pem")))
            session = RemoteSession(
                row["target_id"],
                label,
                parent,
                digest,
                settings["host"],
                settings["port"],
                tls,
                settings["server_certificate_sha256"],
                route,
                hashlib.sha256(settings_bytes).digest(),
                row.get("release_scope", "existing_bom"),
                row["target_id"] + ":" + row["data_identity"] if routine else None,
            )
            if session.run("probe", uuid4(), parent).get("status") != "available":
                raise ValueError("The data host declined the enrolled window")
            return session
        except ReleaseUnavailable:
            raise
        except (TypeError, ValueError, KeyError, OSError) as exc:
            raise ReleaseUnavailable(INVALID) from exc
