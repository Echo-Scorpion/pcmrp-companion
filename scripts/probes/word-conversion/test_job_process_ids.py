"""Process-list boundaries, including the unequal counts that expose NULL tuple slots."""

import ctypes
import sys
import time

import pytest
from owned_process import Job, create_suspended, kernel


def query_reply(monkeypatch, rows):
    calls = []

    def query(handle, information_class, buffer, size, returned):
        calls.append(size)
        assert handle and information_class == 3 and returned is None
        assigned, listed, pids, error = rows[min(len(calls) - 1, len(rows) - 1)]
        counts = (ctypes.c_ulong * 2).from_buffer(buffer)
        counts[:] = assigned, listed
        values = (ctypes.c_size_t * len(pids)).from_buffer(buffer, 8)
        values[:] = pids
        ctypes.set_last_error(error)
        return not error

    monkeypatch.setattr(kernel, "QueryInformationJobObject", query, raising=False)
    return calls


@pytest.mark.parametrize("initial_error", [0, 234])
def test_incomplete_snapshot_is_retried_before_any_pid_is_returned(monkeypatch, initial_error):
    job = Job()
    try:
        calls = query_reply(monkeypatch, [(2, 1, [123], initial_error), (1, 1, [456], 0)])
        assert job.process_ids(deadline=time.monotonic() + 1) == (456,)
        assert len(calls) == 2
    finally:
        job.close()


def test_process_list_grows_for_more_than_initial_capacity(monkeypatch):
    job = Job()
    try:
        pids = list(range(1000, 1070))
        calls = query_reply(monkeypatch, [(70, 0, [], 234), (70, 70, pids, 0)])
        assert job.process_ids(deadline=time.monotonic() + 1) == tuple(pids)
        assert calls[1] > calls[0]
    finally:
        job.close()


@pytest.mark.parametrize("assigned,listed", [(4097, 0), (1, 65), (1, 2)])
def test_invalid_or_excessive_counts_fail_before_indexing(monkeypatch, assigned, listed):
    job = Job()
    try:
        query_reply(monkeypatch, [(assigned, listed, [], 0)])
        with pytest.raises(RuntimeError, match="process list"):
            job.process_ids(deadline=time.monotonic() + 1)
    finally:
        job.close()


def test_persistent_incompleteness_fails_instead_of_returning_partial_or_empty(monkeypatch):
    job = Job()
    try:
        calls = query_reply(monkeypatch, [(2, 1, [123], 0)])
        with pytest.raises(RuntimeError, match="complete process list"):
            job.process_ids(deadline=time.monotonic() + 1)
        assert len(calls) <= 8
    finally:
        job.close()


def test_process_query_obeys_existing_deadline_and_rejects_closed_job(monkeypatch):
    job = Job()
    calls = query_reply(monkeypatch, [(0, 0, [], 0)])
    try:
        with pytest.raises(TimeoutError):
            job.process_ids(deadline=time.monotonic() - 1)
        assert not calls
    finally:
        job.close()
    with pytest.raises(RuntimeError, match="closed Job"):
        job.process_ids(deadline=time.monotonic() + 1)
    assert not calls


def test_query_failure_is_not_reported_as_an_empty_job(monkeypatch):
    job = Job()
    try:
        query_reply(monkeypatch, [(0, 0, [], 5)])
        with pytest.raises(OSError) as raised:
            job.process_ids(deadline=time.monotonic() + 1)
        assert raised.value.winerror == 5
    finally:
        job.close()


def test_actual_owned_job_lists_only_its_suspended_child_and_then_is_empty():
    job = Job()
    child = None
    try:
        assert job.process_ids(deadline=time.monotonic() + 1) == ()
        child = create_suspended([sys.executable, "-c", "pass"], job=job)
        assert job.process_ids(deadline=time.monotonic() + 1) == (child.pid,)
        assert job.contains(child) and child.alive
        assert job.terminate([child], timeout=3)
        assert job.process_ids(deadline=time.monotonic() + 1) == ()
    finally:
        job.finalize([child] if child else [], timeout=3)
