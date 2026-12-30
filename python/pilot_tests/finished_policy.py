"""Optional disposal of confirmed, completed policy fixtures in the local test runner.

Never target a supplied database. Only the detached runner may use optional
proof for the ordinary session. Restart and service fixtures cannot supply it.
"""

from __future__ import annotations

import json
import re
import stat
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from uuid import UUID

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict

_CHECKS = Path(__file__).resolve().parents[2] / "tmp" / "checks"


def pytest_addoption(parser):
    parser.addoption(
        "--retire-passed",
        action="store_true",
        help="Retire passed policy fixtures only in a detached local pilot check",
    )
    parser.addoption(
        "--retire-cluster-data",
        action="store_true",
        help="Record evidence for the detached runner after a fully passing local pilot session",
    )


def requested(config):
    args = config.invocation_params.args
    return "--retire-passed" in args and any(
        name == "-p" and plugin == __name__ for name, plugin in zip(args, args[1:], strict=False)
    )


def detached(base: Path) -> bool:
    return (
        base.name == "work"
        and base.parent.parent == _CHECKS
        and bool(re.fullmatch(r"[A-Za-z0-9_-]{1,60}", base.parent.name))
        and base.is_dir()
        and base.resolve(strict=True) == base
    )


def owned_data(root: Path, base: Path) -> Path:
    data = root / "data"
    if (
        not detached(base)
        or root.parent != base
        or not re.fullmatch(r"owned-pilot-postgres[0-9]+", root.name)
        or not data.is_dir()
        or data.resolve(strict=True) != data
    ):
        raise ValueError("Expected an isolated pilot workspace")
    return data


def check_target(conninfo: str) -> int:
    target = conninfo_to_dict(conninfo)
    if (
        set(target) - {"host", "port", "user", "dbname", "password", "connect_timeout", "sslmode"}
        or target.get("host") != "127.0.0.1"
        or target.get("user") != "pilot_owner"
        or target.get("dbname") != "postgres"
        or target.get("sslmode") != "disable"
        or not target.get("port", "").isdecimal()
    ):
        raise ValueError("Only the local test owner may release a fixture")
    return int(target["port"])


@contextmanager
def verified_owner(cluster, base):
    port = check_target(cluster.conninfo)
    expected = owned_data(cluster.root, base)
    with psycopg.connect(
        cluster.conninfo,
        hostaddr="127.0.0.1",
        options="-c statement_timeout=15000 -c lock_timeout=5000",
        connect_timeout=5,
        autocommit=True,
    ) as owner:
        data, token, address, observed_port, user, db = owner.execute(
            "SELECT current_setting('data_directory'), current_setting('pcmrp.synthetic_bootstrap',true), "
            "host(inet_server_addr()), inet_server_port(), current_user, current_database()"
        ).fetchone()
        if (
            not isinstance(cluster.bootstrap_token, UUID)
            or token != str(cluster.bootstrap_token)
            or address != "127.0.0.1"
            or observed_port != port
            or user != "pilot_owner"
            or db != "postgres"
            or not Path(data).samefile(expected)
        ):
            raise ValueError("The test cluster identity changed")
        yield owner


def database_oid(owner, instance: UUID) -> int:
    row = owner.execute(
        "SELECT oid FROM pg_database WHERE datname=%s AND NOT datistemplate AND pg_get_userbyid(datdba)=%s",
        ("pcmrp_pilot_" + instance.hex, "pilot_owner_" + instance.hex),
    ).fetchone()
    if not row:
        raise ValueError("Missing policy fixture identity")
    return row[0]


class ActiveFixture(ValueError):
    """The previous test still has a session. Leave its database alone."""


