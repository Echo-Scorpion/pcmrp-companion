"""One read-only observation of a saved transaction in the private native receiving lab.

Only the local evidence file is writable. No provider, network, UI or background worker.
"""

import argparse
import hashlib
import json
import mmap
import os
import re
import sqlite3
import tempfile
import zlib
from contextlib import ExitStack, closing, contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from receipt_qualification import Capture
from receipt_tables import TABLES, QualificationError, record_count, require

from book_builder.service.bom_direct_transport import local_path

_BLOCK = 1024 * 1024
_DIGEST = re.compile(r"[0-9a-f]{64}")
_NAME = re.compile(r"[a-z0-9]{5,24}")


def _now():
    return datetime.now(UTC)


def _key(data):
    return hashlib.sha256(data).hexdigest()


def _digest(path):
    with local_path(path, file=True).open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def _stamp(paths):
    values = {}
    for name, path in paths.items():
        s = local_path(path, file=True).stat()
        values[name] = (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns)
    return values


def _blocks(tables):
    return {key for table in tables.values() for key in table["blocks"]}


def _private_archive(path, *, folder=False):
    """Verify Python 3.13's private Windows directory and its inherited files."""
    import win32security

    try:
        _check_permissions(path, folder)
    except win32security.error:
        raise QualificationError("archive_permissions") from None


def _check_permissions(path, folder):
    import win32api
    import win32security as security
    from ntsecuritycon import FILE_ALL_ACCESS, TOKEN_QUERY

    info = security.OWNER_SECURITY_INFORMATION | security.DACL_SECURITY_INFORMATION
    token = security.OpenProcessToken(win32api.GetCurrentProcess(), TOKEN_QUERY)
    try:
        operator = security.GetTokenInformation(token, security.TokenUser)[0]
    finally:
        token.Close()
    descriptor = security.GetFileSecurity(str(path), info)
    require(descriptor.GetSecurityDescriptorOwner() == operator, "archive_permissions")
    if folder:
        control, _ = descriptor.GetSecurityDescriptorControl()
        require(control & security.SE_DACL_PROTECTED, "archive_permissions")
    acl = descriptor.GetSecurityDescriptorDacl()
    # The OS grants access to SYSTEM, Administrators and OWNER RIGHTS.
    expected = {"S-1-5-18", "S-1-5-32-544", "S-1-3-4"}
    require(acl is not None and acl.GetAceCount() == len(expected), "archive_permissions")
    flags = security.OBJECT_INHERIT_ACE | security.CONTAINER_INHERIT_ACE if folder else 0
    for i in range(acl.GetAceCount()):
        ace = acl.GetAce(i)
        require(ace[:2] == ((security.ACCESS_ALLOWED_ACE_TYPE, flags), FILE_ALL_ACCESS), "archive_permissions")
        expected.discard(security.ConvertSidToStringSid(ace[2]))
    require(not expected, "archive_permissions")


def _read_chunk(db, key):
    row = db.execute("SELECT payload FROM chunks WHERE digest=?", (key,)).fetchone()
    require(row is not None, "missing_chunk")
    reader = zlib.decompressobj()
    try:
        data = reader.decompress(row[0], _BLOCK + 1)
    except (TypeError, zlib.error):
        raise QualificationError("invalid_chunk") from None
    require(0 < len(data) <= _BLOCK and reader.eof and not reader.unused_data and _key(data) == key, "invalid_chunk")
    return data


def _save_table(db, path):
    digest = hashlib.sha256()
    blocks = []
    with local_path(path, file=True).open("rb") as stream:
        require(os.fstat(stream.fileno()).st_size >= 33, "incomplete_table")
        with mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as image:
            count = record_count(path.stem.upper(), image)
        while data := stream.read(_BLOCK):
            digest.update(data)
            key = _key(data)
            if db.execute("SELECT 1 FROM chunks WHERE digest=?", (key,)).fetchone():
                require(_read_chunk(db, key) == data, "chunk_changed")
            else:
                db.execute("INSERT INTO chunks VALUES (?, ?)", (key, zlib.compress(data, 1)))
            blocks.append(key)
    return {"digest": digest.hexdigest(), "blocks": blocks, "records": count}


