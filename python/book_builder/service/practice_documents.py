"""Optional signed, local-only document runtime for the detached synthetic rehearsal."""

import ctypes
import hashlib
import ntpath
import os
import re
import struct
import subprocess
import sys
from itertools import permutations
from pathlib import Path
from uuid import uuid4

from book_builder.bridge_assertions import valid_sid
from book_builder.contract_json import read_object
from book_builder.pilot.enrollment_files import read_bytes

from .bom_direct_transport import local_path
from .document_execution import DocumentExecution
from .practice_source import practice_port
from .report_service import ReportService
from .runtime_documents import HostReports, ReportRuntimeConfig

_SCHEMA = "companion-practice-documents-1"
_HOST = "document-host/Pcmrp.DocumentWorkerHost.exe"
_WORKER = "document-worker/DocumentWorker.exe"
_REQUIRED = (
    _HOST,
    _HOST + ".config",
    _WORKER,
    "document-worker/_internal/python313.dll",
    "document-worker/_internal/base_library.zip",
    "document-worker/_internal/VCRUNTIME140.dll",
)
_MANIFEST = "practice-documents.json"
_SIGNATURE = "practice-documents.signed.json"

# The single-file practice worker must not load a script from a writable checkout.
# Keep these functions in sync with scripts/release/companion/{ReleaseManifest,ReleaseAuthenticode}.ps1.
# Rust has already authenticated CompanionPractice.exe against its own desktop signer.
_VERIFY = r"""
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1')
Add-Type -AssemblyName System.Security
function Get-CompanionCertificatePin($Certificate) {
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($algorithm.ComputeHash($Certificate.RawData)).Replace('-', '') }
    finally { $algorithm.Dispose() }
}
# Use Windows' SIP verification for the exact file. Only the dedicated private root may be untrusted.
function Assert-CompanionAuthenticode([string]$Path,[string]$ExpectedPin) {
    $ErrorActionPreference='Stop'
    $signature=Get-AuthenticodeSignature -LiteralPath $Path
    $cert=$signature.SignerCertificate
    if (-not $cert -or (Get-CompanionCertificatePin $cert) -cne $ExpectedPin -or
        '1.3.6.1.5.5.7.3.3' -notin @($cert.EnhancedKeyUsageList.ObjectId) -or
        $cert.NotBefore.ToUniversalTime() -gt [DateTime]::UtcNow -or $cert.NotAfter.ToUniversalTime() -le [DateTime]::UtcNow) {
        throw 'The artifact was not signed by the enrolled, current Windows code signer.'
    }
    if ($signature.Status -eq 'Valid') { return }
    # Authenticode reports CERT_E_UNTRUSTEDROOT as UnknownError. Compare the OS-localized
    # message for its specific HRESULT. HashMismatch and every other error remain failures.
    $untrusted=(New-Object ComponentModel.Win32Exception(-2146762487)).Message.Trim()
    if ($cert.Subject -cne $cert.Issuer -or $signature.Status -ne 'UnknownError' -or $signature.StatusMessage.Trim() -cne $untrusted) {
        throw ('Windows rejected the Authenticode signature on '+[IO.Path]::GetFileName($Path)+'. '+$signature.StatusMessage)
    }
}
$cert = (Get-AuthenticodeSignature -LiteralPath $env:COMPANION_PRACTICE).SignerCertificate
if (-not $cert) { throw 'No practice publisher' }
$pin = Get-CompanionCertificatePin $cert
Assert-CompanionAuthenticode $env:COMPANION_PRACTICE $pin
Assert-CompanionAuthenticode $env:COMPANION_DOCUMENT_HOST $pin
Assert-CompanionAuthenticode $env:COMPANION_DOCUMENT_WORKER $pin
$cms = New-Object Security.Cryptography.Pkcs.SignedCms
$cms.Decode([Convert]::FromBase64String([Console]::In.ReadToEnd()))
if ($cms.SignerInfos.Count -ne 1) { throw 'Expected one release signer.' }
$signer = $cms.SignerInfos[0]
if ($signer.DigestAlgorithm.Value -ne '2.16.840.1.101.3.4.2.1' -or
    (Get-CompanionCertificatePin $signer.Certificate) -cne $pin) { throw 'Unrecognized release signer.' }
$cms.CheckSignature($true)
$body = $cms.ContentInfo.Content
[Console]::OpenStandardOutput().Write($body, 0, $body.Length)
"""


def _system_directory():
    system = ctypes.create_unicode_buffer(32768)
    if not ctypes.windll.kernel32.GetSystemDirectoryW(system, len(system)):
        raise ValueError("Unavailable system directory")
    return Path(system.value)