@dataclass
class Ticket:
    cluster: object = field(repr=False)
    instance: UUID
    oid: int
    _passed: list[str] = field(default_factory=list)

    def record(self, report):
        passed = report.passed and not hasattr(report, "wasxfail")
        self._passed.append(report.when if passed else "retain")

    @property
    def complete(self):
        return self._passed == ["setup", "call", "teardown"]

    def finish(self, cluster, base) -> bool:
        if self.cluster is not cluster:
            raise ValueError("Cannot reuse a different cluster")
        if not self.complete:
            return False
        with verified_owner(cluster, base) as owner:
            if database_oid(owner, self.instance) != self.oid:
                raise ValueError("The policy fixture identity changed")
            if owner.execute("SELECT 1 FROM pg_stat_activity WHERE datid=%s LIMIT 1", (self.oid,)).fetchone():
                raise ActiveFixture("The policy fixture still has an active session")
            name = "pcmrp_pilot_" + self.instance.hex
            with psycopg.connect(
                cluster.conninfo,
                dbname=name,
                hostaddr="127.0.0.1",
                options="-c statement_timeout=15000 -c lock_timeout=5000",
                connect_timeout=5,
                autocommit=True,
            ) as target:
                marker = target.execute(
                    "SELECT instance_id FROM pilot.instance WHERE singleton AND synthetic"
                ).fetchall()
                if marker != [(self.instance,)]:
                    raise ValueError("The synthetic policy identity changed")
            # No FORCE, no disconnect and no IF EXISTS. Concurrent users or missing
            # fixtures fail the experiment. The owner retains normal durability.
            owner.execute("SET statement_timeout = '90s'")
            if database_oid(owner, self.instance) != self.oid:
                raise ValueError("The policy fixture identity changed before retirement")
            owner.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(name)))
        return True


def capture(cluster, base: Path, instance: UUID) -> Ticket:
    if not isinstance(instance, UUID) or instance.version != 4:
        raise ValueError("Expected a fresh policy fixture identity")
    with verified_owner(cluster, base) as owner:
        return Ticket(cluster, instance, database_oid(owner, instance))


_current = pytest.StashKey[Ticket]()
_previous = pytest.StashKey[Ticket]()
_completed = pytest.StashKey[int]()
_in_use = pytest.StashKey[int]()


def _identity(path, *, marker=False):
    info = path.lstat()
    kind = stat.S_ISREG if marker else stat.S_ISDIR
    if (
        not kind(info.st_mode)
        or info.st_ino <= 0
        or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
        or path.resolve(strict=True) != path
        or (marker and (info.st_size or info.st_nlink != 1))
    ):
        raise ValueError("Unexpected pilot fixture identity")
    return [info.st_dev, info.st_ino]


def _require_absent(path):
    try:
        path.lstat()
    except FileNotFoundError:
        return
    raise ValueError("Pilot evidence requires a fresh workspace")


class ClusterProof:
    """Observe only the ordinary session fixture. No teardown or deletion authority."""

    def __init__(self, base):
        if (
            not base.is_absolute()
            or base.name != "work"
            or base.parent.parent != _CHECKS
            or not re.fullmatch(r"[A-Za-z0-9_-]{1,60}", base.parent.name)
        ):
            raise ValueError("Expected the detached pilot workspace")
        self.base = base
        self.run = _identity(base.parent)
        self.path = base.parent / "cluster-proof.json"
        _require_absent(base)
        _require_absent(self.path)
        self.root = self.before = self.after = self.marker = self.owner_exitcode = None
        self.idle = False
        self.retain = False
        self.phases = {}

    def snapshot(self):
        if _identity(self.base.parent) != self.run:
            raise ValueError("Pilot workspace changed")
        data = owned_data(self.root, self.base)
        return {"work": _identity(self.base), "cluster": _identity(self.root), "data": _identity(data)}

    def start(self, base, root):
        if self.root is not None or base != self.base:
            self.retain = True
            return
        self.root = root
        try:
            self.before = self.snapshot()
            _require_absent(root / "stopped")
        except (OSError, ValueError):
            self.retain = True

    def observe_idle(self, cluster):
        if self.retain or cluster.root != self.root or self.before is None or self.idle:
            self.retain = True
            return
        try:
            if self.snapshot() != self.before:
                self.retain = True
                return
            with verified_owner(cluster, self.base) as owner:
                # Include idle clients on every database, even the last or only fixture.
                row = owner.execute(
                    "SELECT NOT EXISTS (SELECT 1 FROM pg_catalog.pg_stat_activity "
                    "WHERE pid <> pg_backend_pid() AND backend_type IN ('client backend', 'walsender'))"
                ).fetchone()
                self.idle = bool(row) and row[0] is True
            self.retain = not self.idle
        except Exception:  # Evidence is optional. Never interrupt owner shutdown or emit connection details.
            self.retain = True

    def stopped(self, root, exitcode):
        if self.retain or not self.idle or root != self.root or type(exitcode) is not int or exitcode != 0:
            self.retain = True
            return
        try:
            self.after = self.snapshot()
            self.marker = _identity(root / "stopped", marker=True)
            self.owner_exitcode = exitcode
            self.retain = self.before != self.after
        except (OSError, ValueError):
            self.retain = True

    def pytest_collectreport(self, report):
        if not report.passed:
            self.retain = True

    def pytest_runtest_logreport(self, report):
        phases = ("setup", "call", "teardown")
        index = self.phases.get(report.nodeid, 0)
        if not report.passed or hasattr(report, "wasxfail") or index >= len(phases) or phases[index] != report.when:
            self.retain = True
            return
        self.phases[report.nodeid] = index + 1

    @pytest.hookimpl(wrapper=True, tryfirst=True)
    def pytest_sessionfinish(self, session, exitstatus):
        result = yield
        try:
            self.publish(session, exitstatus)
        except (OSError, ValueError):
            self.retain = True
        return result

    def publish(self, session, exitstatus):
        count = session.testscollected
        busy = session.config.stash.get(_in_use, 0)
        if (
            self.retain
            or self.owner_exitcode != 0
            or busy
            or exitstatus
            or session.exitstatus
            or session.testsfailed
            or session.shouldstop
            or session.shouldfail
            or not count
            or count != len(session.items)
            or count != len(self.phases)
            or self.phases != dict.fromkeys((item.nodeid for item in session.items), 3)
            or self.snapshot() != self.after
            or _identity(self.root / "stopped", marker=True) != self.marker
        ):
            return
        payload = {
            "schema": "pilot-cluster-proof-1",
            "run": self.base.parent.name,
            "basetemp": self.base.name,
            "fixture": "local_postgres",
            "cluster": self.root.name,
            "before": self.before,
            "after": self.after,
            "stopped": self.marker,
            "owner_exitcode": self.owner_exitcode,
            "collected": count,
            "passed": len(self.phases),
            "failed": session.testsfailed,
            "skipped": 0,
            "busy": busy,
            "exitstatus": int(exitstatus),
        }
        with self.path.open("x", encoding="ascii") as output:
            json.dump(payload, output, sort_keys=True)


