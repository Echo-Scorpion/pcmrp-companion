"""Check the scheduled failure decision only, using synthetic receipts in one private test directory."""

import json
import os
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from itertools import product
from pathlib import Path
from uuid import UUID

import pytest

CHECK = datetime(2026, 3, 15, 12, tzinfo=UTC)
OWNER = {"app": str(UUID(int=1)), "source": str(UUID(int=2))}
SID = "S-1-5-21-1-2-3-1001"
ALLOW = "permitted"
STOP = "Consecutive capture failures require inspection."
STALE = "Capture failure precedes the last successful check."


def _time(microseconds):
    return (CHECK + timedelta(microseconds=microseconds)).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _write(path, record):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(record), encoding="ascii")


def _case(root, offsets, outcome, other_checkpoint, *, current=30_000_000):
    checkpoint = ("a" if other_checkpoint else "b") * 64
    diagnostic = f"failure-{UUID(int=3).hex}.json"
    _write(
        root / "captures" / diagnostic,
        dict(
            schema="pcmrp-source-failure-1",
            stage=40,
            errorType="IOException",
            errorCode=-2147024864 if other_checkpoint else -2146232800,
            context=dict(sid=SID, sessionId=0, logonType=4, elevated=False),
            observedAtUtc=_time(current),
        ),
    )
    if outcome:
        _write(
            root / "admin/source-last-checked.json",
            dict(
                schema="companion-source-observation-1",
                instanceId=OWNER["app"],
                sourceInstanceId=OWNER["source"],
                requestId=UUID(int=4).hex,
                outcome=outcome,
                generationId=("c" if other_checkpoint else "d") * 64,
                cursor="3",
                capturedAtUtc=_time(-86_400_000_000),
                checkedAtUtc=_time(0),
            ),
        )
    history = [(offset, checkpoint) for offset in offsets]
    if other_checkpoint:
        # Interleaving other failures must not use either of this checkpoint's two chances.
        history.extend([(3, "b" * 64), (4, "b" * 64)])
    for index, (offset, previous) in enumerate(reversed(history), 10):
        key = UUID(int=index).hex
        _write(
            root / "admin/source-failures" / key / "complete.json",
            dict(
                schema="companion-failed-acquisition-archived-1",
                requestId=key,
                previousStateSha256=previous,
                observedAtUtc=_time(offset),
            ),
        )
    return dict(name=root.name, checkpoint=checkpoint, diagnostic=diagnostic)


@pytest.mark.skipif(sys.platform != "win32", reason="The scheduled capture decision uses Windows PowerShell 5.1")
def test_scheduled_capture_streak_resets_on_unchanged_and_published_checks(tmp_path):
    # Microseconds around the successful check, with and without that check.
    # An equal timestamp is not evidence that the failure preceded the check.
    histories = [
        ((), ALLOW, ALLOW),
        ((1,), ALLOW, ALLOW),
        ((-2, -1), STOP, ALLOW),
        ((-1, 1), STOP, ALLOW),
        ((0, 1), STOP, STOP),
        ((1, 2), STOP, STOP),
    ]
    cases, expected = [], {}
    for history, outcome, other in product(histories, (None, "unchanged", "published"), (False, True)):
        offsets, without_check, after_check = history
        root = tmp_path / f"case-{len(cases)}"
        cases.append(_case(root, offsets, outcome, other))
        expected[root.name] = after_check if outcome else without_check
    for outcome in ("unchanged", "published"):
        root = tmp_path / f"stale-{outcome}"
        cases.append(_case(root, (), outcome, False, current=-1))
        expected[root.name] = STALE

    _write(tmp_path / "inputs.json", dict(ids=OWNER, sid=SID, cases=cases))
    assert _measure(tmp_path, "capture_streak.ps1") == expected


def _measure(tmp_path, helper_file):
    powershell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    helper = Path(__file__).resolve().parent / "fixtures" / helper_file
    result = subprocess.run(
        [str(powershell), "-NoLogo", "-NoProfile", "-NonInteractive", "-File", str(helper)],
        cwd=tmp_path,
        env={
            **os.environ,
            "TEMP": str(tmp_path),
            "TMP": str(tmp_path),
            "PSModuleAnalysisCachePath": str(tmp_path / "ModuleAnalysisCache"),
        },
        shell=False,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        creationflags=subprocess.CREATE_NO_WINDOW,
        timeout=90,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


@pytest.mark.skipif(sys.platform != "win32", reason="The archive marker view uses Windows paths")
def test_archive_turnover_rechecks_real_replacements_and_never_swallows_other_losses(tmp_path):
    names = ["0000000100000019000000BD", "ABCDEF0123456789ABCDEF01"]
    cases = []
    expected = {}
    wal = Path("database/data/pg_wal")
    markers = wal / "archive_status"

    def example(parent, name, turns, permitted, *, omit=False, reject=False, enabled=True):
        key = f"tree-{len(cases)}"
        folder = tmp_path / key / parent
        folder.mkdir(parents=True)
        # An unaffected neighbour must still be checked after restarting this directory.
        (folder / "kept").write_bytes(b"still here")
        (folder / name).touch()
        cases.append(dict(key=key, turns=turns, omit=omit, reject=reject, enabled=enabled))
        if not permitted or not enabled or turns > 2:
            expected[key] = "missing"
        elif reject:
            expected[key] = "refused"
        else:
            expected[key] = [len(parent.parts) + 3 - int(omit), True, not omit, turns]

    for leaf in names:
        for folder, ext in [(wal, ""), (markers, ".ready"), (markers, ".done")]:
            for count in [1, 2, 3]:
                example(folder, leaf + ext, count, True)
            example(folder, leaf + ext, 1, True, omit=True)
            example(folder, leaf + ext, 1, True, reject=True)
            example(folder, leaf + ext, 1, True, enabled=False)
        for folder, name in (
            (markers, leaf),
            (markers, leaf + ".ready.bak"),
            (markers, leaf[:-1] + ".done"),
            (wal, leaf + ".ready"),
            (wal / "copy/archive_status", leaf + ".done"),
        ):
            example(folder, name, 1, False)

    _write(tmp_path / "inputs.json", cases)
    assert _measure(tmp_path, "archive_turnover.ps1") == expected