def _verify_publisher(root, envelope, manifest):
    """Only the signed content crosses back. Decode once, rejecting duplicate keys."""
    value = read_object(envelope)
    if value.keys() != {"signedRelease"} or not isinstance(value["signedRelease"], str) or not value["signedRelease"]:
        raise ValueError("Invalid document signature envelope")
    directory = _system_directory()
    shell = local_path(directory / "WindowsPowerShell/v1.0/powershell.exe")
    result = subprocess.run(
        [str(shell), "-NoProfile", "-NonInteractive", "-Command", _VERIFY],
        cwd=directory,
        env={
            "SystemRoot": str(directory.parent),
            "WINDIR": str(directory.parent),
            "PATH": str(directory),
            "PSModulePath": str(shell.parent / "Modules"),
            "COMPANION_PRACTICE": sys.executable,
            "COMPANION_DOCUMENT_HOST": str(root / _HOST),
            "COMPANION_DOCUMENT_WORKER": str(root / _WORKER),
        },
        input=value["signedRelease"].encode("ascii"),
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
        timeout=20,
        check=True,
    )
    expected = {"schema": _SCHEMA, "manifest_sha256": hashlib.sha256(manifest).hexdigest().upper()}
    if read_object(result.stdout) != expected:
        raise ValueError("Signed document manifest differs")


def _members(manifest, database):
    value = read_object(manifest)
    if (
        value.keys() != {"schema", "instance_id", "source_instance_id", "files"}
        or value["schema"] != _SCHEMA
        or value["instance_id"] != str(database.instance_id)
        or value["source_instance_id"] != str(database.source_instance)
        or not isinstance(value["files"], list)
        or not len(_REQUIRED) <= len(value["files"]) <= 10000
    ):
        raise ValueError("Document enrollment differs from practice")
    members = {}
    seen = set()
    total = 0
    for row in value["files"]:
        if not isinstance(row, dict) or row.keys() != {"path", "bytes", "sha256"}:
            raise ValueError("Invalid practice document entry")
        name, length, digest = row["path"], row["bytes"], row["sha256"]
        if (
            not isinstance(name, str)
            or (name not in {_HOST, _HOST + ".config", _WORKER} and not name.startswith("document-worker/_internal/"))
            or len(name) > 512
            or "\\" in name
            or ":" in name
            or any(not p or p.endswith((" ", ".")) or "~" in p or ntpath.isreserved(p) for p in name.split("/"))
            or name.casefold() in seen
            or type(length) is not int
            or not 0 <= length <= 256 * 1024 * 1024
            or not isinstance(digest, str)
            or not re.fullmatch(r"[A-F0-9]{64}", digest)
        ):
            raise ValueError("Invalid practice document entry")
        total += length
        seen.add(name.casefold())
        members[name] = (length, digest)
    if (
        total > 1024**3
        or any(name not in members or not members[name][0] for name in _REQUIRED)
        or any(
            not size and name.casefold().endswith((".dll", ".pyd", ".zip", ".exe"))
            for name, (size, _) in members.items()
        )
    ):
        raise ValueError("Missing or oversized practice document payload")
    return members


def _directory_descriptor(handle):
    # Ask for only the owner and DACL on this exact locked file object.
    api = ctypes.windll.advapi32
    descriptor = ctypes.c_void_p()
    file_object, owner_and_dacl = 1, 0x00000005
    error = api.GetSecurityInfo(
        ctypes.c_void_p(handle), file_object, owner_and_dacl, None, None, None, None, ctypes.byref(descriptor)
    )
    if error or not descriptor.value:
        raise ValueError("Cannot verify document directory permissions")
    try:
        size = api.GetSecurityDescriptorLength(descriptor)
        if not 20 <= size <= 65536:
            raise ValueError("Unexpected document directory descriptor")
        return ctypes.string_at(descriptor, size)
    finally:
        ctypes.windll.kernel32.LocalFree(descriptor)


