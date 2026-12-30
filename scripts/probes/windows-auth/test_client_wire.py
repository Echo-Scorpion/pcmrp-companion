"""Check the real COM client's JSON wire format without credentials or remote hosts."""

import base64
import http.server
import json
import os
import queue
import subprocess
import threading
import unittest
from pathlib import Path


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_POST(self):
        self.connection.settimeout(5)
        length = int(self.headers.get("Content-Length", "0"))
        if not 0 <= length <= 1024:
            self.send_error(413)
            return
        body = self.rfile.read(length)
        content_type = self.headers.get("Content-Type")
        marker = self.headers.get("X-PCMRP-Probe")
        self.server.received.put((self.path, content_type, marker, body, "Authorization" in self.headers))
        accepted = content_type == "application/json" and marker == "1"
        self.send_response(200 if accepted else 400)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body) if accepted else 0))
        self.end_headers()
        if accepted:
            self.wfile.write(body)


@unittest.skipUnless(os.name == "nt", "Requires Windows PowerShell and WinHTTP COM")
class ClientWireTests(unittest.TestCase):
    def test_ascii_and_unicode_json_preserve_media_type_and_bytes(self):
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        server.received = queue.Queue()
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        source = str(Path(__file__).with_name("Test-FromLaptop.ps1").resolve()).replace("'", "''")
        command = """$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile('__SOURCE__',[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'Client source does not parse.' }
foreach($function in $ast.FindAll({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst]},$true)) {
    . ([scriptblock]::Create($function.Extent.Text))
}
$state=[pscustomobject]@{endpoint='http://127.0.0.1:__PORT__'}
$bodies=@('{"synthetic":true}', ('{"synthetic":"caf' + [char]0xE9 + '"}'))
$results=@(foreach($body in $bodies) { Invoke-ProofRequest '/echo' $false 'POST' $body })
$results | ConvertTo-Json -Compress
""".replace("__SOURCE__", source).replace("__PORT__", str(server.server_port))
        try:
            process = subprocess.run(
                [
                    "powershell.exe",
                    "-NoProfile",
                    "-EncodedCommand",
                    base64.b64encode(command.encode("utf-16-le")).decode(),
                ],
                capture_output=True,
                text=True,
                encoding="utf-8",
                timeout=20,
                check=False,
            )
            self.assertEqual(process.returncode, 0, process.stderr)
            results = json.loads(process.stdout)
            bodies = ['{"synthetic":true}', '{"synthetic":"café"}']
            self.assertEqual(len(results), len(bodies))
            for result, body in zip(results, bodies, strict=True):
                self.assertEqual(result, {"status": 200, "body": body})
                self.assertEqual(
                    server.received.get(timeout=2),
                    ("/echo", "application/json", "1", body.encode("utf-8"), False),
                )
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)


if __name__ == "__main__":
    unittest.main(verbosity=2)
