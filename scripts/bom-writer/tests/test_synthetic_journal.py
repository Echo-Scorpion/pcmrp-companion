"""Exercise journal replay on Windows without a provider, tables or a service."""

import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import pytest

SOURCE = Path(__file__).resolve().parents[1]
COMPILE = r"""
$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
. .\Framework451.ps1
$references = Get-BomFramework451Arguments @(
    'mscorlib','System','System.Core','System.Data','System.Web.Extensions','System.Xml'
)
$sources = @(Get-ChildItem -LiteralPath . -File -Filter '*.cs' | Sort-Object Name)
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
& $compiler @references /nologo /target:exe /platform:x86 /optimize+ /win32manifest:app.manifest `
    /main:Companion.BomWriter.SyntheticJournal "/out:$env:COMPANION_JOURNAL_TEST_OUTPUT" `
    @($sources.FullName) tests\SyntheticJournal.cs
exit $LASTEXITCODE
"""


def execute(argv, cwd, env):
    process = subprocess.run(
        argv,
        cwd=cwd,
        env=env,
        capture_output=True,
        timeout=60,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert process.returncode == 0, (process.stdout, process.stderr)
    return process.stdout.decode("ascii").strip()


@pytest.mark.skipif(
    os.name != "nt" or os.environ.get("PCMRP_SYNTHETIC_JOURNAL_TEST") != "1",
    reason="Opt-in native Windows Framework check on a fixed local drive",
)
@pytest.mark.timeout(150)
def test_deep_journals_keep_only_complete_receipts_on_retry(tmp_path):
    assert tmp_path.resolve(strict=True) == tmp_path
    with TemporaryDirectory(dir=tmp_path) as name:
        root = Path(name)
        assert root.resolve(strict=True) == root and not any(root.iterdir())
        fixture = root / "SyntheticJournal.exe"
        execute(
            ["pwsh.exe", "-NoProfile", "-NonInteractive", "-Command", COMPILE],
            SOURCE,
            os.environ | {"COMPANION_JOURNAL_TEST_OUTPUT": str(fixture)},
        )
        execute([str(fixture)], root, os.environ)
        folders = {folder for folder in root.iterdir() if folder != fixture}
        assert sorted(len(str(folder)) for folder in folders) == [188, 199, 211]
        operation = "12345678-1234-1234-1234-123456789012"
        for folder in folders:
            assert folder.is_dir() and folder.resolve(strict=True) == folder
            receipts = {
                folder / f"{operation}.{suffix}" for suffix in ("intent", "committed")
            }
            assert set(folder.iterdir()) == receipts
            for path in receipts:
                # Each receipt fits, but appending the old temporary suffix did not.
                assert (
                    len(str(path))
                    < 260
                    <= len(str(path)) + len("." + "f" * 32 + ".new")
                )
                assert path.read_bytes() == b"d" * 64
    assert not any(tmp_path.iterdir())
