"""Bounded checks for the optional synthetic policy-fixture lifecycle."""

from dataclasses import replace
from itertools import product
from types import SimpleNamespace
from uuid import uuid4

import psycopg
import pytest
from psycopg.conninfo import make_conninfo

from pilot_tests import finished_policy as control
from pilot_tests.conftest import _new_policy_instance


def test_only_three_ordered_successful_reports_allow_retirement():
    for setup, call, teardown in product(("passed", "failed", "skipped", "missing", "xfail"), repeat=3):
        ticket = control.Ticket(object(), uuid4(), 42)
        for phase, status in (("setup", setup), ("call", call), ("teardown", teardown)):
            if status != "missing":
                report = SimpleNamespace(when=phase, passed=status in {"passed", "xfail"})
                if status == "xfail":
                    report.wasxfail = "known"
                ticket.record(report)
        assert ticket.complete == (setup == call == teardown == "passed")
    for phases in (("setup", "call", "call", "teardown"), ("call", "setup", "teardown")):
        ticket = control.Ticket(object(), uuid4(), 42)
        for phase in phases:
            ticket.record(SimpleNamespace(when=phase, passed=True))
        assert not ticket.complete


def test_foreign_or_ambiguous_connection_is_refused_before_opening(monkeypatch, tmp_path):
    def unexpected(*args, **kwargs):
        pytest.fail("An unowned fixture must never be contacted")

    monkeypatch.setattr(psycopg, "connect", unexpected)
    approved = dict(host="127.0.0.1", port=61324, user="pilot_owner", dbname="postgres", sslmode="disable")
    for changes in [
        dict(host="192.0.2.1"),
        dict(dbname="other"),
        dict(user="other"),
        dict(hostaddr="192.0.2.2"),
        dict(service="elsewhere"),
    ]:
        with pytest.raises(ValueError, match="local"):
            control.check_target(make_conninfo(**(approved | changes)))
    assert control.check_target(make_conninfo(**approved)) == 61324

    with pytest.raises(ValueError, match="workspace"):
        control.owned_data(tmp_path / "other", tmp_path)


def test_opt_in_is_explicit_even_with_an_inherited_plugin(tmp_path):
    plugin = "pilot_tests.finished_policy"
    for args, expected in [
        ((), False),
        (("--basetemp", str(tmp_path)), False),
        (("-k", plugin), False),
        (("-p", plugin, "--basetemp", str(tmp_path)), False),
        (("-p", "another", "--retire-passed"), False),
        (("-p", plugin, "--retire-passed"), True),
    ]:
        config = SimpleNamespace(invocation_params=SimpleNamespace(args=args))
        assert control.requested(config) is expected


@pytest.fixture
def retirement_enabled(request):
    if request.config.pluginmanager.get_plugin("pilot_tests.finished_policy") is None or not control.requested(
        request.config
    ):
        pytest.skip("Requires the explicit detached pilot cleanup experiment")


def test_retirement_preserves_another_database_and_all_unconfirmed_results(retirement_enabled, request):
    local_postgres = request.getfixturevalue("local_postgres")
    base = request.getfixturevalue("tmp_path_factory").getbasetemp()
    first = _new_policy_instance(local_postgres)
    second = _new_policy_instance(local_postgres)
    own = control.capture(local_postgres, base, first.instance_id)
    witness = control.capture(local_postgres, base, second.instance_id)

    with pytest.raises(ValueError, match="cluster"):
        control.capture(replace(local_postgres, bootstrap_token=uuid4()), base, first.instance_id)
    with pytest.raises(ValueError, match="different"):
        own.finish(replace(local_postgres), base)
    assert not own.finish(local_postgres, base)
    for phase in ("setup", "call", "teardown"):
        own.record(SimpleNamespace(when=phase, passed=True))
    with pytest.raises(ValueError, match="identity"):
        replace(own, oid=witness.oid).finish(local_postgres, base)
    with first.connect() as live:
        with pytest.raises(ValueError, match="active"):
            own.finish(local_postgres, base)
        assert live.execute("SELECT 1").fetchone() is not None
    assert own.finish(local_postgres, base)
    with pytest.raises(ValueError, match="identity"):
        control.capture(local_postgres, base, first.instance_id)
    with second.connect() as live:
        assert live.execute("SELECT 1").fetchone() is not None


_preceding = pytest.StashKey[control.Ticket]()
_incomplete = pytest.StashKey[control.Ticket]()


@pytest.fixture
def observed_policy(retirement_enabled, request, step):
    # Use normal fixture timing for both passing cases. The late example only
    # has call and teardown reports since its database is opened in the body.
    return None if step == "late" else request.getfixturevalue("policy_instance")


@pytest.mark.parametrize("step", ("late", "capture", "confirm"))
def test_two_passing_cases_release_only_the_first_real_policy(observed_policy, request, step):
    """Observe actual report order and database lifetime over consecutive cases."""
    state = request.config.stash
    runtime = observed_policy or request.getfixturevalue("policy_instance")
    cluster = request.getfixturevalue("local_postgres")
    base = request.getfixturevalue("tmp_path_factory").getbasetemp()
    current = control.capture(cluster, base, runtime.instance_id)
    if step == "late":
        state[_incomplete] = current
    elif step == "capture":
        state[_preceding] = current
    else:
        if _preceding not in state or _incomplete not in state:
            pytest.skip("Run all three parts of the detached fixture comparison in order")
        previous = state[_preceding]
        incomplete = state[_incomplete]
        assert current.instance != previous.instance
        with pytest.raises(ValueError, match="identity"):
            control.capture(cluster, base, previous.instance)
        assert control.capture(cluster, base, incomplete.instance).oid == incomplete.oid
        with runtime.connect() as live:
            assert live.execute("SELECT 1").fetchone() is not None
