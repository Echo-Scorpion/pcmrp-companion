"""An isolated service and Windows practice session for the shared MRP scenario."""

import base64
import hashlib
import json
import os
import re
import secrets
import shutil
import socket
import stat
import subprocess
import sys
import time
from contextlib import closing, contextmanager
from dataclasses import asdict, dataclass, replace
from functools import partial
from pathlib import Path
from uuid import uuid4

import dbf
import pytest
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from book_builder.pilot.enrollment_files import write_new
from book_builder.service import practice_operator, practice_source
from book_builder.service.admission import CONTRACT
from book_builder.service.api import InventoryOperations
from book_builder.service.bom_direct_transport import local_path, require_system_drive
from book_builder.service.database import ServiceRuntimeDatabase
from book_builder.service.document_execution import DocumentExecution
from book_builder.service.enrollment import Baseline, create_service_database
from book_builder.service.host_configuration import read_library_configuration
from book_builder.service.policy_values import PolicyValues
from book_builder.service.report_service import ReportService
from book_builder.service.runtime_documents import HostReports
from pilot_tests.conftest import OwnedCluster, _cluster_lifetime, _owned_postgres
from pilot_tests.test_individual_service import published_library
from pilot_tests.test_service_policy import ADMIN, OPERATOR, baseline
from tests.test_source_generation import source_files, write_table
from tests.test_supplier_terms import ADDRESS, relationship

MISSING_DRAWING = "PILOT-NODRAW"
WALKTHROUGH = Path("PCMRPCompanion/Rehearsals/engineering-bom-970p/walkthrough")
PREVIEW_HOME = Path("PCMRPCompanion/Rehearsals/Companion-Preview/Home")
REPO = Path(__file__).resolve().parents[2]


def build_document_host(destination):
    """Compile only the repository's bounded .NET job owner. No installer or online restore."""
    # Windows services Framework files via WinSxS hard links. Check the system directory here.
    compiler = local_path(Path(os.environ["SystemRoot"]) / "Microsoft.NET/Framework64/v4.0.30319") / "csc.exe"
    if not local_path(destination).is_relative_to(local_path(Path(os.environ["TEMP"]))):
        raise ValueError("Use local scratch for the document host")
    host = destination / "Pcmrp.DocumentWorkerHost.exe"
    if os.path.lexists(host):
        raise FileExistsError("A fresh document host location is required")
    bridge = REPO / "scripts/probes/service-bridge/service"
    documents = REPO / "scripts/service/document-worker"
    subprocess.run(
        [
            str(compiler),
            "/noconfig",
            "/nologo",
            "/target:exe",
            "/warnaserror",
            f"/out:{host}",
            "/reference:System.Web.Extensions.dll",
            "/reference:System.Core.dll",
            "/reference:System.dll",
            *[str(bridge / name) for name in ("OwnedWorker.cs", "HostFiles.cs", "FiniteWorker.cs")],
            str(documents / "DocumentWorkerHost.cs"),
            str(documents / "DocumentStandby.cs"),
        ],
        cwd=destination,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        timeout=60,
        check=True,
    )
    return host


def _library(home, root, database):
    # The source test reader constructs and publishes a local one-page COMP.pdf in memory.
    # No real library, provider or access token is involved.
    with pytest.MonkeyPatch.context() as patch:
        publication, _, _ = published_library(database, home, patch)
    shutil.copytree(publication.root, root / "library")
    enrollment = {
        "schema": "companion-library-enrollment-1",
        "instance_id": str(database.instance_id),
        **asdict(publication.resource),
    }
    write_new(root / "backend/library.json", json.dumps(enrollment).encode())


