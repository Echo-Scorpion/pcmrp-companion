"""Real Windows file acquisition with synthetic DBF-named byte fixtures only."""

import ctypes
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from contextlib import ExitStack
from pathlib import Path

import pytest
from capture_admission import review_capture

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows Framework reader")
SOURCE = Path(__file__).parent


@pytest.fixture(scope="session")
def binaries(tmp_path_factory):
    target = tmp_path_factory.mktemp("source-reader-build")
    compiler = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    if not compiler.is_file():
        pytest.skip("Installed .NET Framework C# compiler is unavailable")
    for name, main in (
        ("Reader", "Pcmrp.SourceReader.Program"),
        ("Fixture", "CaptureFixture"),
    ):
        subprocess.run(
            [
                str(compiler),
                "/nologo",
                "/target:exe",
                "/platform:x64",
                "/reference:System.Web.Extensions.dll",
                f"/main:{main}",
                f"/out:{target / (name + '.exe')}",
                *[
                    str(SOURCE / path)
                    for path in (
                        "SourceCapture.cs",
                        "Program.cs",
                        "RestrictedReader.cs",
                        "ReaderDesktop.cs",
                        "CaptureFixture.cs",
                    )
                ],
                str(SOURCE.parent / "service-bridge/service/OwnedWorker.cs"),
            ],
            check=True,
            capture_output=True,
            timeout=30,
        )
    return target


def fixture(binaries, *arguments):
    return subprocess.run(
        [str(binaries / "Fixture.exe"), *map(str, arguments)],
        capture_output=True,
        timeout=20,
        text=True,
        check=False,
    )


@pytest.fixture
def source(tmp_path):
    root = tmp_path / "source"
    root.mkdir()
    for table in ("PARTMAST", "BOM", "SALES", "PURCHASE"):
        (root / f"{table}.DBF").write_bytes((table + " synthetic rows").encode() * 50)
    return root


def test_capture_preserves_sources_and_copies_only_fixed_files(binaries, source, tmp_path):
    (source / "PARTMAST.FPT").write_bytes(b"synthetic memo")
    (source / "INVOICE.DBF").write_bytes(b"optional invoice")
    (source / "RTMPLATE.DBF").write_bytes(b"optional native BOM comments")
    (source / "PARTVEND.DBF").write_bytes(b"supplier relationships")
    (source / "ADDRBOOK.DBF").write_bytes(b"vendor identities")
    (source / "ADDRBOOK.FPT").write_bytes(b"unrelated memo")
    (source / "RTMPLATE.FPT").write_bytes(b"not an admitted routing table member")
    (source / "UNSELECTED.DBF").write_bytes(b"must not copy")
    before = {p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in source.iterdir()}
    output = tmp_path / "capture"
    assert fixture(binaries, "capture", source, output).returncode == 0
    result = json.loads((output / "complete.json").read_text())
    assert result["transactionalSnapshot"] is False
    assert result["backendPublished"] is False
    assert result["twoReadPassesMatched"] is True
    assert result["schema"] == "pcmrp-source-capture-2"
    assert len(result["files"]) == 9
    assert {"PARTVEND.DBF", "ADDRBOOK.DBF"} <= {item["name"] for item in result["files"]}
    assert not (output / "ADDRBOOK.FPT").exists()
    assert "RTMPLATE.DBF" in {item["name"] for item in result["files"]}
    assert not (output / "RTMPLATE.FPT").exists()
    for item in result["files"]:
        data = (output / item["name"]).read_bytes()
        assert data == before[item["name"]][0]
        assert item["bytes"] == len(data)
        assert item["sha256"] == hashlib.sha256(data).hexdigest().upper()
    assert not (output / "UNSELECTED.DBF").exists()
    assert before == {p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in source.iterdir()}


