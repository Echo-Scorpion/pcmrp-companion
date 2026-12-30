"""Native Job/result binding using an inert export child, never service control."""

import json
import os
import shutil
import subprocess
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

import pytest

from pilot_tests.test_boot_history import stopped_host  # noqa: F401
from pilot_tests.test_native_commands import NATIVE


@pytest.fixture(scope="module")
def inert_backup_child(tmp_path_factory):
    compiler = Path(os.environ.get("WINDIR", "missing")) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    if not compiler.is_file() or not NATIVE.is_file():
        pytest.skip("Built native setup host and Framework compiler required")
    root = tmp_path_factory.mktemp("inert-backup-child")
    source = root / "inert.cs"
    source.write_text("""using System.IO;
class Inert {
    static int Main(string[] args) {
        string root = Directory.GetCurrentDirectory(), request = null;
        for (int i=0; i<args.Length-1; i++) if(args[i]=="--request") request=args[i+1];
        string directory=Path.Combine(root,"admin","operations",request);
        Directory.CreateDirectory(Path.Combine(directory,"archive"));
        foreach(string name in new[]{"manifest.json","data.dump"})
            File.Copy(Path.Combine(root,name),Path.Combine(directory,"archive",name));
        File.WriteAllText(Path.Combine(directory,"operation.json"),
            File.ReadAllText(Path.Combine(root,"result.json")).Replace("REQUEST",request));
        return 0;
    }
}""")
    executable = root / "PilotBackendEnrollment.exe"
    subprocess.run(
        [str(compiler), "/nologo", "/target:exe", f"/out:{executable}", str(source)],
        capture_output=True,
        check=True,
        timeout=20,
    )
    return executable


@pytest.mark.parametrize(
    "fault",
    [
        None,
        "request",
        "instance",
        "schema",
        "synthetic",
        "boot",
        "cleanup",
        "package",
        "manifest",
        "archive",
        "size",
        "extra",
    ],
)
def test_native_export_binds_child_files_to_request_and_cleanup(stopped_host, inert_backup_child, fault):  # noqa: F811
    root, instance, boot = stopped_host
    for name in ("admin/temp", "admin/operations", "enrollment"):
        (root / name).mkdir(exist_ok=True)
    shutil.copy2(inert_backup_child, root / "enrollment/PilotBackendEnrollment.exe")
    (root / "ownership.json").write_text(json.dumps({"packageIdentity": "A" * 64}))
    (root / "manifest.json").write_bytes(b"inert manifest")
    (root / "data.dump").write_bytes(b"inert archive")
    result = {
        "schema": "pilot-backup-export-1",
        "synthetic": True,
        "instanceId": str(instance),
        "requestId": "REQUEST",
        "appBootToken": boot.hex,
        "appCleanupSha256": sha256((root / "runtime/supervisor.json").read_bytes()).hexdigest().upper(),
        "packageIdentity": "A" * 64,
        "manifestSha256": sha256(b"inert manifest").hexdigest().upper(),
        "archiveSha256": sha256(b"inert archive").hexdigest().upper(),
        "archiveBytes": len(b"inert archive"),
    }
    changes = {
        "request": ("requestId", uuid4().hex),
        "instance": ("instanceId", str(uuid4())),
        "schema": ("schema", "other"),
        "synthetic": ("synthetic", 1),
        "boot": ("appBootToken", uuid4().hex),
        "cleanup": ("appCleanupSha256", "B" * 64),
        "package": ("packageIdentity", "B" * 64),
        "manifest": ("manifestSha256", "B" * 64),
        "archive": ("archiveSha256", "B" * 64),
        "size": ("archiveBytes", True),
        "extra": ("extra", True),
    }
    if fault:
        key, value = changes[fault]
        result[key] = value
    (root / "result.json").write_text(json.dumps(result))
    request = uuid4().hex
    command = [str(NATIVE), "--root", str(root), "--operation", "ExportBackup", "--request", request]
    completed = subprocess.run(command, capture_output=True, timeout=15)
    directory = root / "admin/operations" / request
    assert completed.returncode == (0 if fault is None else 1)
    assert (directory / "setup.launch").is_file()
    assert (directory / "archive/data.dump").read_bytes() == b"inert archive"
    receipt = json.loads((directory / "setup.result.json").read_text())
    assert receipt["exitCode"] == 0 and receipt["jobEmpty"] is True and receipt["forcedStop"] is False
    if fault is not None:
        assert receipt["operationSha256"] is None
    if fault is None:
        assert receipt["operation"] == "ExportBackup" and receipt["jobEmpty"] is True and receipt["forcedStop"] is False
        assert receipt["operationSha256"] == sha256((directory / "operation.json").read_bytes()).hexdigest().upper()
        assert subprocess.run(command, capture_output=True, timeout=10).returncode == 1
