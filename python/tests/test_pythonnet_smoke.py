"""Smoke tests validating pythonnet + .NET printing on Python 3.13.

WPF assemblies (System.Printing, ReachFramework) live under
C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\WPF and are not on
pythonnet's default search path. We add that directory to sys.path
before calling clr.AddReference so the CLR can resolve them.
"""

import os
import sys

import pytest

WPF_DIR = os.path.join(
    os.environ.get("SystemRoot", r"C:\Windows"),
    "Microsoft.NET",
    "Framework64",
    "v4.0.30319",
    "WPF",
)


def _ensure_wpf_path():
    """Add the WPF assembly directory to sys.path if not already present."""
    if WPF_DIR not in sys.path:
        sys.path.append(WPF_DIR)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
class TestPythonnetSmoke:
    def test_import_clr(self):
        clr = pytest.importorskip("clr", reason="pythonnet not installed")
        assert clr is not None

    def test_load_system_printing(self):
        pytest.importorskip("clr", reason="pythonnet not installed")
        _ensure_wpf_path()
        import clr

        clr.AddReference("System.Printing")
        from System.Printing import LocalPrintServer

        server = LocalPrintServer()
        queues = list(server.GetPrintQueues())
        assert isinstance(queues, list)

    def test_stapling_enum_accessible(self):
        pytest.importorskip("clr", reason="pythonnet not installed")
        _ensure_wpf_path()
        import clr

        clr.AddReference("ReachFramework")
        from System.Printing import Stapling

        assert hasattr(Stapling, "StapleTopLeft")
