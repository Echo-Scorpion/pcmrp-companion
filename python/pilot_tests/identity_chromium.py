"""Optional real Chromium form_post to the original Rust loopback receiver."""

import json
import os
import re
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager

from pilot_tests.identity_https import ROOT, Desktop, authenticator

_CALLBACK = ROOT / "tmp/identity-chromium/debug" / ("identity-callback.exe" if os.name == "nt" else "identity-callback")
_DRIVER = ROOT / "scripts/quality/company-sign-in/browser.mjs"


@contextmanager
def _pipe(command):
    keep = {
        "SYSTEMROOT",
        "WINDIR",
        "USERPROFILE",
        "HOME",
        "LOCALAPPDATA",
        "PROGRAMFILES",
        "PROGRAMFILES(X86)",
        "TMP",
        "TEMP",
        "TMPDIR",
        "PATH",
        "PLAYWRIGHT_BROWSERS_PATH",
        "LANG",
    }
    with (
        subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            env={k: v for k, v in os.environ.items() if k.upper() in keep},
            encoding="ascii",
        ) as process,
        ThreadPoolExecutor(max_workers=1) as reader,
    ):

        def read():
            line = reader.submit(process.stdout.readline).result(timeout=15).strip()
            if re.fullmatch("failure-[a-z]+", line) or not line:
                raise AssertionError("Private browser rehearsal stopped at " + (line or "child process"))
            return line

        def send(message):
            process.stdin.write(message + "\n")
            process.stdin.flush()

        try:
            yield send, read
            if process.wait(timeout=4):
                raise AssertionError("Private browser rehearsal did not finish cleanly")
        finally:
            if process.poll() is None:
                process.kill()


class _Native(Desktop):
    def __init__(self, send, read):
        super().__init__(int(read()))
        self._send = send
        self._read = read

    def sign_in(self, workplace, url):
        node = shutil.which("node")
        if not node:
            raise AssertionError("The Chromium rehearsal requires local Node.js")
        self._send(self.state)
        with _pipe([node, _DRIVER]) as (send, read):
            send(
                json.dumps(
                    {
                        "url": url,
                        "port": workplace.port,
                        "certificate": workplace.cert,
                        "callbackPort": self.port,
                        "password": workplace.password,
                    }
                )
            )
            # The browser obtains the one-time enrollment string from the
            # password-protected page. Its separate test device produces the OTP.
            send(json.dumps({"otp": authenticator(json.loads(read())["seed"])}))
            if read() != "ok":
                raise AssertionError("The browser did not complete form_post")
        return self._read()


@contextmanager
def native_receiver():
    if not _CALLBACK.is_file():
        raise AssertionError("Run scripts/quality/company-sign-in/build_callback.py before browser tests")
    with _pipe([_CALLBACK]) as (send, read):
        yield _Native(send, read)
