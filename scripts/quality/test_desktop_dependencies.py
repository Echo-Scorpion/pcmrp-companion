"""Exercise the coordinated desktop package update without installing a package."""

import json
import unittest
from pathlib import Path

APP = Path(__file__).resolve().parents[2] / "apps/aerial-book-builder"


class DesktopPackageTests(unittest.TestCase):
    def test_desktop_compilers_ship_their_own_declared_platform_versions(self):
        packages = json.loads((APP / "package-lock.json").read_text(encoding="utf-8"))["packages"]

        # Check the entire platform list, including the targets we cannot execute
        # on this host. Resolution here is a lockfile property only.
        for compiler, required in (
            ("esbuild", ("@esbuild/win32-x64", "@esbuild/linux-x64")),
            ("rollup", ("@rollup/rollup-win32-x64-msvc", "@rollup/rollup-linux-x64-gnu")),
        ):
            tool = packages[f"node_modules/{compiler}"]
            variants = {
                name: version
                for name, version in tool["optionalDependencies"].items()
                if name.startswith(f"@{compiler}/")
            }
            self.assertLessEqual(set(required), variants.keys())
            for name, requested in variants.items():
                installed = packages[f"node_modules/{name}"]
                self.assertEqual(installed["version"], requested, name)
                self.assertEqual(requested, tool["version"], name)
                if name in required:
                    self.assertEqual(installed["cpu"], ["x64"])
                    self.assertEqual(installed["os"], ["win32" if "win32" in name else "linux"])

    def test_desktop_routing_and_test_packages_resolve_as_a_consistent_set(self):
        def read(name):
            return packages[f"node_modules/{name}"]

        packages = json.loads((APP / "package-lock.json").read_text(encoding="utf-8"))["packages"]
        manifest = json.loads((APP / "package.json").read_text(encoding="utf-8"))
        for kind in ("dependencies", "devDependencies"):
            self.assertEqual(packages[""][kind], manifest[kind])

        self.assertEqual(read("react-router-dom")["dependencies"]["react-router"], read("react-router")["version"])
        self.assertEqual(read("vitest")["dependencies"]["@vitest/runner"], read("@vitest/runner")["version"])
        self.assertEqual(read("@vitest/coverage-v8")["peerDependencies"]["vitest"], read("vitest")["version"])

        # An isolated rollback to one previously replaced version must be
        # noticeable even when the declared ranges still allow an older build.
        before = {
            "rollup": "4.57.1",
            "esbuild": "0.27.3",
            "react-router-dom": "7.13.0",
            "react-router": "7.13.0",
            "vite": "7.3.1",
            "vitest": "4.0.18",
            "@vitest/coverage-v8": "4.0.18",
            "@vitest/runner": "4.0.18",
        }
        for name, old_version in before.items():
            self.assertNotEqual(read(name)["version"], old_version, name)
