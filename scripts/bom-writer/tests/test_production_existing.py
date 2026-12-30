"""Exercise the production writer entry point against one detached 9.70P company."""

import ctypes
import json
import os
import shutil
import subprocess
from ctypes import wintypes
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from dbfread import DBF
from test_practice_writer import (
    PARENT,
    SOURCE,
    build,
    detached_company,
    digest_unrelated,
    proposal,
    qualification_files,
)
from test_practice_writer import (
    file_sha as sha,
)

pytestmark = pytest.mark.skipif(
    os.environ.get("PCMRP_BOM_WRITER_QUALIFICATION") != "1",
    reason="Requires the detached 9.70P company and pinned Microsoft VFPOLEDB",
)


def utc(value):
    return value.strftime("%Y-%m-%dT%H:%M:%SZ")


def enroll(original=None):
    root, default_original = qualification_files()
    original = original or default_original
    return _enroll_fixture(root, detached_company(original))


def _enroll_fixture(root, data):
    run = data.parent
    runs = root / "runs"
    assert data.name == "data" and run.parent == runs and data.resolve(strict=True) == data
    assert len(run.name) == 32 and all(c in "0123456789abcdef" for c in run.name)
    backend = run / "backend"
    journal = backend / "bom-writer-journal"
    journal.mkdir(parents=True)
    binary = backend / "bom-writer"
    signed = os.environ.get("PCMRP_TEST_WRITER_EXE")
    if signed:
        # Exercise the exact release artifacts in the detached enrollment without installing them.
        built = Path(signed).resolve(strict=True)
        assert built.name == "Pcmrp.BomWriter.exe" and sha(built) == os.environ["PCMRP_TEST_WRITER_SHA256"]
        provider = built.with_name("vfpoledb.dll")
        assert sha(provider) == "6C246C39A0DE062C6E238B788B050B226B8B1E03EDFD834C9010F3A1E5727BD5"
        binary.mkdir()
        for path in (built, provider):
            shutil.copyfile(path, binary / path.name)
    else:
        built = build(root, run)
        shutil.copytree(built.parent, binary)
    exe = binary / built.name
    volume = wintypes.DWORD()
    assert ctypes.windll.kernel32.GetVolumeInformationW(
        data.anchor, None, 0, ctypes.byref(volume), None, None, None, 0
    )
    sid = subprocess.check_output(
        [
            "pwsh",
            "-NoProfile",
            "-Command",
            "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
        ],
        text=True,
    ).strip()
    now = datetime.now(UTC)
    config = dict(
        schema="companion-bom-release-production-1",
        instance_id=str(uuid4()),
        source_instance_id=str(uuid4()),
        target_id=str(uuid4()),
        writer_sha256=sha(exe),
        data_path=str(data),
        data_identity=f"{volume.value:08X}:{data.stat().st_ino:016X}",
        service_sid=sid,
        window_start_utc=utc(now - timedelta(minutes=1)),
        window_end_utc=utc(now + timedelta(minutes=25)),
        allowed_parent=PARENT,
        company_label="Detached pc/MRP",
    )
    return data, exe, backend / "bom-release-production.json", config


def run(exe, manifest, operation, *, parent=PARENT, identity=None, **fields):
    req = dict(
        operation_id=str(identity or uuid4()),
        parent=parent,
        operation=operation,
        enrollment_sha256=sha(manifest),
    )
    req.update(fields)
    result = subprocess.run(
        [str(exe), "--production-existing"],
        input=json.dumps(req).encode(),
        capture_output=True,
        check=True,
        timeout=90,
    )
    reply = json.loads(result.stdout)
    assert reply["operation_id"] == req["operation_id"]
    return reply


def routine(config):
    return {
        key: value for key, value in config.items()
        if key not in ("allowed_parent", "window_start_utc", "window_end_utc")
    } | {"schema": "companion-bom-routine-production-1", "release_scope": "existing_bom"}


