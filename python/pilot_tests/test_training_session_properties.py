"""Explore corrected attendance using synthetic, already-authorized observations.

The row source supplies retained observation rows, in descending version order
per person and subject. These properties do not test SQL or storage isolation.
"""

from copy import deepcopy
from itertools import combinations, product
from types import SimpleNamespace

import pytest

from book_builder.service import skills_groups as groups
from book_builder.service import skills_session_edits as edits
from book_builder.service import skills_session_read
from book_builder.service.lean_values import LeanConflict, stored
from book_builder.service.skills_group_values import SkillsObservation, SkillsSessionDetails

SESSION = "S" + "A" * 24
GROUP = {"group_id": "DAY", "version": "2"}
PEOPLE = ("001", "0010", "002")
GAP = {"skill_id": "GAP", "skill": "Check gap", "procedure_id": "SOP", "procedure_revision": "10"}
DRAW = {
    "skill_id": "DRAW",
    "skill": "Read drawing",
    "manual": {"code": "DOC", "revision": "3", "sha256": "a" * 64},
}
OLDER_GAP = GAP | {"procedure_revision": "9"}
OLDER_DRAW = DRAW | {"manual": DRAW["manual"] | {"revision": "2", "sha256": "b" * 64}}


def _details(members, subjects):
    return stored(
        SkillsSessionDetails, dict(group=GROUP, members=members, subjects=subjects, reason="Correct attendance")
    )


def _proof(employee, subject, version):
    return {
        "employee_id": employee,
        "version": version,
        "procedure_id": None,
        "procedure_revision": None,
        "manual": None,
    } | subject


def _subsets(values):
    for size in range(1, len(values) + 1):
        yield from combinations(values, size)


def test_session_history_keeps_original_count_while_current_marks_follow_exact_sources():
    # Each employee has different retained editions. Name case, surrounding
    # whitespace and word spacing may change without changing the subject.
    catalog = [GAP, OLDER_GAP, DRAW, OLDER_DRAW]
    receipts = [
        ("001", 0, 12),
        ("001", 1, 8),
        ("001", 3, 7),
        ("0010", 1, 10),
        ("0010", 2, 4),
        ("002", 0, 3),
        ("002", 2, 6),
        ("002", 3, 2),
    ]
    rows = [_proof(employee, catalog[i], version) for employee, i, version in receipts]
    rows[0]["skill"] = "CHECK   gap"
    rows.extend(
        [
            _proof("001", DRAW | {"manual": DRAW["manual"] | {"sha256": "c" * 64}}, 11),
            _proof("0010", GAP | {"procedure_id": "OTHER"}, 15),
            _proof("002", OLDER_GAP | {"skill": "Different job"}, 9),
            _proof("EXIT", GAP, 1),
        ]
    )
    rows.sort(key=lambda r: (r["employee_id"], r["skill_id"], -r["version"]))
    original = deepcopy(rows)
    db = SimpleNamespace(execute=lambda *_: iter(rows))
    # An edit can select either edition of either skill, or both skills.
    selections = [(0,), (1,), (2,), (3,), *product((0, 1), (2, 3))]
    for members, selection in product(_subsets(PEOPLE), selections):
        expected = {
            (employee, catalog[i]["skill_id"]): str(version)
            for employee, i, version in receipts
            if employee in members and i in selection
        }
        for order in (members, members[::-1]):
            details = _details(order, [catalog[i] for i in selection])
            result = skills_session_read._marks(db, SESSION, details)
            assert result["observation_count"] == len(rows)
            assert len(result["checked"]) == len(expected)
            assert {(r.employee_id, r.skill_id): r.version for r in result["checked"]} == expected
    assert rows == original


def _command(employee="001", subject=GAP, **edits_to_command):
    proof = {key: value for key, value in subject.items() if key in {"procedure_id", "procedure_revision", "manual"}}
    data = dict(
        expected_context=dict(actor_sid="S-1-5-21-1-2-3-1001", instance_id="11111111-1111-4111-8111-111111111111"),
        session_id=SESSION,
        session_version="7",
        group=GROUP,
        employee_id=employee,
        employee_version="2",
        expected_version="4",
        skill_id=subject["skill_id"],
        observed=True,
        assessment=dict(
            kind="observed", trainer="Robin", assessed_on="2026-12-25", evidence="Measured the sample", level=2, **proof
        ),
    )
    return stored(SkillsObservation, data | edits_to_command)


def test_session_observation_requires_the_selected_person_subject_and_source_after_each_edit(monkeypatch):
    details = _details(PEOPLE[:2], (GAP, DRAW))
    saved = {"version": 7, "details": details.model_dump(mode="json")}
    monkeypatch.setattr(edits, "current", lambda *_: saved)
    targets = {
        (employee, item["skill_id"], 4): {
            "target": {
                "employee_id": employee,
                "employee": "Lee",
                "station": "Bay",
                "shift": "Day",
                "level": 3,
                **{k: v for k, v in item.items() if k != "procedure_revision"},
            }
        }
        for employee, item in product(PEOPLE, (GAP, DRAW))
    }
    db = SimpleNamespace(execute=lambda _query, key: SimpleNamespace(fetchone=lambda: targets.get(key)))
    references = (
        GAP,
        DRAW,
        OLDER_GAP,
        OLDER_DRAW,
        GAP | {"procedure_id": "OTHER"},
        DRAW | {"manual": DRAW["manual"] | {"sha256": "c" * 64}},
        {"skill_id": "EXTRA"},
    )
    for employee, ref, group_version, version, target_version in product(
        PEOPLE, references, ("1", "2"), ("6", "7", "8"), ("3", "4", "5")
    ):
        command = _command(
            employee,
            ref,
            group=GROUP | {"version": group_version},
            session_version=version,
            expected_version=target_version,
        )
        if version != "7":
            error = "stale_lean"
        elif employee == "002" or group_version != "2" or ref not in (GAP, DRAW):
            error = "skills_preview"
        elif target_version != "4":
            error = "stale_lean"
        else:
            accepted = edits.validate_observation(db, command)
            assert accepted.model_dump(mode="json") == ref
            continue
        with pytest.raises(LeanConflict, match=error):
            edits.validate_observation(db, command)
    assert saved["details"] == details.model_dump(mode="json")


def test_group_rejects_reused_proof_and_duplicate_subjects_without_blocking_individual_work(monkeypatch):
    monkeypatch.setattr(edits, "has_skills_session_edits", lambda _: True)
    sample = _command().model_dump(mode="json")
    sample["assessment"]["original"] = {
        "mime": "image/png",
        "alt": "One synthetic pixel",
        "data": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    }
    command = stored(SkillsObservation, sample)
    subject = _details(PEOPLE, [GAP]).subjects[0]
    notes = ("Measured the sample", "measured   THE sample", "Measured\nthe sample", "Measured the second sample")
    for employee, prior, note, same_photo in product(PEOPLE, (GAP, OLDER_GAP, DRAW), notes, (False, True)):
        row = _proof(employee, prior, 3) | {"same_photo": same_photo, "note": note}
        db = SimpleNamespace(execute=lambda *_args, previous=row: (previous,))
        if employee == "001" and prior == GAP:
            with pytest.raises(LeanConflict, match="stale_lean"):
                edits.check_duplicates(db, command, subject, groups._normalized)
        elif same_photo or note != notes[-1]:
            with pytest.raises(LeanConflict, match="skills_observation"):
                edits.check_duplicates(db, command, subject, groups._normalized)
        else:
            assert edits.check_duplicates(db, command, subject, groups._normalized) is None