_cluster = pytest.StashKey[ClusterProof]()


def cluster_proof(config):
    return config.stash.get(_cluster, None)


def pytest_configure(config):
    if not config.getoption("retire_cluster_data"):
        return
    args = config.invocation_params.args
    selected = config.getoption("basetemp")
    if not requested(config) or "--retire-cluster-data" not in args or not config.getoption("retire_passed"):
        raise pytest.UsageError(
            "--retire-cluster-data requires explicit -p pilot_tests.finished_policy --retire-passed"
        )
    bases = [arg.split("=", 1)[1] for arg in args if arg.startswith("--basetemp=")]
    bases.extend(value for arg, value in zip(args, args[1:], strict=False) if arg == "--basetemp")
    if not selected or bases != [selected]:
        raise pytest.UsageError("Expected one explicit detached --basetemp")
    try:
        proof = ClusterProof(Path(selected))
    except (OSError, ValueError) as exc:
        raise pytest.UsageError("Expected a fresh detached pilot workspace") from exc
    config.stash[_cluster] = proof
    config.pluginmanager.register(proof)


def pytest_terminal_summary(terminalreporter):
    if not requested(terminalreporter.config):
        return
    count = terminalreporter.config.stash.get(_completed, 0)
    terminalreporter.write_line(f"Finished synthetic policy databases released after passing: {count}")
    busy = terminalreporter.config.stash.get(_in_use, 0)
    if busy:
        terminalreporter.write_line(f"Synthetic policy databases retained with an active session: {busy}")


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    outcome = yield
    ticket = item.stash.get(_current, None)
    if ticket is not None:
        ticket.record(outcome.get_result())


def prepare(request, cluster, create):
    """No deletion in finalizers. Wait for the previous teardown report."""
    selected = request.config.getoption("basetemp")
    if not selected:
        raise ValueError("Missing detached test workspace")
    base = Path(selected).absolute()
    owned_data(cluster.root, base)
    state = request.config.stash
    old = state.get(_previous, None)
    if old is not None:
        del state[_previous]
        try:
            if old.finish(cluster, base):
                state[_completed] = state.get(_completed, 0) + 1
        except ActiveFixture:
            # Never wait on, disconnect or revisit a busy database. Other
            # identity and ownership errors must still stop the experiment.
            state[_in_use] = state.get(_in_use, 0) + 1
    runtime = create(cluster)
    ticket = capture(cluster, base, runtime.instance_id)
    request.node.stash[_current] = state[_previous] = ticket
    return runtime