def test_csharp_capture_roundtrips_through_independent_python_review(binaries, source, tmp_path):
    output = tmp_path / "capture"
    assert fixture(binaries, "capture", source, output).returncode == 0
    receipt = json.loads((output / "complete.json").read_bytes())
    instance, capture, sid = (
        "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        "a" * 32,
        "S-1-5-21-1-2-3-1001",
    )
    # This fixture invokes the same byte acquirer, not Windows task enrollment.
    # Synthetic identity claims let the consumer verify the producer's actual
    # manifest, timestamp precision and byte/hash formats independently.
    receipt.update(
        instanceId=instance,
        captureId=capture,
        sid=sid,
        logonType=4,
        sessionId=0,
        elevated=False,
    )
    with ExitStack() as handles:
        streams = {item["name"]: handles.enter_context((output / item["name"]).open("rb")) for item in receipt["files"]}
        result = review_capture(
            json.dumps(receipt).encode(),
            streams,
            expected_instance=instance,
            expected_capture=capture,
            expected_sid=sid,
        )
    assert result["storedByteIdentityVerified"] is True
    assert result["backendPublished"] is False


def test_source_opens_do_not_request_write_access(binaries, source, tmp_path):
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_void_p,
    ]
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    handles = []
    try:
        for path in source.iterdir():
            # Permit read handles only. A request for source write access fails.
            handle = kernel.CreateFileW(str(path), 0x80000000, 1, None, 3, 0, None)
            assert handle != ctypes.c_void_p(-1).value
            handles.append(handle)
        assert fixture(binaries, "capture", source, tmp_path / "capture").returncode == 0
    finally:
        for handle in handles:
            kernel.CloseHandle(handle)


@pytest.mark.parametrize("name", ["PARTMAST", "BOM", "SALES", "PURCHASE"])
def test_missing_required_source_never_completes(binaries, source, tmp_path, name):
    (source / f"{name}.DBF").unlink()
    output = tmp_path / "capture"
    assert fixture(binaries, "capture", source, output).returncode == 1
    assert not output.exists()


def _mark_sparse(stream):
    import msvcrt
    from ctypes import wintypes

    control = ctypes.WinDLL("kernel32", use_last_error=True).DeviceIoControl
    control.argtypes = [
        wintypes.HANDLE,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
        ctypes.c_void_p,
    ]
    control.restype = wintypes.BOOL
    handle = msvcrt.get_osfhandle(stream.fileno())
    # FSCTL_SET_SPARSE, no input buffer. The stream owns this handle.
    if not control(
        handle, 0x900C4, None, 0, None, 0, ctypes.byref(wintypes.DWORD()), None
    ):
        raise ctypes.WinError(ctypes.get_last_error())


def _size_fixture(stream, length):
    """Reserve logical length for an empty test file without writing gigabytes of zeros."""
    if length > 1:
        try:
            _mark_sparse(stream)
        except OSError as error:
            if error.winerror not in (
                1,
                50,
            ):  # ERROR_INVALID_FUNCTION or ERROR_NOT_SUPPORTED
                raise
        else:
            # On Windows truncate can write every zero. Leave the middle unallocated.
            stream.seek(length - 1)
            stream.write(b"\0")
            stream.flush()
            assert os.fstat(stream.fileno()).st_size == length
            return
    stream.truncate(length)


