"""Owned local PostgreSQL only; never consume an external application DSN."""

import multiprocessing
import os
import secrets
import shutil
import socket
import subprocess
from collections.abc import Callable
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from pathlib import Path
from uuid import UUID, uuid4

import psycopg
import pytest
from psycopg.conninfo import make_conninfo

# The owned Windows database may still be flushing an earlier checkpoint when
# the suite finishes. A measured fast stop took 239 seconds while recording
# guides. Bound that wait separately from tests, restarts and request timeouts.
_FINAL_STOP_SECONDS = 480
# Two status checks, pg_ctl's own ten-second exit grace and process cleanup.
_OWNER_EXIT_SECONDS = _FINAL_STOP_SECONDS + 90


def pytest_collection_finish(session):
    if not session.testsfailed:
        from pilot_tests.report_preflight import check

        check(session, windows=os.name == "nt")


def pytest_collection_modifyitems(items):
    # PostgreSQL setup/shutdown have their own bounded subprocess/DB deadlines.
    # A function's 30-second timer must not kill verified session cleanup after
    # the last assertion, especially when fsync is finishing a checkpoint.
    directory = Path(__file__).parent.resolve()
    for item in items:
        if Path(item.path).resolve().is_relative_to(directory):
            item.add_marker(pytest.mark.timeout(30, func_only=True))


@dataclass(frozen=True)
class OwnedCluster:
    conninfo: str = field(repr=False)
    bootstrap_token: UUID
    executable: str = field(repr=False)
    root: Path = field(repr=False)
    environment: dict = field(repr=False)
    _restart: Callable[[], None] | None = field(default=None, repr=False, compare=False)

    def control(self, mode: str, *, shutdown_seconds: int = 90):
        if mode not in ("start", "stop", "restart", "status"):
            raise ValueError("Unknown owned cluster operation")
        command = [self.executable, mode, "-D", str(self.root / "data")]
        if mode != "status":
            # Leave durability enabled while allowing an explicit bounded
            # cleanup budget for the shared full-suite fixture below.
            command += ["-w", "-t", str(shutdown_seconds) if mode in ("stop", "restart") else "20"]
        if mode in ("start", "restart"):
            command += ["-l", str(self.root / "postgres.log")]
        if mode in ("stop", "restart"):
            command += ["-m", "fast"]
        with (self.root / "control.log").open("ab") as log:
            return subprocess.run(
                command,
                env=self.environment,
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=subprocess.STDOUT,
                timeout=shutdown_seconds + 10 if mode in ("stop", "restart") else 30,
                check=False,
            ).returncode

    def restart(self):
        if self._restart is not None:
            self._restart()
        elif self.control("restart") != 0:
            raise RuntimeError("Owned synthetic cluster restart failed. Inspect control.log.")


