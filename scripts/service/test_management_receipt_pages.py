from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import shutil
import subprocess

import pytest


SHELL = shutil.which("powershell.exe") or shutil.which("pwsh")
SCRIPT = Path(__file__).with_name("Read-ManagementReceiptPage.ps1")
pytestmark = pytest.mark.skipif(SHELL is None, reason="PowerShell is required to read Windows backup receipts")


def page(folder, after=None, cutoff=None):
    args = [SHELL, "-NoProfile", "-NonInteractive", "-File", str(SCRIPT), "-Directory", str(folder), "-Limit", "2"]
    if after:
        args.extend(["-After", after])
    if cutoff:
        args.extend(["-CutoffUtc", cutoff])
    return subprocess.run(args, capture_output=True, timeout=30, check=True)


def write_receipt(folder, name, object_name=None):
    path = folder / f"companion-production-{name}.cloud.json"
    path.write_text(json.dumps({"source": {"file": f"companion-production-{object_name or name}.pmb"}}))
    return path


def test_pages_are_ordinal_and_share_one_snapshot(tmp_path):
    for name in ("c", "a", "b"):
        write_receipt(tmp_path, name)
    first = json.loads(page(tmp_path).stdout)
    assert [r["source"]["file"] for r in first["rows"]] == ["companion-production-a.pmb", "companion-production-b.pmb"]
    new = write_receipt(tmp_path, "b2")
    future = (datetime.now(timezone.utc) + timedelta(seconds=10)).timestamp()
    os.utime(new, (future, future))
    after = "companion-production-b.cloud.json"
    second = json.loads(page(tmp_path, after, first["cutoffUtc"]).stdout)
    assert second["cutoffUtc"] == first["cutoffUtc"]
    assert [r["source"]["file"] for r in second["rows"]] == ["companion-production-c.pmb"]
    end = json.loads(page(tmp_path, "companion-production-c.cloud.json", first["cutoffUtc"]).stdout)
    assert end["rows"] == []


def test_page_refuses_mismatched_object_names(tmp_path):
    write_receipt(tmp_path, "actual", object_name="different")
    with pytest.raises(subprocess.CalledProcessError) as error:
        page(tmp_path)
    assert b"Backup receipt filename differs" in error.value.stderr
