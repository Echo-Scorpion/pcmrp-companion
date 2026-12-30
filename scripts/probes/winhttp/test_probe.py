"""Exercise the actual WinHTTP DLL against synthetic, loopback-only HTTP fixtures."""

import contextlib
import http.server
import json
import os
import queue
import subprocess
import threading
import time
import unittest
from pathlib import Path

EXE = Path(__file__).parent / "target" / "debug" / "pcmrp-winhttp-probe.exe"
FIRST_EVENT = b"id: 1\r\ndata: first\r\n\r\n"
SECOND_EVENT = "id: 2\ndata: café\n\n".encode()


class Fixture(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self):
        super().__init__(("127.0.0.1", 0), Handler)
        self.release_stream = threading.Event()
        self.requests = queue.Queue()
        self.redirect_status = 302
        self.redirect_destination = None
        self.auth_scheme = "Negotiate"
        self.stream_closed = threading.Event()


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args):
        pass

    def handle(self):
        try:
            super().handle()
        except (ConnectionResetError, ConnectionAbortedError):
            # A failed probe deliberately closes its keep-alive connection.
            pass

    def do_POST(self):
        self.do_GET()

    def do_GET(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        self.server.requests.put((self.path, dict(self.headers), body))
        if self.path == "/redirect":
            self.send_response(self.server.redirect_status)
            self.send_header("Location", self.server.redirect_destination)
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif self.path == "/auth":
            self.send_response(401)
            self.send_header("WWW-Authenticate", self.server.auth_scheme)
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif self.path == "/echo":
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            try:
                self.stream()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            finally:
                self.server.stream_closed.set()

    def chunk(self, data):
        self.wfile.write(f"{len(data):x}\r\n".encode() + data + b"\r\n")
        self.wfile.flush()

    def stream(self):
        if self.path == "/events":
            self.chunk(FIRST_EVENT)
            if not self.server.release_stream.wait(8):
                return
            # Split the two-byte UTF-8 character between distinct HTTP chunks.
            split = SECOND_EVENT.index(b"\xc3") + 1
            self.chunk(SECOND_EVENT[:split])
            time.sleep(0.03)
            self.chunk(SECOND_EVENT[split:])
        elif self.path == "/large":
            for _ in range(9):
                self.chunk(b"x" * 8192)
        elif self.path == "/stall":
            self.server.release_stream.wait(8)
        elif self.path == "/trickle":
            for _ in range(80):
                self.chunk(b": heartbeat\n\n")
                if self.server.release_stream.wait(0.1):
                    break
        self.wfile.write(b"0\r\n\r\n")
        self.wfile.flush()


@contextlib.contextmanager
def fixture():
    server = Fixture()
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server
    finally:
        server.release_stream.set()
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def command(server, path):
    return [str(EXE), str(server.server_port), path]


def run(server, path):
    return subprocess.run(command(server, path), capture_output=True, timeout=12, check=False)


@unittest.skipUnless(os.name == "nt", "requires Windows WinHTTP")
class NativeTransportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not EXE.is_file():
            raise RuntimeError("Run cargo build --locked --manifest-path scripts/probes/winhttp/Cargo.toml first")

    def test_echo_preserves_json_bytes_without_credentials(self):
        with fixture() as server:
            result = run(server, "/echo")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout), {"message": "synthetic café"})
            path, headers, sent = server.requests.get(timeout=1)
            self.assertEqual(path, "/echo")
            self.assertEqual(result.stdout, sent)
            self.assertNotIn("Authorization", headers)
            self.assertNotIn("Cookie", headers)

    def test_incremental_stream_and_parallel_request(self):
        with fixture() as server:
            with subprocess.Popen(
                command(server, "/events"), stdout=subprocess.PIPE, stderr=subprocess.PIPE
            ) as process:
                observed = queue.Queue()
                reader = threading.Thread(
                    target=lambda: observed.put(process.stdout.read(len(FIRST_EVENT))), daemon=True
                )
                reader.start()
                try:
                    # The server cannot send event 2 or EOF until this assertion succeeds.
                    self.assertEqual(observed.get(timeout=3), FIRST_EVENT)
                    echo = run(server, "/echo")
                    self.assertEqual(echo.returncode, 0, echo.stderr)
                    self.assertFalse(server.release_stream.is_set())
                    self.assertIsNone(process.poll())
                    server.release_stream.set()
                    remaining, error = process.communicate(timeout=4)
                    self.assertEqual(process.returncode, 0, error)
                    self.assertEqual(remaining, SECOND_EVENT)
                    self.assertEqual(remaining.decode(), "id: 2\ndata: café\n\n")
                finally:
                    server.release_stream.set()
                    if process.poll() is None:
                        process.kill()
                        process.wait(timeout=3)
                    reader.join(timeout=2)

    def test_redirects_never_reach_a_second_endpoint(self):
        with fixture() as server, fixture() as target:
            server.redirect_destination = f"http://127.0.0.1:{target.server_port}/echo"
            for status in (301, 302, 303, 307, 308):
                with self.subTest(status=status):
                    server.redirect_status = status
                    result = run(server, "/redirect")
                    self.assertEqual(result.returncode, 1)
                    self.assertIn(f"HTTP status {status}".encode(), result.stderr)
                    self.assertEqual(result.stdout, b"")
            self.assertTrue(target.requests.empty())
            self.assertEqual(server.requests.qsize(), 5)

    def test_challenges_do_not_send_windows_credentials_or_retry(self):
        for scheme in ("Negotiate", "NTLM", 'Basic realm="fixture"'):
            with self.subTest(scheme=scheme), fixture() as server:
                server.auth_scheme = scheme
                result = run(server, "/auth")
                self.assertEqual(result.returncode, 1)
                self.assertIn(b"HTTP status 401", result.stderr)
                self.assertEqual(server.requests.qsize(), 1)
                _, headers, _ = server.requests.get(timeout=1)
                self.assertNotIn("Authorization", headers)
                self.assertNotIn("Proxy-Authorization", headers)

    def test_response_limit_fails_without_unbounded_output(self):
        with fixture() as server:
            result = run(server, "/large")
            self.assertEqual(result.returncode, 1)
            self.assertIn(b"65536-byte probe limit", result.stderr)
            self.assertLessEqual(len(result.stdout), 65536)

    def test_stalled_read_times_out(self):
        with fixture() as server:
            started = time.monotonic()
            result = run(server, "/stall")
            self.assertEqual(result.returncode, 1)
            self.assertIn(b"12002", result.stderr)  # ERROR_WINHTTP_TIMEOUT, independent of OS locale
            self.assertLess(time.monotonic() - started, 5)

    def test_ongoing_heartbeats_do_not_bypass_total_budget(self):
        with fixture() as server:
            started = time.monotonic()
            result = run(server, "/trickle")
            self.assertEqual(result.returncode, 1)
            self.assertIn(b"request budget exceeded", result.stderr)
            self.assertLess(time.monotonic() - started, 7)
            self.assertGreater(len(result.stdout), 0)
            self.assertTrue(server.stream_closed.wait(2))

    def test_remote_targets_and_arbitrary_paths_are_rejected(self):
        for args in (
            ("https://example.invalid", "/echo"),
            ("0", "/echo"),
            ("65536", "/echo"),
            ("80", "//example.invalid"),
            ("80", "/echo?token=secret"),
        ):
            with self.subTest(args=args):
                result = subprocess.run([str(EXE), *args], capture_output=True, timeout=2, check=False)
                self.assertEqual(result.returncode, 2)
                self.assertNotIn(b"secret", result.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
