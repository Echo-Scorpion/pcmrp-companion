"""Only fake reports, a fake owner and disposable directories. No PostgreSQL process."""

import json
from contextlib import contextmanager
from types import SimpleNamespace

import pytest
from pilot_tests import finished_policy as control


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    checks = tmp_path.resolve() / "checks"
    monkeypatch.setattr(control, "_CHECKS", checks)
    run = checks / "example"
    run.mkdir(parents=True)
    base = run / "work"
    args = ["-p", control.__name__, "--retire-passed", "--retire-cluster-data", "--basetemp", str(base)]
    options = dict(retire_passed=True, retire_cluster_data=True, basetemp=str(base))
    registered = []
    config = SimpleNamespace(
        invocation_params=SimpleNamespace(args=args),
        getoption=options.__getitem__,
        pluginmanager=SimpleNamespace(register=registered.append),
        stash={},
    )
    session = SimpleNamespace(
        config=config,
        testscollected=2,
        testsfailed=0,
        exitstatus=0,
        shouldstop=False,
        shouldfail=False,
        items=[SimpleNamespace(nodeid="first-private-id"), SimpleNamespace(nodeid="second-private-id")],
    )
    witness = SimpleNamespace(row=(True,), statements=[])

    @contextmanager
    def owner(cluster, selected):
        assert selected == base and cluster.root.parent == base

        def execute(statement):
            witness.statements.append(statement)
            if witness.row == "error":
                raise ValueError("private observation failure")
            return SimpleNamespace(fetchone=lambda: witness.row)

        yield SimpleNamespace(execute=execute)

    monkeypatch.setattr(control, "verified_owner", owner)
    return SimpleNamespace(
        base=base,
        path=run / "cluster-proof.json",
        session=session,
        config=config,
        options=options,
        args=args,
        registered=registered,
        witness=witness,
    )


def start(workspace, name="owned-pilot-postgres0", *, stale=False):
    control.pytest_configure(workspace.config)
    proof = control.cluster_proof(workspace.config)
    assert workspace.registered == [proof]
    root = workspace.base / name
    (root / "data").mkdir(parents=True)
    if stale:
        (root / "stopped").touch()
    proof.start(workspace.base, root)
    return proof, root


def stop(proof, root, *, idle=True, marker=True, code=0):
    if idle:
        proof.observe_idle(SimpleNamespace(root=root))
    if marker:
        (root / "stopped").touch()
    proof.stopped(root, code)


def reports(proof, session, phases=("setup", "call", "teardown"), case=None):
    for item in session.items:
        for phase in phases:
            report = SimpleNamespace(nodeid=item.nodeid, when=phase, passed=True)
            if phase == "call" and item is session.items[0]:
                if case == "skipped":
                    report.passed = False
                elif case == "xpass":
                    report.wasxfail = "expected"
            proof.pytest_runtest_logreport(report)


def finish(proof, session, status=0):
    hook = proof.pytest_sessionfinish(session, status)
    next(hook)
    with pytest.raises(StopIteration) as outcome:
        hook.send("unchanged")
    assert outcome.value.value == "unchanged"


def test_explicit_option_requires_plugin_prior_option_and_one_fresh_base(workspace):
    workspace.options["retire_cluster_data"] = False
    control.pytest_configure(workspace.config)
    assert control.cluster_proof(workspace.config) is None and not workspace.registered
    workspace.options["retire_cluster_data"] = True
    args = workspace.args.copy()
    for bad in [args[2:], args[:2] + args[3:], args[:3] + args[4:], args[:-2], args + args[-2:]]:
        workspace.args[:] = bad
        with pytest.raises(pytest.UsageError):
            control.pytest_configure(workspace.config)
    workspace.args[:] = args
    workspace.base.mkdir()
    with pytest.raises(pytest.UsageError):
        control.pytest_configure(workspace.config)
    assert not workspace.registered


def test_complete_ordinary_session_records_only_checked_identifiers_and_counts(workspace):
    proof, root = start(workspace)
    stop(proof, root)
    reports(proof, workspace.session)
    assert not workspace.path.exists()
    finish(proof, workspace.session)

    def pair(path):
        info = path.lstat()
        return [info.st_dev, info.st_ino]

    ids = {"work": pair(workspace.base), "cluster": pair(root), "data": pair(root / "data")}
    assert json.loads(workspace.path.read_text(encoding="ascii")) == {
        "schema": "pilot-cluster-proof-1",
        "run": "example",
        "basetemp": "work",
        "fixture": "local_postgres",
        "cluster": root.name,
        "before": ids,
        "after": ids,
        "stopped": pair(root / "stopped"),
        "owner_exitcode": 0,
        "collected": 2,
        "passed": 2,
        "failed": 0,
        "skipped": 0,
        "busy": 0,
        "exitstatus": 0,
    }
    (statement,) = workspace.witness.statements
    assert "pid <> pg_backend_pid()" in statement and "'client backend'" in statement and "datid" not in statement


@pytest.mark.parametrize("row", [(False,), (None,), None, "error"])
def test_last_or_only_client_must_be_observed_idle_before_shutdown(workspace, row):
    proof, root = start(workspace)
    workspace.witness.row = row
    stop(proof, root)
    reports(proof, workspace.session)
    finish(proof, workspace.session)
    assert len(workspace.witness.statements) == 1 and not workspace.path.exists()


@pytest.mark.parametrize(
    "case",
    ["standalone", "service", "stale", "no-idle", "missing", "nonzero", "swap", "late-swap", "existing"],
)
def test_unwitnessed_owner_or_changed_directory_never_authorizes_retirement(workspace, case):
    if case == "standalone":
        control.pytest_configure(workspace.config)
        proof = control.cluster_proof(workspace.config)
    else:
        name = "owned-service-postgres0" if case == "service" else "owned-pilot-postgres0"
        proof, root = start(workspace, name, stale=case == "stale")
        if case == "swap":
            (root / "data").rename(root / "original")
            (root / "data").mkdir()
        stop(proof, root, idle=case != "no-idle", marker=case != "missing", code=int(case == "nonzero"))
        if case == "late-swap":
            (root / "stopped").rename(root / "original")
            (root / "stopped").touch()
        if case == "existing":
            workspace.path.write_text("preserve", encoding="ascii")
    reports(proof, workspace.session)
    finish(proof, workspace.session)
    if case == "existing":
        assert workspace.path.read_text(encoding="ascii") == "preserve"
    else:
        assert not workspace.path.exists()


@pytest.mark.parametrize(
    "case",
    ["skipped", "xpass", "collection", "missing", "duplicate", "order", "wrong-id", "failed", "exit", "busy"],
)
def test_partial_or_unclean_sessions_retain_the_cluster(workspace, case):
    proof, root = start(workspace)
    stop(proof, root)
    session = workspace.session
    phases = {
        "missing": ("setup", "call"),
        "duplicate": ("setup", "call", "call", "teardown"),
        "order": ("call", "setup", "teardown"),
    }
    reports(proof, session, phases.get(case, ("setup", "call", "teardown")), case)
    if case == "collection":
        proof.pytest_collectreport(SimpleNamespace(passed=False))
    elif case == "wrong-id":
        session.items[0].nodeid = "another"
    elif case == "failed":
        session.testsfailed = 1
    elif case == "busy":
        session.config.stash[control._in_use] = 1
    finish(proof, session, status=int(case == "exit"))
    assert not workspace.path.exists()