def _seed(company):
    """The SO1 example also used by the production planning and document tests."""
    source_files(
        company,
        root_description="Synthetic aerial",
        extra_parts=[
            dict(PARTNO="PILOT-STOCK", PART_ASSY="P", ONHAND=12, AREA2QTY=3, PORATIO=1, UNIT="EA", POUNIT="EA"),
            # A stocked assembly, forced into the Book only. It creates no additional shortage.
            dict(PARTNO=MISSING_DRAWING, PART_ASSY="A", ONHAND=1, PORATIO=1, UNIT="EA", POUNIT="EA"),
        ],
        extra_bom_lines=[dict(BOMNO="UTLN-TEST", PARTNO=MISSING_DRAWING, ITEMNO="002", QTY=1)],
    )
    write_table(company, "INVOICE", "SONO C(20)", [])
    fields = "; ".join(["BOMNO C(31)"] + [f"COMMENT{i} C(78)" for i in range(1, 21)])
    with dbf.Table(str(company / "RTMPLATE.DBF"), fields, codepage="cp1252") as table:
        table.append({"BOMNO": "UTLN-TEST"})
    write_table(
        company,
        "PARTVEND",
        "PARTNO C(16); VENDID C(9); VENDNAME C(41); VENDPN C(30); VENDCURNCY C(10); "
        "VENDLEAD N(6,3); PRICEDATE D; PREFER N(3,0); "
        + "; ".join(f"QTYL{i} N(13,3)" for i in range(2, 16))
        + "; "
        + "; ".join(f"STDCOST{i} N(14,6)" for i in range(1, 16)),
        [relationship(PARTNO="COMP", VENDID="V1")],
    )
    write_table(company, "ADDRBOOK", "ID C(9); NAME C(41); TYPE C(3); STATUS C(3); TERMS C(20)", [ADDRESS])


class Desktop:
    def __init__(self, session):
        self.call = session.call
        self.context = {"instance_id": str(session.database.instance_id), "actor_sid": session.sid}

    def post(self, path, body, *, command_id="", status=200):
        reply = self.call(
            "service.http",
            {
                "method": "POST",
                "path": path,
                "body": json.dumps(body, allow_nan=False),
                "contentType": "application/json",
                "contract": CONTRACT,
                "cursor": "",
                "commandId": command_id,
            },
        )
        answer = json.loads(base64.b64decode(reply["bodyBase64"], validate=True))
        if reply["status"] != status:
            raise AssertionError(f"{path} returned {reply['status']} ({answer.get('error')})")
        return answer

    def run_job(self, section, action, body):
        queued = self.post(f"/{section}/{action}", body, command_id=str(uuid4()))
        operation = "table" if action == "bom" else action
        assert queued["state"] == "queued" and queued["operation"] == operation
        assert queued["context"] == self.context
        end = time.monotonic() + 135
        while time.monotonic() < end:
            job = self.post(f"/{section}/job-status", {"job_id": queued["job_id"]})
            assert job["job_id"] == queued["job_id"] and job["operation"] == operation
            assert job["context"] == self.context
            if job["state"] == "completed":
                assert job["error"] is None
                return job
            if job["state"] not in ("queued", "running"):
                raise AssertionError(f"{section} {action} failed ({job['error']})")
            time.sleep(0.15)
        raise TimeoutError(f"No result for {section} {action}")


def _files(tree):
    """Check each private file. Never follow a junction while copying a fixture."""

    def fail(error):
        raise error

    hashes = {}
    for folder, directories, files in local_path(tree).walk(on_error=fail):
        for name in directories + files:
            path = folder / name
            metadata = path.lstat()
            if metadata.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                raise ValueError("A backup path is redirected")
            if name not in directories:
                if metadata.st_nlink != 1 or not stat.S_ISREG(metadata.st_mode):
                    raise ValueError("Backup requires ordinary private files")
                with path.open("rb") as stream:
                    hashes[path.relative_to(tree)] = hashlib.file_digest(stream, "sha256").digest()
    return hashes


@dataclass(frozen=True)
class Backup:
    directory: Path
    files: dict
    cluster: OwnedCluster
    database: ServiceRuntimeDatabase

    @contextmanager
    def open(self, root):
        if self.directory != self.cluster.root.parent / "backup" or not self.directory.is_relative_to(
            local_path(Path(os.environ["TEMP"]))
        ):
            raise ValueError("Expected this pilot's local backup")
        if _files(self.directory) != self.files:
            raise ValueError("Pilot backup changed")
        for name in ("generations", "library", "documents", "database"):
            shutil.copytree(self.directory / name, root / name)
        shutil.copytree(self.directory / "UTEM-Practice", root.parent / "UTEM-Practice")
        shutil.copyfile(self.directory / "library.json", root / "backend/library.json")
        # Do not reuse the original port, pg_ctl logs or control channel.
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        restored = OwnedCluster(
            make_conninfo(self.cluster.conninfo, port=port),
            uuid4(),
            self.cluster.executable,
            root / "database",
            dict(os.environ),
        )
        subprocess.run(
            [str(Path(restored.executable).with_name("pg_verifybackup.exe")), str(restored.root / "data")],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=90,
            check=True,
        )
        with _cluster_lifetime(restored, port, "pcmrp.service_bootstrap") as running:
            yield running