@contextmanager
def _owned_postgres(
    tmp_path_factory,
    *,
    kind="pilot",
    # Use the Windows preview's existing initdb budget on busy developer machines.
    # This affects empty synthetic cluster creation only, never application timeouts.
    initialization_seconds=180 if os.name == "nt" else 45,
    detached_preview=False,
    proof=None,
):
    if kind not in ("pilot", "service"):
        raise ValueError("Unknown owned cluster kind")
    if detached_preview and (kind != "service" or os.name != "nt"):
        raise ValueError("The signed preview requires a private Windows service database")
    bootstrap_role = "pilot_owner" if kind == "pilot" else "pcmrp_service_bootstrap"
    bootstrap_setting = "pcmrp.synthetic_bootstrap" if kind == "pilot" else "pcmrp.service_bootstrap"
    executable = shutil.which("pg_ctl")
    if not executable and os.name == "nt":
        candidates = sorted(Path(os.environ["ProgramFiles"]).glob("PostgreSQL/*/bin/pg_ctl.exe"))
        executable = str(candidates[-1]) if candidates else None
    if not executable:
        pytest.skip("Owned PostgreSQL fixture requires local initdb/pg_ctl binaries")
    binaries = Path(executable).resolve().parent
    root = tmp_path_factory.mktemp(f"owned-{kind}-postgres")
    data = root / "data"
    # A signed worker accepts only the detached preview port. Refuse a busy
    # port before initializing any data. pg_ctl must then own this exact
    # cluster before the fixture ever attempts a connection.
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 15443 if detached_preview else 0))
        port = listener.getsockname()[1]
    password = secrets.token_urlsafe(32)
    password_file = root / "initial-password"
    password_file.write_text(password, encoding="ascii")
    suffix = ".exe" if os.name == "nt" else ""
    environment = {key: value for key, value in os.environ.items() if not key.startswith("PG")}
    try:
        subprocess.run(
            [
                str(binaries / f"initdb{suffix}"),
                "-D",
                str(data),
                "-U",
                bootstrap_role,
                "-A",
                "scram-sha-256",
                "--pwfile",
                str(password_file),
                "--encoding=UTF8",
                "--locale=C",
            ],
            env=environment,
            check=True,
            capture_output=True,
            timeout=initialization_seconds,
        )
    finally:
        password_file.unlink(missing_ok=True)
    bootstrap_token = uuid4()
    # Windows descendants can inherit pipe handles even with pg_ctl -l. Use a
    # real file so waiting for pg_ctl does not wait for the server's pipe EOF.
    conninfo = make_conninfo(
        host="127.0.0.1",
        port=port,
        dbname="postgres",
        user=bootstrap_role,
        password=password,
        connect_timeout=5,
        sslmode="disable",
    )
    cluster = OwnedCluster(conninfo, bootstrap_token, executable, root, environment)
    if proof is not None:
        proof.start(tmp_path_factory.getbasetemp(), root)
    with _cluster_lifetime(cluster, port, bootstrap_setting, proof=proof) as running:
        yield running


@contextmanager
def _cluster_lifetime(cluster, port, bootstrap_setting, *, proof=None):
    if os.name != "nt":
        with _running_cluster(cluster, port, bootstrap_setting):
            yield cluster
        return

    # On Windows pytest-timeout calls os._exit. A finally in pytest cannot
    # handle that exit. The process that starts this one cluster also stops
    # it, on EOF from the test client or on ordinary fixture teardown.
    context = multiprocessing.get_context("spawn")
    client, server = context.Pipe()
    owner = context.Process(target=_own_cluster, args=(server, cluster, port, bootstrap_setting))

    def restart():
        # Finish an in-flight restart before handling a disconnect. Otherwise
        # a stop could race pg_ctl between shutting down and starting again.
        client.send_bytes(b"restart")
        if not client.poll(110) or client.recv_bytes(5) != b"ready":
            raise RuntimeError("Local test database did not restart")

    with client, server:
        owner.start()
        server.close()
        try:
            if not client.poll(50) or client.recv_bytes(5) != b"ready":
                raise RuntimeError("Local test database did not become ready")
            yield replace(cluster, _restart=restart)
            if proof is not None:
                # The last policy fixture has no subsequent setup to check it.
                proof.observe_idle(cluster)
        finally:
            client.close()
            owner.join(timeout=_OWNER_EXIT_SECONDS)
            if owner.exitcode is None:
                raise RuntimeError("Test database owner did not exit. Retain the fixture for inspection.")
            result = owner.exitcode
            owner.close()
            if result != 0:
                raise RuntimeError("Test database owner failed. Inspect the fixture logs.")
            if proof is not None:
                proof.stopped(cluster.root, result)


def _own_cluster(channel, cluster, port, bootstrap_setting):
    with channel, _running_cluster(cluster, port, bootstrap_setting):
        while True:
            # The only message is a restart of this same cluster. No executable,
            # directory, connection string or SQL ever comes from the pipe.
            try:
                channel.send_bytes(b"ready")
                request = channel.recv_bytes(7)
            except (EOFError, BrokenPipeError):
                break
            if request != b"restart":
                raise RuntimeError("Unexpected cluster operation")
            cluster.restart()
    (cluster.root / "stopped").touch(exist_ok=False)