def test_empty_fixture_keeps_its_apparent_length_and_zero_contents(tmp_path):
    import stat
    from ctypes import wintypes

    path = tmp_path / "stand-in"
    size = 1024 * 1024 + 1
    with path.open("xb") as stream:
        _size_fixture(stream, size)
    info = path.stat()
    assert info.st_size == size
    if info.st_file_attributes & stat.FILE_ATTRIBUTE_SPARSE_FILE:
        used = ctypes.WinDLL("kernel32", use_last_error=True).GetCompressedFileSizeW
        used.argtypes = [wintypes.LPCWSTR, ctypes.POINTER(wintypes.DWORD)]
        used.restype = wintypes.DWORD
        assert used(str(path), None) < size
    with path.open("rb") as stream:
        for offset in (0, size // 2, size - 1):
            stream.seek(offset)
            assert stream.read(1) == b"\0"
        assert stream.read(1) == b""


@pytest.mark.parametrize("error", [1, 50, 5])
def test_empty_fixture_falls_back_only_for_unsupported_storage(
    tmp_path, error, monkeypatch
):
    path = tmp_path / "stand-in"

    def unsupported(stream):
        assert stream.tell() == 0 and path.stat().st_size == 0
        raise ctypes.WinError(error)

    monkeypatch.setattr(sys.modules[__name__], "_mark_sparse", unsupported)
    with path.open("xb") as stream:
        if error == 5:
            with pytest.raises(OSError) as failure:
                _size_fixture(stream, 17)
            assert failure.value.winerror == error
        else:
            _size_fixture(stream, 17)
    assert path.read_bytes() == (b"" if error == 5 else bytes(17))


@pytest.mark.parametrize("length", [0, 256 * 1024 * 1024 + 1])
def test_length_bounds_fail_before_destination_creation(
    binaries, source, tmp_path, length
):
    with (source / "BOM.DBF").open("wb") as stream:
        _size_fixture(stream, length)
    output = tmp_path / "capture"
    result = fixture(binaries, "capture", source, output)
    assert result.returncode == 1
    assert "Source length outside the admitted bound." in result.stderr
    assert not output.exists()


@pytest.mark.parametrize("directory", [False, True])
def test_existing_destination_is_never_overwritten(binaries, source, tmp_path, directory):
    output = tmp_path / "capture"
    if directory:
        output.mkdir()
        retained = output / "retained"
    else:
        retained = output
    retained.write_bytes(b"keep")
    assert fixture(binaries, "capture", source, output).returncode == 1
    assert retained.read_bytes() == b"keep"


def test_directory_in_place_of_optional_file_is_rejected(binaries, source, tmp_path):
    (source / "INVOICE.DBF").mkdir()
    assert fixture(binaries, "capture", source, tmp_path / "capture").returncode == 1


@pytest.mark.parametrize("length, code", [(2, 1), (3, 0), (4, 1)])
def test_stream_must_match_declared_length(binaries, length, code):
    assert fixture(binaries, "hash", length).returncode == code


def test_retained_output_budget_includes_incomplete_attempts(binaries, tmp_path):
    output = tmp_path / "captures"
    output.mkdir()
    failed = output / "unfinished"
    failed.mkdir()
    with (failed / "partial.dbf").open("wb") as stream:
        _size_fixture(stream, 2 * 1024 * 1024 * 1024 + 1024 * 1024 + 1)
    result = fixture(binaries, "budget", output)
    assert result.returncode == 1
    assert "Retained capture budget exhausted." in result.stderr
    assert (failed / "partial.dbf").exists()


def test_preflight_budget_allows_two_retained_captures(binaries, tmp_path):
    # Two individually valid 600 MiB captures exceed the old one-capture
    # working limit. A keep-two cycle must be able to start its successor.
    for number in range(2):
        capture = tmp_path / f"{number:032x}"
        capture.mkdir()
        for table in ("PARTMAST", "BOM", "SALES"):
            with (capture / f"{table}.DBF").open("wb") as stream:
                _size_fixture(stream, 200 * 1024 * 1024)
        (capture / "complete.json").write_bytes(b"synthetic retained receipt")
    result = fixture(binaries, "budget", tmp_path)
    assert result.returncode == 0, result.stderr


def test_output_traversal_has_entry_limit(binaries, tmp_path):
    for number in range(257):
        (tmp_path / str(number)).touch()
    assert fixture(binaries, "budget", tmp_path).returncode == 1


@pytest.mark.parametrize("over_budget", [False, True])
def test_worker_retains_bounded_failure_even_when_capture_budget_exhausted(binaries, tmp_path, over_budget):
    reader = tmp_path / "Reader.exe"
    shutil.copyfile(binaries / "Reader.exe", reader)
    output = tmp_path / "captures"
    output.mkdir()
    partial = output / ("a" * 32)
    partial.mkdir()
    raw = partial / "PARTMAST.DBF"
    with raw.open("wb") as stream:
        _size_fixture(stream, 2 * 1024 * 1024 * 1024 + 1024 * 1024 + 1 if over_budget else 1)
    original = raw.stat()
    run = subprocess.run(
        [str(reader), "--invalid-fixture-argument"],
        capture_output=True,
        timeout=10,
        check=False,
    )
    assert run.returncode == 10
    failures = list(output.glob("failure-*.json"))
    assert len(failures) == 1
    assert failures[0].stat().st_size <= 8192
    failure = json.loads(failures[0].read_bytes())
    assert failure["stage"] == 10
    assert failure["errorType"] == "InvalidOperationException"
    assert set(failure) == {"schema", "stage", "errorType", "errorCode", "context", "observedAtUtc"}
    assert str(tmp_path) not in failures[0].read_text()
    assert not (partial / "complete.json").exists()
    assert raw.stat().st_size == original.st_size
    assert raw.stat().st_mtime_ns == original.st_mtime_ns


@pytest.mark.parametrize("count, existing_size, saved", [(31, 8192, True), (32, 1, False), (1, 8193, False)])
def test_worker_failure_diagnostics_have_separate_count_and_size_bounds(
    binaries, tmp_path, count, existing_size, saved
):
    reader = tmp_path / "Reader.exe"
    shutil.copyfile(binaries / "Reader.exe", reader)
    output = tmp_path / "captures"
    output.mkdir()
    retained = {}
    for number in range(count):
        path = output / f"failure-{number:032x}.json"
        path.write_bytes(b"x" * existing_size)
        retained[path] = path.read_bytes()
    run = subprocess.run(
        [str(reader), "--invalid-fixture-argument"],
        capture_output=True,
        timeout=10,
        check=False,
    )
    assert run.returncode == 10
    assert len(list(output.glob("failure-*.json"))) == count + int(saved)
    assert all(path.read_bytes() == data for path, data in retained.items())


def test_actual_logon_query_and_worker_reject_interactive_launch(binaries, source):
    context = fixture(binaries, "context")
    assert context.returncode == 0, context.stderr
    identity = json.loads(context.stdout)
    assert identity["logonType"] in range(2, 14)
    assert identity["logonType"] != 4, "Run this negative check outside a batch logon"
    configuration = binaries / "reader.json"
    configuration.write_text(
        json.dumps(
            {
                "schema": "pcmrp-source-reader-1",
                "host": identity["host"],
                "sid": identity["sid"],
                "instanceId": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
                "source": str(source),
            }
        )
    )
    try:
        run = subprocess.run(
            [str(binaries / "Reader.exe")],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        assert run.returncode == 22
        assert "retained attempts are not published" in run.stderr
        assert not (binaries / "captures").exists()
    finally:
        configuration.unlink()


def test_concurrent_source_change_prevents_completion(binaries, source, tmp_path):
    # A substantial first file gives an actual concurrent writer time to change
    # bytes repeatedly; this exercises the full two-pass reader, not a fake stat.
    target = source / "PARTMAST.DBF"
    with target.open("wb") as stream:
        stream.truncate(128 * 1024 * 1024)
    output = tmp_path / "capture"
    process = subprocess.Popen(
        [str(binaries / "Fixture.exe"), "capture", str(source), str(output)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    mutations = 0
    try:
        deadline = time.monotonic() + 10
        while process.poll() is None and time.monotonic() < deadline:
            if output.exists():
                with target.open("r+b") as stream:
                    stream.write(str(mutations).encode().ljust(32, b" "))
                    stream.flush()
                mutations += 1
            time.sleep(0.002)
        process.communicate(timeout=10)
        assert mutations > 0
        assert process.returncode == 1
        assert not (output / "complete.json").exists()
    finally:
        if process.poll() is None:
            process.kill()
            process.communicate(timeout=5)
