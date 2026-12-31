"""Sales-only customer identities and separate, revisioned Companion additions."""

import json
import re
from collections import Counter
from hashlib import sha256

from psycopg.types.json import Jsonb

from pcmrp.search import SearchQuery

from .sales_directory_schema import has_directory
from .sales_directory_values import (
    CustomerAdditions,
    SalesCustomerContact,
    SalesCustomerPage,
    SalesCustomerProfile,
    SalesCustomerReceipt,
    SalesCustomerSummary,
)
from .sales_domain import normalized
from .sales_values import SalesConflict
from .systems import require_system

_DUPLICATE = "Multiple records use this account number. Review them before using it on an order."


def _key(*parts):
    return sha256(json.dumps(parts, ensure_ascii=False).encode()).hexdigest()


def _imported(row, duplicates, index):
    account, name = row["account_number"], row["customer"]
    number = normalized(account)
    # One malformed legacy entry must not break the entire signed directory.
    # Keep the exact identity for matching but never copy a partial/cleaned contact.
    unsupported = any(
        len(row[key]) > 256 or (row[key] and not row[key].isprintable())
        for key in ("account_number", "customer", "contact", "email", "phone", "fax", "terms", "ship_via")
    ) or any(not line.isprintable() for line in row["postal_address"].split("\n") if line)
    warning = ""
    if not number or not name:
        warning = "Missing account number or customer name."
    elif duplicates:
        warning = _DUPLICATE
    elif unsupported:
        warning = "This imported account has unsupported text. Review it before use."
    elif normalized(row["status"]) not in {"", "APP"}:
        warning = "Check the status of this imported account before use."
    elif len(row["postal_address"]) > 1024:
        warning = "The main address is too long for an order."
    # Do not transfer saved contacts to a recycled ID or coalesce ambiguous records.
    key = _key("imported", number, normalized(name), index if duplicates or not number else None)
    contact = None
    if not unsupported and any(row[k] for k in ("contact", "email", "phone", "fax")):
        contact = SalesCustomerContact(
            name=row["contact"] or name or "Main office",
            role="Main",
            email=row["email"],
            phone=row["phone"],
            fax=row["fax"],
        )
    return SalesCustomerProfile(
        customer_id=key,
        origin="imported",
        account_number=account,
        customer=name,
        terms=row["terms"],
        ship_via=row["ship_via"],
        primary_contact=contact,
        main_address=row["postal_address"],
        address_count=int(bool(row["postal_address"])),
        contact_count=int(bool(contact)),
        addresses=(),
        contacts=(),
        revision="0",
        warning=warning,
        changed_by=None,
        changed_at=None,
    )


class CustomerSource:
    """Built only for the Sales address book. Older generations have no customer projection."""

    def __init__(self, reader):
        db = reader.snapshot.conn
        self.available = bool(
            db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_sales_customers'").fetchone()
        )
        self.profiles = {}
        self.numbers = set()
        if self.available:
            counts = Counter(
                normalized(row[0]) for row in db.execute("SELECT account_number FROM source_sales_customers")
            )
            for index, row in enumerate(db.execute("SELECT * FROM source_sales_customers ORDER BY rowid")):
                number = normalized(row["account_number"])
                profile = _imported(row, counts[number] > 1, index)
                self.profiles[profile.customer_id] = profile
                self.numbers.add(number)


def _current(db, source):
    # An addition belongs to a single exact identity. If it disappears on refresh,
    # keep its audit history private rather than displaying an orphan as a new customer.
    if not has_directory(db):
        raise SalesConflict("customer_unavailable")
    profiles = source.profiles.copy()
    local_numbers = set()
    for row in db.execute(
        "SELECT DISTINCT ON(customer_id) customer_id,revision,additions,actor_name,recorded_at "
        "FROM companion_service.sales_customer_revisions ORDER BY customer_id,revision DESC"
    ):
        extra = CustomerAdditions.model_validate_json(json.dumps(row["additions"]))
        key = row["customer_id"]
        if extra.header:
            number = normalized(extra.header.account_number)
            local_numbers.add(number)
            profile = SalesCustomerProfile(
                customer_id=key,
                origin="companion",
                **extra.header.model_dump(),
                primary_contact=None,
                main_address="",
                address_count=0,
                contact_count=0,
                addresses=(),
                contacts=(),
                revision="0",
                warning=_DUPLICATE if number in source.numbers else "",
                changed_by=None,
                changed_at=None,
            )
        else:
            profile = profiles.get(key)
            if not profile:
                continue
        profiles[key] = profile.model_copy(
            update=dict(
                contacts=extra.contacts,
                addresses=extra.addresses,
                address_count=profile.address_count + len(extra.addresses),
                contact_count=profile.contact_count + len(extra.contacts),
                revision=str(row["revision"]),
                changed_at=row["recorded_at"].isoformat(),
                changed_by=row["actor_name"],
            )
        )
    if local_numbers & source.numbers:
        for key, row in profiles.items():
            if row.origin == "imported" and normalized(row.account_number) in local_numbers:
                profiles[key] = row.model_copy(update={"warning": _DUPLICATE})
    return profiles, source.numbers | local_numbers


