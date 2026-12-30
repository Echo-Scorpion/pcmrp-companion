"""Real Windows Job containment; no SCM registration or installed service."""

from __future__ import annotations

import ctypes
import subprocess
import tempfile
import time
import unittest
from ctypes import wintypes
from pathlib import Path

FIXTURE = Path(__file__).resolve().parent / "service-tests/bin/Release/net481/Pcmrp.OwnedWorkerTests.exe"
KERNEL = ctypes.WinDLL("kernel32", use_last_error=True)
KERNEL.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
KERNEL.OpenProcess.restype = wintypes.HANDLE
KERNEL.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
KERNEL.WaitForSingleObject.restype = wintypes.DWORD
KERNEL.CloseHandle.argtypes = (wintypes.HANDLE,)
KERNEL.CloseHandle.restype = wintypes.BOOL


class ServiceTests(unittest.TestCase):
    def test_normal_forced_and_surviving_descendant_cleanup(self):
        for mode in ("graceful", "forced", "parent-exits"):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory(prefix="bridge-owned-") as directory:
                root = Path(directory)
                (root / "synthetic.marker").write_text("owned test", encoding="ascii")
                result = subprocess.run(
                    [str(FIXTURE), mode, str(root)],
                    capture_output=True,
                    timeout=12,
                    creationflags=subprocess.CREATE_NO_WINDOW,
                )
                self.assertEqual(result.returncode, 0, result.stderr.decode())
                self.assertIn(b'"jobEmpty":true', result.stdout)

    def test_supervisor_crash_closes_last_job_handle_and_ends_children(self):
        with tempfile.TemporaryDirectory(prefix="bridge-crash-") as directory:
            root = Path(directory)
            (root / "synthetic.marker").write_text("owned test", encoding="ascii")
            supervisor = subprocess.Popen(
                [str(FIXTURE), "supervise-crash", str(root)],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            observations = []
            try:
                deadline = time.monotonic() + 8
                while not (root / "supervisor.ready").exists() and time.monotonic() < deadline:
                    if supervisor.poll() is not None:
                        self.fail("Owned supervisor ended before its child readiness")
                    time.sleep(0.02)
                self.assertTrue((root / "supervisor.ready").exists(), "Supervisor readiness timed out")
                for name in ("child.pid", "grandchild.pid"):
                    pid = int((root / name).read_text())
                    # Observation only: SYNCHRONIZE, never PROCESS_TERMINATE.
                    handle = KERNEL.OpenProcess(0x100000, False, pid)
                    self.assertTrue(handle, "Could not retain child observation handle")
                    observations.append(handle)
                    self.assertEqual(KERNEL.WaitForSingleObject(handle, 0), 258, "Child already exited")
                supervisor.kill()  # Exact Popen-created supervisor; no PID lookup/kill.
                supervisor.wait(timeout=3)
                for handle in observations:
                    self.assertEqual(KERNEL.WaitForSingleObject(handle, 5000), 0, "Owned child survived supervisor")
            finally:
                if supervisor.poll() is None:
                    supervisor.kill()
                    supervisor.wait(timeout=3)
                for handle in observations:
                    KERNEL.CloseHandle(handle)
                supervisor.stdout.close()
                supervisor.stderr.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
