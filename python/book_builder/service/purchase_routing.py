"""Route one pending decision between existing approvers. No grant is ever created."""

import json
from collections import Counter
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from hashlib import sha256

from pcmrp.production_planning import planning_as_of_date

from .purchase_limits import amount_problem, limit_from, verified_fees
from .purchase_values import (
    ApprovalChoices,
    ApprovalPerson,
    ApprovalRoute,
    PurchaseConflict,
    PurchaseDocument,
)


def _eligible(row, document, extra):
    return (
        row
        and row["enabled"]
        and (row["role"] == "Administrator" or (row["purchasing"] and row["approve_purchases"]))
        and not amount_problem(limit_from(row), document, extra)
    )


@dataclass(frozen=True)
class ApprovalPool:
    order_id: str
    revision: str
    today: date
    document: PurchaseDocument
    extra: Decimal
    prepared: set[str]
    people: dict[str, dict]

    @classmethod
    def read(cls, connection, row, document, *, pair=None):
        # Review existing permissions in one read. Do not search Windows,
        # enumerate accounts to the buyer or look up a name as an identity.
        records = connection.execute(
            """SELECT p.sid,p.enabled,p.role,p.purchasing,p.approve_purchases,p.access_revision,
               p.purchase_limit_amount,p.purchase_limit_currency,
               COALESCE(c.display_name,p.account_name) AS name
               FROM companion_service.principals p
               LEFT JOIN companion_service.employee_credentials c ON c.sid=p.sid
               WHERE p.enabled AND (p.role='Administrator' OR (p.purchasing AND p.approve_purchases))
               AND (%s::text[] IS NULL OR p.sid=ANY(%s::text[]))""",
            (pair, pair),
        )
        people = {}
        for person in records:
            name = (person["name"] or "").split("\\")[-1].strip()
            people[person["sid"]] = person | {"name": "" if name.upper().startswith("S-1-") else name}
        prepared = connection.execute(
            """SELECT DISTINCT actor_sid FROM companion_service.purchase_revisions
               WHERE order_id=%s AND revision BETWEEN %s AND %s
               AND action IN ('create','replacement','edit','submit','revise','request_cancel')""",
            (row["order_id"], row["issued_revision"] or 1, row["revision"]),
        )
        return cls(
            str(row["order_id"]),
            str(row["revision"]),
            date.fromisoformat(planning_as_of_date()),
            document,
            verified_fees(connection, row["order_id"]),
            {r["actor_sid"] for r in prepared},
            people,
        )

    def _contacts(self, sender):
        if sender in self.prepared:
            return "segregation", {}
        if not _eligible(self.people.get(sender), self.document, self.extra):
            return "authority", {}
        names = Counter(row["name"].casefold() for row in self.people.values())
        contacts = {}
        for sid, row in self.people.items():
            if (
                sid == sender
                or sid in self.prepared
                or not row["name"]
                or names[row["name"].casefold()] != 1
                or not _eligible(row, self.document, self.extra)
            ):
                continue
            identity = [
                self.order_id,
                self.revision,
                sender,
                self.people[sender]["access_revision"],
                sid,
                row["access_revision"],
                row["name"],
            ]
            key = sha256(json.dumps(identity).encode()).hexdigest()
            contacts[key] = sid
        return None if contacts else "none", contacts

    def options(self, sender):
        unavailable, contacts = self._contacts(sender)
        people = tuple(
            sorted(
                (ApprovalPerson(key=key, name=self.people[sid]["name"]) for key, sid in contacts.items()),
                key=lambda person: person.name.casefold(),
            )
        )
        return ApprovalChoices(today=self.today, unavailable=unavailable, people=people)

    def assign(self, sender, choice):
        if choice.through < self.today:
            raise PurchaseConflict("approval_route_expired")
        unavailable, contacts = self._contacts(sender)
        if unavailable == "segregation":
            raise PurchaseConflict("approval_separation")
        sid = contacts.get(choice.key)
        if not sid:
            raise PurchaseConflict("approval_route_changed")
        origin = self.people[sender]
        return {
            "assignment": {
                "revision": str(int(self.revision) + 1),
                "through": choice.through.isoformat(),
                "requested_by": origin["name"] or origin["role"],
                "substitute": self.people[sid]["name"],
            },
            "sender_sid": sender,
            "target_sid": sid,
            "sender_access": origin["access_revision"],
            "target_access": self.people[sid]["access_revision"],
        }

    def check(self, actor, revision, evidence):
        assignment = evidence["assignment"]
        if actor != evidence["target_sid"] or revision != assignment["revision"]:
            raise PurchaseConflict("approval_route_changed")
        if self.today > date.fromisoformat(assignment["through"]):
            raise PurchaseConflict("approval_route_expired")
        for role in ("sender", "target"):
            sid = evidence[role + "_sid"]
            person = self.people.get(sid)
            if (
                sid in self.prepared
                or not _eligible(person, self.document, self.extra)
                or person["access_revision"] != evidence[role + "_access"]
            ):
                raise PurchaseConflict("approval_route_changed")
        return evidence


def active_route(row, viewer):
    if row["status"] != "submitted" or row["action"] != "route_approval":
        return None
    evidence = row["evidence"]
    assignment = evidence["assignment"]
    return ApprovalRoute.model_validate_json(
        json.dumps(
            assignment
            | {
                "assigned_to_me": viewer is not None and evidence["target_sid"] == viewer.sid,
                "expired": assignment["through"] < planning_as_of_date(),
            }
        )
    )


def verify_assignment(connection, actor, row, document, revision):
    evidence = row["evidence"]
    pair = [evidence["sender_sid"], evidence["target_sid"]]
    return ApprovalPool.read(connection, row, document, pair=pair).check(actor.sid, revision, evidence)


def decision_assignment(connection, actor, row, document, command):
    # Independent approvers retain their own normal authority. The named
    # substitute must explicitly acknowledge this exact assignment.
    if row["action"] == "route_approval" and row["evidence"]["target_sid"] == actor.sid:
        return verify_assignment(connection, actor, row, document, command.acting_for)
    if command.acting_for:
        raise PurchaseConflict("approval_route_changed")
    return None