def _check_access(descriptor, operator):
    """Require three explicit grants applying to this directory and its files."""
    if not valid_sid(operator) or len(descriptor) < 20:
        raise ValueError("Missing document directory authority")
    # A self-relative SECURITY_DESCRIPTOR holds offsets, never native pointers.
    revision, _, control, owner, _, _, dacl = struct.unpack_from("<BBHIIII", descriptor)
    required = 0x8000 | 0x1000 | 0x0004  # SELF_RELATIVE, DACL_PROTECTED, DACL_PRESENT
    if (
        revision != 1
        or control & required != required
        or control & 0x0008  # DACL_DEFAULTED
        or owner < 20
        or not 20 <= dacl <= len(descriptor) - 8
    ):
        raise ValueError("Unprotected document directory")

    def nt_sid(*parts):
        # SID revision 1, NT authority 5 (big endian), DWORD subauthorities.
        return bytes((1, len(parts))) + (5).to_bytes(6, "big") + struct.pack(f"<{len(parts)}I", *parts)

    def allow(sid, mask):
        # OBJECT_INHERIT keeps newly protected directories readable by the
        # loader. Every subdirectory must have its own protected descriptor.
        return struct.pack("<BBHI", 0, 1, 8 + len(sid), mask) + sid

    user = nt_sid(*map(int, operator.split("-")[3:]))
    if not descriptor.startswith(user, owner):
        raise ValueError("Document directory owner differs")
    reader = allow(user, 0x1200A9)  # ReadAndExecute + Synchronize
    system = allow(nt_sid(18), 0x1F01FF)  # LocalSystem FullControl
    # OWNER RIGHTS replaces implicit WRITE_DAC. The operator may remove a
    # *closed* private fixture but cannot grant new entries after verification.
    owner_rights = allow(bytes.fromhex("010100000000000304000000"), 0x130000)
    version, _, size, count, _ = struct.unpack_from("<BBHHH", descriptor, dacl)
    if (
        version not in (2, 4)
        or count != 3
        or dacl + size > len(descriptor)
        or descriptor[dacl + 8 : dacl + size]
        not in (b"".join(aces) for aces in permutations((reader, system, owner_rights)))
    ):
        raise ValueError("Unexpected document directory permissions")


def _lock(resources, path, *, directory=False, read_security=False):
    """Deny replacement through coordinator shutdown, including the worker's private DLLs."""
    import _winapi

    local_path(path, file=not directory)
    no_follow = 0x00200000
    backup_semantics = 0x02000000
    read_control = 0x00020000
    share_read, share_write = 1, 2
    access = _winapi.GENERIC_READ
    if directory:
        access = read_control if read_security else 0
    handle = _winapi.CreateFile(
        str(path),
        access,
        share_read | share_write if directory else share_read,
        0,
        _winapi.OPEN_EXISTING,
        no_follow | (backup_semantics if directory else 0),
        0,
    )
    resources.callback(_winapi.CloseHandle, handle)
    local_path(path, file=not directory)
    if directory and not path.is_dir():
        raise ValueError("Expected a local practice directory")
    return handle


def _payload(root, members, resources, operator):
    # Every directory and every file must belong to the signed tree. Never
    # recurse into discovered paths or follow a caller-provided destination.
    directories = {}
    for name in members:
        parent = Path(name)
        while len(parent.parts) > 1:
            child, parent = parent.name, parent.parent
            directories.setdefault(root / parent, set()).add(child)
    locked = {
        folder: (_lock(resources, folder, directory=True, read_security=True), directories[folder])
        for folder in sorted(directories)
    }
    for name, (size, expected) in members.items():
        path = root / name
        _lock(resources, path)
        if path.stat().st_size != size:
            raise ValueError("Document file length changed")
        with path.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest().upper() != expected:
                raise ValueError("Document file digest changed")
    _check_tree(locked, operator)
    return locked


def _check_tree(directories, operator):
    for folder, (handle, expected) in directories.items():
        _check_access(_directory_descriptor(handle), operator)
        remaining = expected.copy()
        for child in folder.iterdir():
            if child.name not in remaining:
                raise ValueError("Unexpected document file")
            remaining.remove(child.name)
        if remaining:
            raise ValueError("Missing document file")


class _PreviewExecution(DocumentExecution):
    """Use only cold starts. No standby, source interpreter, renderer or caller paths."""

    def __init__(self, config, directories, operator):
        super().__init__(config.host, config.executable, config.workspace)
        self._directories = directories
        self._instance = config.instance_id
        self._operator = operator

    def launch_cold(self, root, digest):
        if root.parent != self.workspace / self._instance.hex:
            raise ValueError("Unexpected document workspace")
        local_path(root)
        _check_tree(self._directories, self._operator)
        return super().launch_cold(root, digest)


def _present(path):
    try:
        path.lstat()
    except FileNotFoundError:
        return False
    return True


def stop_requested(root):
    return _present(root / "runtime/stop.request")


