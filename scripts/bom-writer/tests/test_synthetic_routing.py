"""Component edits on freshly created, synthetic FoxPro tables.

This is a NativeSession regression, independent of the broader qualification
with retired company indexes. No existing data, release manifest or application
entry point is supplied to the fixture program.
"""

from decimal import Decimal
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory

import pytest
from dbfread import DBF

SOURCE = Path(__file__).resolve().parents[1]
PROVIDER_SHA256 = "6C246C39A0DE062C6E238B788B050B226B8B1E03EDFD834C9010F3A1E5727BD5"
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
    /main:Companion.BomWriter.SyntheticRouting "/out:$env:COMPANION_ROUTING_TEST_OUTPUT" `
    @($sources.FullName) tests\SyntheticRouting.cs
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
    os.name != "nt" or os.environ.get("PCMRP_SYNTHETIC_ROUTING_TEST") != "1",
    reason="Opt-in Windows check using the pinned practice provider and fresh synthetic tables",
)
@pytest.mark.timeout(150)
def test_component_memos_neither_create_nor_modify_routing(tmp_path):
    assert tmp_path.resolve(strict=True) == tmp_path
    with TemporaryDirectory(dir=tmp_path) as area:
        verify_memos(Path(area))
    assert not any(tmp_path.iterdir())


def verify_memos(tmp_path):
    provider = (
        Path(os.environ["LOCALAPPDATA"])
        / "PCMRPCompanion/Rehearsals/engineering-bom-970p/direct-writer-qualification/bin/vfpoledb.dll"
    )
    assert tmp_path.resolve(strict=True) == tmp_path and not any(tmp_path.iterdir())
    assert provider.resolve(strict=True) == provider
    dll = tmp_path / provider.name
    shutil.copyfile(provider, dll)
    with dll.open("rb") as stream:
        assert hashlib.file_digest(stream, "sha256").hexdigest().upper() == PROVIDER_SHA256
    fixture = tmp_path / "SyntheticRouting.exe"
    execute(
        ["pwsh.exe", "-NoProfile", "-NonInteractive", "-Command", COMPILE],
        SOURCE,
        os.environ | {"COMPANION_ROUTING_TEST_OUTPUT": str(fixture)},
    )
    name = execute([str(fixture)], tmp_path, os.environ)
    assert re.fullmatch(r"synthetic-[a-f0-9]{32}", name)
    data = tmp_path / name
    assert data.resolve(strict=True) == data

    # Verify the physical rows independently of the C# readback. Even a
    # temporary insertion followed by a logical delete is a regression.
    headers = DBF(str(data / "RTMPLATE.DBF"))
    assert len(headers) == 2
    entry, empty = headers
    assert empty["BOMNO"] == "SYN-BLANK"
    assert [empty[f"COMMENT{n}"] for n in range(1, 21)] == [""] * 20
    assert entry["BOMNO"] == "SYN-OTHER"
    assert [entry[f"COMMENT{n}"] for n in range(1, 21)] == ["Start", *([""] * 18), "Finish"]
    rows = DBF(str(data / "BOM.DBF"))
    assert len(rows) == 3
    assert [
        (row["BOMNO"], row["KEYID"], row["ITEMNO"], Decimal(str(row["QTY"])), row["REFDESMEMO"])
        for row in rows
    ] == [
        ("SYN-FIRST", "ROW-FIRST", 10, Decimal("0.0950"), "Cut plate"),
        ("SYN-OTHER", "ROW-OTHER", 20, Decimal("1.2500"), "Check routing"),
        ("SYN-BLANK", "ROW-BLANK", 30, Decimal("2.0000"), "Blank header"),
    ]