def _matches(row, matcher):
    people = (row.primary_contact, *row.contacts)
    return matcher.matches(
        row.account_number,
        row.customer,
        row.terms,
        row.ship_via,
        row.main_address,
        *(value for item in (*people, *row.addresses) if item for value in item.model_dump().values()),
    )


def _next(numbers):
    suffixes = (int(n[2:]) for n in numbers if re.fullmatch(r"C-[0-9]{6,18}", n))
    return f"C-{max(suffixes, default=0) + 1:06d}"


def customers(db, envelope, generation, captured, source, query):
    profiles, numbers = _current(db, source)
    detail = None
    items = ()
    if query.customer_id:
        detail = profiles.get(query.customer_id)
        if not detail:
            raise SalesConflict("customer_stale")
        total = 1
    else:
        matcher = SearchQuery(query.query)
        hits = [p for p in profiles.values() if not query.query or _matches(p, matcher)]
        hits.sort(key=lambda p: (normalized(p.customer), normalized(p.account_number), p.customer_id))
        total = len(hits)
        items = tuple(
            SalesCustomerSummary(**p.model_dump(include=set(SalesCustomerSummary.model_fields)))
            for p in hits[query.offset : query.offset + query.limit]
        )
    return SalesCustomerPage(
        **envelope,
        generation_id=generation,
        captured_at=captured,
        import_available=source.available,
        next_account=_next(numbers),
        total=total,
        items=items,
        detail=detail,
    )


def replay_customer(db, actor, command, digest, envelope):
    if not has_directory(db):
        raise SalesConflict("customer_unavailable")
    row = db.execute(
        "SELECT customer_id,revision,input_sha256 FROM companion_service.sales_customer_revisions "
        "WHERE actor_sid=%s AND command_id=%s",
        (actor.sid, command),
    ).fetchone()
    if not row:
        return
    if row["input_sha256"] != digest:
        raise SalesConflict("changed_command")
    return SalesCustomerReceipt(**envelope, customer_id=row["customer_id"], revision=str(row["revision"]))


def _validate_edit(db, actor, original, change):
    imported = original.origin == "imported"
    head = change.header
    if original.warning or imported != (head is None) or (head and head.account_number != original.account_number):
        raise SalesConflict("customer_invalid")
    same_header = not head or all(getattr(original, k) == v for k, v in head.model_dump().items())
    if same_header and original.contacts == change.contacts and original.addresses == change.addresses:
        raise SalesConflict("sales_no_change")
    if (
        not same_header
        or original.contacts != change.contacts[: len(original.contacts)]
        or original.addresses != change.addresses[: len(original.addresses)]
    ):
        # Any Sales employee can create a new customer and append additional
        # destinations or contacts. Existing shared facts require a supervisor to change.
        require_system(db, actor, "sales", supervise=True)


def save_customer(db, actor, envelope, source, change, command, digest):
    profiles, numbers = _current(db, source)
    key = change.customer_id
    if key is None:
        number = normalized(change.header.account_number)
        if number in numbers:
            raise SalesConflict("customer_duplicate")
        key = _key("companion", number)
    else:
        original = profiles.get(key)
        if original is None or original.revision != change.expected_revision:
            raise SalesConflict("customer_stale")
        _validate_edit(db, actor, original, change)
    revision = int(change.expected_revision) + 1
    values = CustomerAdditions(header=change.header, contacts=change.contacts, addresses=change.addresses)
    db.execute(
        "INSERT INTO companion_service.sales_customer_revisions "
        "(customer_id,revision,generation_id,additions,actor_sid,actor_name,assertion_id,command_id,input_sha256) "
        "SELECT %s,%s,%s,%s,p.sid,COALESCE(e.display_name,p.account_name,p.sid),%s,%s,%s "
        "FROM companion_service.principals p LEFT JOIN companion_service.employee_credentials e ON e.sid=p.sid "
        "WHERE p.sid=%s",
        (
            key,
            revision,
            change.expected_generation,
            Jsonb(values.model_dump(mode="json")),
            actor.assertion_id,
            command,
            digest,
            actor.sid,
        ),
    )
    return SalesCustomerReceipt(**envelope, customer_id=key, revision=str(revision))