def check_supervision():
    """A frozen child of the supervised preview must be in that exact desktop's job."""
    token = os.environ.get("COMPANION_PRACTICE_JOB")
    if token is None:
        # Operators also run this worker independently under a test owner.
        return
    if not re.fullmatch(r"[a-f0-9]{32}", token):
        raise ValueError("Invalid practice supervision")
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    query = 0x0004
    kernel.OpenJobObjectW.restype = ctypes.c_void_p
    handle = kernel.OpenJobObjectW(query, False, ctypes.c_wchar_p("Local\\CompanionPractice-" + token))
    if not handle:
        raise ValueError("Missing practice supervision")
    try:
        # A one-file bootstrap may have spawned the inner process before
        # assignment. Do not open a database or run requests in that case.
        member = ctypes.c_int()
        current = ctypes.c_void_p(-1)
        if not kernel.IsProcessInJob(current, ctypes.c_void_p(handle), ctypes.byref(member)) or not member.value:
            raise ValueError("Practice supervision did not include the worker")
    finally:
        kernel.CloseHandle(ctypes.c_void_p(handle))


def _workspace(home):
    # Use the private preview home, independent of the deeper practice
    # company path. The Windows host must be able to write its exit receipt.
    workspace = home / "DocumentJobs"
    proof = workspace / ("0" * 32) / ("0" * 32) / "process.pending"
    if len(str(proof).encode("utf-16-le")) >= 260 * 2:
        raise ValueError("Practice document workspace is too long for the Windows host")
    return workspace


def enrolled_execution(root, database, port, resources, operator):
    home = Path(os.environ["LOCALAPPDATA"])
    # A desktop without a document job cannot adopt an enrollment that
    # appeared after it launched. A missing marker is an independent test.
    launch = os.environ.get("COMPANION_PRACTICE_JOB")
    supervised = launch not in (None, "without-documents")
    if home.parts[-4:] != ("PCMRPCompanion", "Rehearsals", "Companion-Preview", "Home"):
        if supervised:
            raise ValueError("Expected supervised practice documents")
        return None
    if root != home / "PCMRPCompanion/Rehearsals/engineering-bom-970p/walkthrough":
        raise ValueError("Unexpected detached practice root")
    backend = local_path(root / "backend")
    present = [_present(backend / name) for name in (_MANIFEST, _SIGNATURE)]
    if not any(present):
        if supervised:
            raise ValueError("Expected supervised practice documents")
        return None
    if launch == "without-documents":
        raise ValueError("Practice document supervision changed during startup")
    check_supervision()
    if (
        not all(present)
        or not getattr(sys, "frozen", False)
        or Path(sys.executable) != root / "CompanionPractice.exe"
        or port != practice_port(home)
        or _present(backend / "book-checklist.json")
        or _present(backend / "document-worker.json")
    ):
        raise ValueError("Invalid detached practice document enrollment")
    workspace = _workspace(home)
    for folder in (
        home,
        workspace,
        root,
        backend,
        root / "generations",
        root / "library",
        root / "library/generations",
        root / "library/publications",
        root / "runtime",
    ):
        _lock(resources, folder, directory=True)
    if stop_requested(root):
        raise ValueError("Practice document stop requested")
    for name in (_MANIFEST, _SIGNATURE, "operator.sid", "backend.json", "instance.id", "library.json"):
        _lock(resources, backend / name)
    _lock(resources, root / "CompanionPractice.exe")
    manifest = read_bytes(backend / _MANIFEST, 2 * 1024 * 1024)
    members = _members(manifest, database)
    directories = _payload(root, members, resources, operator)
    _verify_publisher(root, read_bytes(backend / _SIGNATURE, 65536), manifest)
    config = ReportRuntimeConfig(database.instance_id, root / _HOST, root / _WORKER, workspace)
    return _PreviewExecution(config, directories, operator)


def document_owner(root, database, execution, libraries, planner, resources):
    # Keep the coordinator's exclusive lease and document queries out of Inventory's pool.
    pool = resources.enter_context(database.pooled())
    with pool.connect() as connection:
        row = connection.execute(
            "SELECT baseline_source_id FROM companion_service.enrollment "
            "WHERE singleton AND instance_id=%s AND source_instance_id=%s",
            (database.instance_id, database.source_instance),
        ).fetchone()
    if not row or row["baseline_source_id"] != "synthetic-so1":
        raise ValueError("Practice documents require the synthetic pilot baseline")
    service = ReportService(
        pool,
        source_instance=database.source_instance,
        generations=local_path(root / "generations"),
        execution=execution,
        boot_id=uuid4(),
        libraries=libraries,
        book_planner=planner,
    )
    return HostReports(service, root / "runtime/stop.request")