@dataclass(frozen=True)
class Pilot:
    root: Path
    database: ServiceRuntimeDatabase
    cluster: OwnedCluster

    def _ensure_open(self):
        if Path(os.environ.get("LOCALAPPDATA", "")) / WALKTHROUGH != self.root:
            raise ValueError("The disposable practice session has ended")
        local_path(self.root / "backend/backend.json", file=True)

    def input_hashes(self):
        self._ensure_open()
        return _files(self.root.parent / "UTEM-Practice")

    def backup(self):
        self._ensure_open()
        if self.cluster.control("status") != 0:
            raise RuntimeError("The pilot database is not running")
        directory = self.root / "backup"
        directory.mkdir()
        options = conninfo_to_dict(self.cluster.conninfo)
        (directory / "database").mkdir()
        subprocess.run(
            [
                str(Path(self.cluster.executable).with_name("pg_basebackup.exe")),
                "--no-password",
                "--dbname",
                make_conninfo(**{k: v for k, v in options.items() if k != "password"}),
                "--checkpoint=fast",
                "--wal-method=stream",
                "--pgdata",
                str(directory / "database/data"),
            ],
            env=self.cluster.environment | {"PGPASSWORD": options["password"]},
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=120,
            check=True,
        )
        for tree in (
            self.root / "generations",
            self.root / "library",
            self.root / "documents",
            self.root.parent / "UTEM-Practice",
        ):
            _files(tree)
            shutil.copytree(tree, directory / tree.name)
        shutil.copyfile(local_path(self.root / "backend/library.json", file=True), directory / "library.json")
        return Backup(directory, _files(directory), self.cluster, self.database)

    @contextmanager
    def documents(self, host):
        """Enroll the real service queue only inside this source-process fixture."""
        self._ensure_open()
        work = local_path(self.root / "documents")
        execution = DocumentExecution(
            host, Path(sys.executable), work, source_entry=REPO / "scripts/service/document-worker/worker_entry.py"
        )
        service = ReportService(
            self.database,
            source_instance=self.database.source_instance,
            generations=self.root / "generations",
            execution=execution,
            boot_id=uuid4(),
            libraries=read_library_configuration(self.root, self.database.instance_id),
        )
        with closing(HostReports(service, work / "stop.request")) as reports, pytest.MonkeyPatch.context() as patch:
            reports.start()
            patch.setattr(practice_operator, "InventoryOperations", partial(InventoryOperations, reports=service))
            yield
            reports.check_running()

    @contextmanager
    def session(self, *, wrong_operator=False):
        self._ensure_open()
        with pytest.MonkeyPatch.context() as patch:
            if wrong_operator:
                patch.setattr(practice_operator, "current_sid", lambda: OPERATOR.sid)
            with closing(practice_operator.PracticeSession()) as session:
                yield Desktop(session)


class _Directories:
    def __init__(self, root):
        self.root = root

    def mktemp(self, name):
        if name != "owned-service-postgres":
            raise ValueError("Expected a disposable service cluster")
        folder = self.root / "database"
        folder.mkdir()
        return folder


