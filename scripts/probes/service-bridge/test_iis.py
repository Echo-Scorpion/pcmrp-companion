"""Run compiled Framework request-policy fixtures without installing IIS."""

import json
import subprocess
import tempfile
import unittest
from pathlib import Path

FIXTURE = (
    Path(__file__).resolve().parent
    / "iis-tests/bin/Release/net481/Pcmrp.IisBridgeTests.exe"
)


class IisTests(unittest.TestCase):
    def test_separate_enrollment_and_bounded_audience_without_store_access(self):
        self.assertTrue(
            FIXTURE.is_file(),
            "Build the Framework adapter fixture before running checks",
        )
        with tempfile.TemporaryDirectory(prefix="pcmrp-enrollment-") as root:
            result = subprocess.run(
                [str(FIXTURE), "--enrollment", root],
                capture_output=True,
                check=False,
                timeout=5,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        self.assertIn(b"39 enrollment checks passed", result.stdout)

    def test_service_read_routes_and_commands(self):
        result = subprocess.run(
            [str(FIXTURE), "--service"],
            capture_output=True,
            check=False,
            timeout=12,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        # Compare the independently exercised adapter with the published contract.
        # Count alone would miss a route swap or a read classified as a command.
        contract = (
            Path(__file__).resolve().parents[3] / "contracts/service/openapi.json"
        )
        operations = json.loads(contract.read_text(encoding="utf-8"))["paths"]
        expected = []
        for path, methods in operations.items():
            for verb, operation in methods.items():
                headers = {
                    param.get("name") for param in operation.get("parameters", [])
                }
                binding = "COMMAND" if "X-PCMRP-Command-Id" in headers else verb.upper()
                expected.append(f"route {binding} {path}")
        lines = result.stdout.decode("ascii").splitlines()
        self.assertCountEqual(
            [line for line in lines if line.startswith("route ")], expected
        )
        # Include rejections on each narrow surface, desktop-only routes,
        # identity checks and concurrent pollers, separately from unique API routes.
        self.assertIn(
            # Five invalid signature handoffs plus two phone-only routes rejected
            # by both desktop entry points, in addition to the earlier 132 checks.
            f"{len(expected) + 132 + 5 + 2 * 2} service adapter checks passed",
            result.stdout.decode("ascii"),
        )

    def test_policy_capacity_and_native_io_ownership(self):
        self.assertTrue(
            FIXTURE.is_file(),
            "Build the Framework adapter fixture before running checks",
        )
        result = subprocess.run(
            [str(FIXTURE)],
            capture_output=True,
            check=False,
            timeout=12,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        self.assertIn(b"25 adapter checks passed", result.stdout)

    def test_pilot_policy_capacity_and_native_io_ownership(self):
        self.assertTrue(
            FIXTURE.is_file(),
            "Build the Framework adapter fixture before running checks",
        )
        result = subprocess.run(
            [str(FIXTURE), "--pilot"],
            capture_output=True,
            check=False,
            timeout=12,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        self.assertIn(b"50 pilot adapter checks passed", result.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
