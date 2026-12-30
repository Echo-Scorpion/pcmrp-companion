"""Draft invitations point to existing supervisor work. They never confer access."""

from pydantic import Field, model_validator

from .history_names import history_names
from .lean_values import LeanConflict, LeanText
from .policy_values import Identity, Model
from .sop_handoff_schema import has_optional_note, has_sop_handoff
from .sop_routing import eligible
from .sop_values import SopPerson


class SopHandoff(Model):
    contributors: tuple[Identity, ...] = Field(default=(), max_length=8)
    note: LeanText | None = None
    ordered: bool = False

    @model_validator(mode="after")
    def validate_invite(self):
        if len(set(self.contributors)) != len(self.contributors) or self.note and not self.contributors:
            raise ValueError("Choose each colleague once and address the note to at least one colleague")
        return self


class SopHandoffView(Model):
    contributors: tuple[SopPerson, ...]
    note: LeanText | None
    ordered: bool
    unavailable: tuple[Identity, ...]


def lookup(db, key, revision):
    if not has_sop_handoff(db):
        return None
    return db.execute(
        "SELECT contributors,note,stages FROM companion_service.sop_handoffs WHERE procedure_id=%s AND revision=%s",
        (key, int(revision)),
    ).fetchone()


def for_review(db, key, revision, people):
    row = lookup(db, key, revision)
    if not row:
        return people, None
    stages = row["stages"]
    if stages:
        by_sid = {person.sid: person for person in people}
        if len(stages) != 2 or len(by_sid) != 2 or set(by_sid) != set(stages):
            raise LeanConflict("sop_stage")
        people = tuple(by_sid[sid] for sid in stages)
    names = history_names(db, row["contributors"])
    participants = set(row["contributors"]).union(person.sid for person in people)
    info = SopHandoffView(
        contributors=tuple(SopPerson(sid=sid, name=names.get(sid)) for sid in row["contributors"]),
        note=row["note"],
        ordered=bool(stages),
        unavailable=tuple(sorted(participants.difference(eligible(db)))),
    )
    return people, info


def record(db, command, revision):
    handoff = command.handoff
    key = command.content.procedure_id
    if handoff is None:
        # An older editor or library move cannot silently strip the review
        # order or note. Only an explicit empty handover clears them.
        if revision > 1 and lookup(db, key, revision - 1):
            raise LeanConflict("sop_team")
        return
    if not handoff.contributors and not handoff.ordered:
        return
    if not has_sop_handoff(db) or (not handoff.contributors and not has_optional_note(db)):
        raise LeanConflict("sop_team")
    if not set(handoff.contributors).issubset(eligible(db)):
        raise LeanConflict("sop_team")
    db.execute(
        "INSERT INTO companion_service.sop_handoffs(procedure_id,revision,contributors,note,stages) "
        "VALUES (%s,%s,%s,%s,%s)",
        (key, revision, list(handoff.contributors), handoff.note, list(command.approvers) if handoff.ordered else []),
    )


def check_turn(db, key, revision, assigned, signed, actor):
    row = lookup(db, key, revision)
    if not row or not row["stages"]:
        return
    stages = row["stages"]
    if (
        len(stages) != 2
        or set(stages) != {person.sid for person in assigned}
        or signed != stages[: len(signed)]
        or stages[len(signed) : len(signed) + 1] != [actor]
    ):
        raise LeanConflict("sop_stage")
    if not set(stages).issubset(eligible(db)):
        raise LeanConflict("sop_approver")


def queue_condition(db, contributing):
    if not has_sop_handoff(db):
        return " AND false" if contributing else ""
    match = (
        "SELECT 1 FROM companion_service.sop_handoffs h WHERE h.procedure_id=p.procedure_id AND h.revision=p.revision"
    )
    if contributing:
        return f" AND EXISTS ({match} AND %(sid)s=ANY(h.contributors))"
    return (
        f" AND NOT EXISTS ({match} AND cardinality(h.stages)>0"
        " AND h.stages[coalesce(r.ordinal,0)+1] IS DISTINCT FROM %(sid)s)"
    )