def _image(stack, db, folder, name, table):
    # Hold only one observation at a time. Never map the working DBF as replay evidence.
    scratch = stack.enter_context(tempfile.TemporaryFile(dir=folder))
    digest = hashlib.sha256()
    for key in table["blocks"]:
        data = _read_chunk(db, key)
        digest.update(data)
        scratch.write(data)
    require(digest.hexdigest() == table["digest"], "table_digest")
    scratch.flush()
    backing = stack.enter_context(mmap.mmap(scratch.fileno(), 0, access=mmap.ACCESS_READ))
    view = stack.enter_context(memoryview(backing))
    require(record_count(name, view) == table["records"], "record_count")
    return view


@dataclass(frozen=True, slots=True)
class Recording:
    """An enrolled copy and a named sequence of observations within it."""

    company: str
    pin: str
    series: str

    def __post_init__(self):
        require(_NAME.fullmatch(self.company) and _NAME.fullmatch(self.series), "invalid_lab_name")
        require(_DIGEST.fullmatch(self.pin), "invalid_copy_seal")

    @property
    def _home(self):
        return local_path(Path(os.environ["LOCALAPPDATA"]) / "PCMRPCompanion")

    @property
    def path(self):
        return self._home / "ReleaseValidation" / "receipt-observations" / f"{self.company}-{self.series}.sqlite3"

    @property
    def source(self):
        return _key(f"native-receipts:{self.company}:{self.pin}".encode("ascii"))

    def _paths(self):
        lab = local_path(self._home / "Rehearsals" / "PO305" / self.company)
        manifest = local_path(lab / "verified-working-copy.json", file=True).read_bytes()
        require(_key(manifest) == self.pin, "copy_seal")
        proof = json.loads(manifest)
        require(proof.get("complete") is True and proof.get("independentFiles") is True, "unverified_copy")
        files = {k.upper(): v for k, v in proof["files"].items()}
        data = local_path(lab / "UTEM-Practice")
        require(_digest(data / "PCMRP.EXE") == files["PCMRP.EXE"][1], "wrong_program")
        require(all(f"{name}.DBF" in files for name in TABLES), "unverified_table")
        return {name: local_path(data / f"{name}.DBF", file=True) for name in sorted(TABLES)}

    @contextmanager
    def _database(self, *, write=False):
        path = self.path
        local_path(path.parent.parent)
        if write:
            try:
                path.parent.mkdir(mode=0o700)
            except FileExistsError:
                pass
        _private_archive(local_path(path.parent), folder=True)
        if write:
            try:
                with path.open("xb"):
                    pass
            except FileExistsError:
                pass
        _private_archive(local_path(path, file=True))
        for suffix in ("-journal", "-wal", "-shm"):
            try:
                side_file = local_path(path.with_name(path.name + suffix), file=True)
            except FileNotFoundError:
                continue
            _private_archive(side_file)
        mode = "rw" if write else "ro"
        with closing(sqlite3.connect(path.as_uri() + "?mode=" + mode, uri=True, timeout=0)) as db:
            db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 4 * 1024 * 1024)
            db.execute("PRAGMA trusted_schema=OFF")
            with db:
                db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                if write:
                    db.execute("CREATE TABLE IF NOT EXISTS chunks(digest TEXT PRIMARY KEY,payload BLOB NOT NULL)")
                    db.execute(
                        "CREATE TABLE IF NOT EXISTS observations("
                        "seq INTEGER PRIMARY KEY AUTOINCREMENT,digest TEXT NOT NULL,body BLOB NOT NULL)"
                    )
                yield db

    def _history(self, db):
        previous = None
        stamp = None
        query = "SELECT seq,digest,body FROM observations ORDER BY seq"
        for index, (seq, digest, body) in enumerate(db.execute(query), 1):
            require(seq == index and type(body) is bytes and _key(body) == digest, "observation_digest")
            value = json.loads(body)
            require(value["source"] == self.source and value["series"] == self.series, "wrong_recording")
            require(value["previous"] == previous and set(value["tables"]) == TABLES, "observation_chain")
            when = datetime.fromisoformat(value["utc"])
            require(when.tzinfo == UTC and (stamp is None or when > stamp), "capture_out_of_order")
            previous, stamp = digest, when
            yield digest, value

    def head(self):
        with self._database() as db:
            return self._last(db)[0]

    def _last(self, db, *, referenced=None):
        last = (None, None)
        count = 0
        for row in self._history(db):
            last = row
            count += 1
            if referenced is not None:
                referenced.update(_blocks(row[1]["tables"]))
        # DELETE does not reset AUTOINCREMENT. A lost tail must not silently
        # become a new starting point when an operator checks the last ID.
        sequence = db.execute("SELECT seq FROM sqlite_sequence WHERE name='observations'").fetchone()
        require((sequence[0] if sequence else 0) == count, "missing_observations")
        return last

    def record(self, previous):
        """Append exactly one observation, or leave the prior history in place."""
        paths = self._paths()
        with self._database(write=True) as db:
            earlier = set()
            head, prior = self._last(db, referenced=earlier)
            require(head == previous, "unexpected_predecessor")
            require(earlier == {row[0] for row in db.execute("SELECT digest FROM chunks")}, "missing_chunk")
            start = _stamp(paths)
            tables = {k: _save_table(db, path) for k, path in paths.items()}
            # The first pass verified every reused block. Check superseded
            # versions as well before committing this observation.
            for key in earlier - _blocks(tables):
                _read_chunk(db, key)
            again = {k: _digest(path) for k, path in paths.items()}
            require(again == {k: v["digest"] for k, v in tables.items()}, "changed_between_reads")
            require(start == _stamp(self._paths()), "changed_during_capture")
            stamp = _now()
            if prior:
                require(prior["tables"] != tables, "unchanged")
                require(stamp > datetime.fromisoformat(prior["utc"]), "capture_out_of_order")
            value = dict(source=self.source, series=self.series, previous=head, utc=stamp.isoformat(), tables=tables)
            body = json.dumps(value, sort_keys=True, separators=(",", ":")).encode("ascii")
            digest = _key(body)
            db.execute("INSERT INTO observations(digest,body) VALUES (?,?)", (digest, body))
        return digest

    def _captures(self, db):
        for digest, state in self._history(db):
            with ExitStack() as stack:
                tables = {k: _image(stack, db, self.path.parent, k, table) for k, table in state["tables"].items()}
                yield Capture(self.source, digest, state["previous"], datetime.fromisoformat(state["utc"]), tables)

    @contextmanager
    def replay(self, expected):
        """Use each read-only image before requesting the next one."""
        with self._database() as db:
            require(expected is not None and self._last(db)[0] == expected, "unexpected_predecessor")
            with closing(self._captures(db)) as captures:
                yield captures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--company", required=True)
    parser.add_argument("--pin", required=True, help="SHA-256 of the original verified working-copy record")
    parser.add_argument(
        "--series", required=True, help="A new local name for each rehearsal, 5-24 lowercase letters or digits"
    )
    step = parser.add_mutually_exclusive_group(required=True)
    step.add_argument("--first", action="store_true", help="Capture after issue, before the first receipt")
    step.add_argument("--after", help="Append one saved step after this observation ID")
    step.add_argument("--verify", help="Recheck every stored byte ending at the supplied observation ID")
    step.add_argument("--head", action="store_true", help="Read the last stored ID without appending a step")
    args = parser.parse_args()
    try:
        recording = Recording(args.company, args.pin, args.series)
        if args.head:
            print("Last saved observation", recording.head())
        elif args.verify is not None:
            with recording.replay(args.verify) as captures:
                print("Complete observations checked", sum(1 for _ in captures))
        else:
            print("Saved observation", recording.record(args.after))
    except QualificationError as exc:
        parser.error(str(exc))
    except (OSError, ValueError, sqlite3.Error, KeyError, TypeError):
        parser.error("Unable to verify the private copy or its recording. Check the last ID before retrying.")


if __name__ == "__main__":
    main()