def open_pc_mrp_table(exe, data, mode="read"):
    # A separate native FoxPro work area can read, or hold an edit lock on the selected occurrence.
    code = """
using System;
using System.Data;
using System.Data.OleDb;
class Reader {
    static void Main(string[] args) {
        var cs = new OleDbConnectionStringBuilder { Provider = "VFPOLEDB.1", DataSource = args[0] };
        using (var c = new OleDbConnection(cs.ConnectionString)) {
            c.Open();
            using (var cmd = new OleDbCommand("EXECSCRIPT", c)) {
                cmd.CommandType = CommandType.StoredProcedure;
                string table = args[1].StartsWith("master-") ? "partmast" : "bom";
                string field = table == "partmast" ? "partno" : "bomno";
                string target = table == "partmast" ? "500165" : "616813";
                string select = "USE " + table + " SHARED IN 0\\r\\nSELECT " + table + "\\r\\n";
                cmd.Parameters.Add("script", OleDbType.LongVarChar).Value = select +
                    (args[1].EndsWith("read") ? "RETURN .T." :
                    "SET DELETED ON\\r\\nLOCATE FOR UPPER(ALLTRIM(" + field + "))=='" + target + "'\\r\\nRETURN FOUND() AND RLOCK()");
                if (!Convert.ToBoolean(cmd.ExecuteScalar())) Environment.Exit(2);
                Console.WriteLine("shared");
                if (Console.ReadLine() == "save" && args[1] == "edit") {
                    cmd.Parameters[0].Value = "REPLACE qty WITH qty+0.25 IN bom\\r\\nFLUSH FORCE\\r\\nRETURN .T.";
                    if (!Convert.ToBoolean(cmd.ExecuteScalar())) Environment.Exit(3);
                }
            }
        }
    }
}
"""
    src = exe.parent / "DetachedReader.cs"
    src.write_text(code)
    helper = exe.parent / "DetachedReader.exe"
    csc = Path(os.environ["SystemRoot"]) / "Microsoft.NET/Framework/v4.0.30319/csc.exe"
    subprocess.run(
        [
            str(csc),
            "/nologo",
            "/target:exe",
            "/platform:x86",
            "/r:System.Data.dll",
            f"/win32manifest:{SOURCE / 'app.manifest'}",
            f"/out:{helper}",
            str(src),
        ],
        check=True,
        timeout=45,
    )
    reader = subprocess.Popen(
        [str(helper), str(data), mode],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    assert reader.stdout.readline().strip() == "shared"
    return reader


def test_production_existing_scope_busy_recovery_and_native_readback():
    data, exe, manifest, config = enroll()

    def save(**changes):
        manifest.write_text(json.dumps(config | changes), encoding="utf-8")

    save()
    assert run(exe, manifest, "probe")["status"] == "available"
    for changes, code in [
        (dict(data_path=str(data.parent / "another-company")), "untrusted_target"),
        (dict(data_identity="00000000:0000000000000000"), "company_identity_changed"),
        (dict(service_sid="S-1-5-18"), "wrong_writer_identity"),
        (dict(writer_sha256="F" * 64), "writer_changed"),
        (
            dict(
                window_start_utc="2026-01-01T00:00:00Z",
                window_end_utc="2026-01-01T00:30:00Z",
            ),
            "maintenance_window_closed",
        ),
        (dict(window_end_utc="2099-12-31T23:59:59Z"), "invalid_window"),
    ]:
        save(**changes)
        assert run(exe, manifest, "probe")["code"] == code
    save()
    assert (
        run(exe, manifest, "probe", enrollment_sha256="A" * 64)["code"]
        == "enrollment_changed"
    )
    assert (
        run(exe, manifest, "inspect", parent="OTHER")["code"] == "parent_outside_window"
    )
    for operation in ("inspect_design", "create_design", "recover_design"):
        assert run(exe, manifest, operation)["code"] == "existing_bom_only"
    assert (
        run(exe, manifest, "inspect", data_path=str(data))["code"] == "invalid_fields"
    )

    reply = run(exe, manifest, "inspect")
    assert reply["status"] == "observed", reply
    before = reply["observed"]
    desired = proposal(before)
    op = uuid4()
    fields = dict(identity=op, expected=before, desired=desired)
    unrelated = digest_unrelated(data)
    assert (
        run(
            exe, manifest, "apply", expected=before, desired=dict(rows=[], header=None)
        )["code"]
        == "existing_bom_only"
    )
    reader = open_pc_mrp_table(exe, data)
    try:
        blocked = run(exe, manifest, "apply", **fields)
        assert (blocked["status"], blocked["code"]) == ("busy", "native_lock"), blocked
        assert not (manifest.parent / "bom-writer-journal" / f"{op}.intent").exists()
    finally:
        reader.communicate("\n", timeout=20)
    assert run(exe, manifest, "inspect")["observed"] == before
    assert run(exe, manifest, "apply", **fields)["status"] == "applied"
    assert run(exe, manifest, "recover", **fields)["status"] == "already_applied"
    assert run(exe, manifest, "apply", **fields)["status"] == "already_applied"
    assert (
        run(exe, manifest, "apply", expected=before, desired=desired)["status"]
        == "conflict"
    )
    save(target_id=str(uuid4()))
    assert run(exe, manifest, "recover", **fields)["code"] == "changed_operation"
    save()
    native = [r for r in DBF(str(data / "BOM.DBF")) if r["BOMNO"].strip() == PARENT]
    assert [
        (r["ITEMNO"], r["PARTNO"].strip(), r["QTY"])
        for r in native
        if r["PARTNO"].strip() == "500165"
    ] == [(30, "500165", 1.5)]
    headers = [
        r for r in DBF(str(data / "RTMPLATE.DBF")) if r["BOMNO"].strip() == PARENT
    ]
    assert len(headers) == 1 and headers[0]["COMMENT4"] == "KEEP TOGETHER"
    assert digest_unrelated(data) == unrelated


def test_routine_rejects_scope_expansion_and_defers_to_native_readers_and_editors():
    data, exe, manifest, config = enroll()
    config = routine(config)
    manifest.write_text(json.dumps(config), encoding="utf-8")
    assert run(exe, manifest, "probe")["status"] == "available"
    for op in ("apply_master", "create_design", "inspect_design", "recover_master"):
        assert run(exe, manifest, op)["code"] == "existing_bom_only"
    assert (
        run(exe, manifest, "inspect", convert_master={})["code"]
        == "outside_release_scope"
    )
    for override in (
        {"release_scope": "new_bom"},
        {"allowed_parent": "*"},
        {"window_end_utc": utc(datetime.now(UTC))},
    ):
        manifest.write_text(json.dumps(config | override), encoding="utf-8")
        assert run(exe, manifest, "probe")["status"] == "rejected"
    manifest.write_text(json.dumps(config), encoding="utf-8")
    before = run(exe, manifest, "inspect")["observed"]
    job = {"identity": uuid4(), "expected": before, "desired": proposal(before)}
    empty = job | {"desired": {"rows": [], "header": None}}
    assert run(exe, manifest, "apply", **empty)["code"] == "existing_bom_only"

    for mode in ("read", "master-edit", "edit"):
        other = open_pc_mrp_table(exe, data, mode)
        try:
            busy = run(exe, manifest, "apply", **job)
            assert (busy["status"], busy["code"]) == ("busy", "native_lock"), busy
            assert not (
                manifest.parent / "bom-writer-journal" / f"{job['identity']}.intent"
            ).exists()
        finally:
            other.communicate("save\n" if mode == "edit" else "\n", timeout=20)
            assert other.returncode == 0
    assert run(exe, manifest, "apply", **job)["status"] == "conflict"
    actual = run(exe, manifest, "inspect")["observed"]
    assert actual != before
    # A fresh approval explicitly incorporates the other user's edit.
    job = {"identity": uuid4(), "expected": actual, "desired": proposal(actual)}
    master_files = {p.name: sha(p) for p in data.glob("PARTMAST.*")}
    other = open_pc_mrp_table(exe, data, "master-read")
    try:
        assert run(exe, manifest, "apply", **job)["status"] == "applied"
        assert run(exe, manifest, "recover", **job)["status"] == "already_applied"
    finally:
        other.communicate("\n", timeout=20)
    assert {p.name: sha(p) for p in data.glob("PARTMAST.*")} == master_files
    assert (
        run(exe, manifest, "inspect")["observed"]
        == run(exe, manifest, "apply", **job)["observed"]
    )


@pytest.mark.parametrize("routine_delivery", [False, True])
def test_denied_acknowledgement_after_commit_recovers_same_operation(routine_delivery):
    data, exe, manifest, config = enroll()
    if routine_delivery:
        config = routine(config)
    root, _ = qualification_files()
    release_binary = exe.read_bytes()
    manifest.write_text(json.dumps(config), encoding="utf-8")
    before = run(exe, manifest, "inspect")["observed"]
    fields = dict(identity=uuid4(), expected=before, desired=proposal(before))

    # Only this disposable binary fails after the native transaction commits.
    fault_dir = data.parent / "fault"
    fault_dir.mkdir()
    faulty = build(root, fault_dir, fail_at="receipt_denied")
    shutil.copyfile(faulty, exe)
    manifest.write_text(
        json.dumps(config | {"writer_sha256": sha(exe)}), encoding="utf-8"
    )
    reply = run(exe, manifest, "apply", **fields)
    assert (reply["status"], reply["code"]) == ("recovery_required", "access_denied")
    assert not (
        manifest.parent / "bom-writer-journal" / f"{fields['identity']}.committed"
    ).exists()
    exe.write_bytes(release_binary)
    manifest.write_text(json.dumps(config), encoding="utf-8")
    verified = run(exe, manifest, "recover", **fields)
    assert verified["status"] == "already_applied"
    assert len(verified["observed"]["rows"]) == len(before["rows"]) + 1
    assert verified["observed"] == run(exe, manifest, "inspect")["observed"]


def test_signed_routine_enable_checkpoint_restore_and_close_with_part_master_open():
    signed = os.environ.get("PCMRP_TEST_WRITER_EXE")
    pin = os.environ.get("PCMRP_TEST_WRITER_PUBLISHER")
    if not signed or not pin:
        pytest.skip("Requires the signed candidate writer and enrolled publisher pin")
    data, exe, manifest, config = enroll()
    backup, restored = data.parent / "checkpoint", data.parent / "restore"
    kit = os.environ.get("PCMRP_TEST_HOST_KIT")
    scripts = Path(kit) / "scripts" / "bom-writer" if kit else SOURCE
    enrollment = scripts / "Set-ExistingBomReleaseWindow.ps1"
    snapshot = scripts / "Backup-ExistingBomRelease.ps1"
    common = ["-Detached", "-Backend", manifest.parent]
    identity = [
        "-DataPath",
        data,
        "-InstanceId",
        config["instance_id"],
        "-SourceInstanceId",
        config["source_instance_id"],
        "-TargetId",
        config["target_id"],
        "-PublisherSha256",
        pin,
        "-CompanyLabel",
        config["company_label"],
        "-BackupDirectory",
        backup,
    ]

    def invoke(script, *args, expect=0):
        # Windows PowerShell needs its own built-in modules, even when pytest is launched from pwsh.
        env = {
            key: value
            for key, value in os.environ.items()
            if key.upper() != "PSMODULEPATH"
        }
        proc = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-File", script, *args],
            text=True,
            capture_output=True,
            timeout=120,
            env=env,
            check=False,
        )
        assert proc.returncode == expect, (proc.stdout, proc.stderr)

    invoke(
        enrollment,
        "-Stage",
        *common,
        "-SignedPackageDirectory",
        Path(signed).parent,
        "-PublisherSha256",
        pin,
    )
    reader = open_pc_mrp_table(exe, data, "master-read")
    try:
        invoke(
            snapshot,
            "-RoutineExistingBom",
            *common,
            "-DataPath",
            data,
            "-BackupDirectory",
            backup,
        )
        invoke(
            snapshot,
            "-Detached",
            "-BackupDirectory",
            backup,
            "-RestoreToNewDirectory",
            restored,
        )
        assert {p.name for p in (restored / "data").iterdir()} == {
            "BOM.DBF",
            "BOM.FPT",
            "BOM.CDX",
            "BOMPROOT.IDX",
            "RTMPLATE.DBF",
            "RTMPLATE.CDX",
            "RTMPLATE.IDX",
        }
        invoke(
            enrollment,
            "-Open",
            *common,
            *identity,
            "-AllowedParent",
            PARENT,
            "-WindowMinutes",
            "10",
            expect=1,
        )
        assert not manifest.exists()
        invoke(enrollment, "-EnableRoutine", *common, *identity)
        assert json.loads(manifest.read_text()) == routine(config)
        assert run(exe, manifest, "inspect")["status"] == "observed"
        invoke(enrollment, "-Close", *common)
        assert not manifest.exists()
    finally:
        reader.communicate("\n", timeout=20)