@contextmanager
def new_pilot(home, *, restore=None, signed=False):
    """Require a fresh local directory. Never attach to an existing practice or service database."""
    scratch = local_path(Path(os.environ["TEMP"]))
    require_system_drive(home, scratch.drive)
    if not home.is_relative_to(scratch) or home == scratch:
        raise ValueError("Use a new directory under local scratch")
    if signed:
        run = home.relative_to(scratch).parts[0]
        if restore is not None or not re.fullmatch(r"mrp-[a-f0-9]{12}", run) or home != scratch / run / PREVIEW_HOME:
            raise ValueError("Use a fresh preview profile")
    local_path(home.parent)
    home.mkdir()
    root = home / WALKTHROUGH
    backend = root / "backend"
    backend.mkdir(parents=True)
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("LOCALAPPDATA", str(home))
        (home / "roaming").mkdir()
        patch.setenv("APPDATA", str(home / "roaming"))
        patch.setenv("PCMRP_DATA_PATH", str(home / "absent-source"))
        binaries = Path(os.environ["ProgramFiles"]) / "PostgreSQL/17/bin"
        try:
            for binary in ("pg_ctl.exe", "initdb.exe", "pg_basebackup.exe", "pg_verifybackup.exe"):
                local_path(binaries / binary, file=True)
        except FileNotFoundError:
            pytest.skip("The Windows practice PostgreSQL 17 tools are required")
        patch.setenv("PATH", str(binaries), prepend=os.pathsep)
        for key in list(os.environ):
            if key.startswith("PG"):
                patch.delenv(key)
        owner = (
            _owned_postgres(_Directories(root), kind="service", initialization_seconds=180, detached_preview=signed)
            if restore is None
            else restore.open(root)
        )
        with owner as cluster:
            port = int(conninfo_to_dict(cluster.conninfo)["port"])
            if signed:
                # The independently packaged worker performs the same checks in
                # its own process. No identity or port override enters that process.
                sid = practice_operator.current_sid()
                if practice_source.practice_port(home) != port or port != 15443:
                    raise ValueError("Wrong signed preview database port")
            else:
                sid = ADMIN.sid
                patch.setattr(practice_operator, "current_sid", lambda: ADMIN.sid)
                patch.setattr(practice_source, "practice_port", lambda _: port)
                patch.setattr(practice_operator, "practice_port", lambda _: port)
            if restore is None:
                (root / "generations").mkdir()
                (root / "documents").mkdir()
                values = baseline().model_dump()
                values["overrides"] += (
                    dict(
                        part_number=MISSING_DRAWING,
                        ticket_type="FAB",
                        has_print=True,
                        print_file=None,
                        locate="",
                        notes="",
                        is_raw_material=0,
                    ),
                )
                policy = PolicyValues.model_validate(values)
                database = create_service_database(
                    cluster.conninfo,
                    bootstrap_token=cluster.bootstrap_token,
                    instance_id=uuid4(),
                    source_instance=uuid4(),
                    administrator_sid=sid,
                    runtime_password=secrets.token_urlsafe(48),
                    baseline=Baseline(source_id="synthetic-so1", capture_sha256=policy.digest, values=policy),
                )
                _seed(root.parent / "UTEM-Practice")
                _library(home, root, database)
            else:
                database = replace(restore.database, conninfo=make_conninfo(restore.database.conninfo, port=port))
            write_new(backend / "operator.sid", sid.encode())
            write_new(backend / "instance.id", str(database.instance_id).encode())
            config = {
                "schema": "companion-host-1",
                "instance_id": str(database.instance_id),
                "source_instance_id": str(database.source_instance),
                "conninfo": database.conninfo,
                "port": port,
            }
            practice_source.refresh_practice(database, sid, root)
            enrollment = backend / "backend.json"
            write_new(enrollment, json.dumps(config).encode())
            try:
                yield Pilot(root, database, cluster)
            finally:
                enrollment.unlink()


def main():
    """Use the real practice stdio loop in a fresh, synthetic process for the React check."""
    if os.name != "nt" or len(sys.argv) != 1 or sys.stdin.isatty():
        return 2
    directory = local_path(Path(os.environ["TEMP"])) / ("mrp-" + uuid4().hex[:12])
    directory.mkdir()
    # The driver learns only this new local directory's basename. Do not start the owner
    # until it acknowledges where to verify the independent shutdown receipt.
    print(json.dumps({"run": directory.name}), flush=True)
    if sys.stdin.buffer.readline(7) != b"start\n":
        return 2
    os.environ["PCMRP_DATA_PATH"] = str(directory / "absent")
    host = build_document_host(directory)
    with new_pilot(directory / "p") as pilot, pilot.documents(host):
        result = practice_operator.main()
    # _own_cluster writes this only after pg_ctl status confirms the database is stopped.
    receipt = local_path(pilot.cluster.root / "stopped", file=True)
    return result if receipt.stat().st_size == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