@contextmanager
def _running_cluster(cluster, port, bootstrap_setting):
    root = cluster.root
    data = root / "data"
    original = data.stat()
    try:
        with (root / "control.log").open("ab") as control_log:
            subprocess.run(
                [
                    cluster.executable,
                    "start",
                    "-D",
                    str(data),
                    "-l",
                    str(root / "postgres.log"),
                    "-w",
                    "-t",
                    "20",
                    "-o",
                    f"-h 127.0.0.1 -p {port} -c fsync=on -c full_page_writes=on -c synchronous_commit=on "
                    f"-c {bootstrap_setting}={cluster.bootstrap_token}",
                ],
                env=cluster.environment,
                check=True,
                stdin=subprocess.DEVNULL,
                stdout=control_log,
                stderr=subprocess.STDOUT,
                timeout=30,
            )
        with psycopg.connect(cluster.conninfo, hostaddr="127.0.0.1") as connection:
            assert all(
                connection.execute(f"SHOW {setting}").fetchone()[0] == "on"
                for setting in ("fsync", "full_page_writes", "synchronous_commit")
            )
        yield
    finally:
        # Exact owned data directory, argv invocation, and verified stop. A failed
        # stop leaves its data/logs in place; no process-name termination/deletion.
        if not os.path.samestat(original, data.stat(follow_symlinks=False)):
            raise RuntimeError("Test data directory changed. Retain the fixture for inspection.")
        status = cluster.control("status")
        if status == 0:
            if cluster.control("stop", shutdown_seconds=_FINAL_STOP_SECONDS) != 0:
                raise RuntimeError("Owned synthetic cluster did not stop. Retain its data and logs.")
        if cluster.control("status") != 3:
            raise RuntimeError("Owned synthetic cluster shutdown could not be verified")


@pytest.fixture(scope="session")
def local_postgres(tmp_path_factory, request):
    release = request.config.pluginmanager.get_plugin("pilot_tests.finished_policy")
    proof = release.cluster_proof(request.config) if release is not None else None
    with _owned_postgres(tmp_path_factory, proof=proof) as cluster:
        yield cluster


def _new_policy_instance(cluster):
    from book_builder.pilot.schema import create_synthetic_instance

    instance_id = uuid4()
    runtime_password = secrets.token_urlsafe(32)
    runtime = create_synthetic_instance(
        cluster.conninfo,
        bootstrap_token=cluster.bootstrap_token,
        instance_id=instance_id,
        administrator_sid="S-1-5-21-1-2-3-1001",
        runtime_password=runtime_password,
    )
    return runtime


@pytest.fixture
def policy_instance(local_postgres, request):
    # Only the explicit local runner experiment loads this plugin. Restart and
    # service-enrollment databases have different owners and lifetimes.
    release = request.config.pluginmanager.get_plugin("pilot_tests.finished_policy")
    if release is not None and release.requested(request.config):
        return release.prepare(request, local_postgres, _new_policy_instance)
    return _new_policy_instance(local_postgres)


@pytest.fixture
def restart_scenario(tmp_path_factory):
    # A lifecycle test must not wait for every preceding fixture database to
    # checkpoint. Preserve fsync and the existing test/child-process deadlines.
    with _owned_postgres(tmp_path_factory) as cluster:
        yield _new_policy_instance(cluster), cluster


@pytest.fixture
def instance_owner(local_postgres, policy_instance):
    """Fault injection at the database seam, scoped to this fixture database."""
    with psycopg.connect(
        make_conninfo(local_postgres.conninfo, dbname=f"pcmrp_pilot_{policy_instance.instance_id.hex}"), autocommit=True
    ) as owner:
        assert owner.execute("SELECT instance_id FROM pilot.instance").fetchone()[0] == policy_instance.instance_id
        yield owner