def test_routine_recovers_before_commit_after_losing_the_native_process():
    data, exe, manifest, config = enroll()
    config = routine(config)
    manifest.write_text(json.dumps(config), encoding="utf-8")
    root, _ = qualification_files()
    original = exe.read_bytes()
    before = run(exe, manifest, "inspect")["observed"]
    identity = str(uuid4())
    fields = {"expected": before, "desired": proposal(before)}
    fault_dir = data.parent / "fault"
    fault_dir.mkdir()
    shutil.copyfile(build(root, fault_dir, fail_at="partial"), exe)
    manifest.write_text(
        json.dumps(config | {"writer_sha256": sha(exe)}), encoding="utf-8"
    )
    req = {
        "operation_id": identity,
        "operation": "apply",
        "parent": PARENT,
        "enrollment_sha256": sha(manifest),
        **fields,
    }
    failed = subprocess.run(
        [exe, "--production-existing"],
        input=json.dumps(req).encode(),
        capture_output=True,
        timeout=90,
        check=False,
    )
    assert failed.returncode in (-1, 4294967295), (failed.stdout, failed.stderr)
    exe.write_bytes(original)
    manifest.write_text(json.dumps(config), encoding="utf-8")
    recovered = run(exe, manifest, "recover", identity=identity, **fields)
    assert (recovered["status"], recovered["code"], recovered["observed"]) == (
        "observed",
        "rolled_back",
        before,
    )
    assert run(exe, manifest, "apply", identity=identity, **fields)["status"] == "applied"
    assert run(exe, manifest, "recover", identity=identity, **fields)["status"] == "already_applied"
