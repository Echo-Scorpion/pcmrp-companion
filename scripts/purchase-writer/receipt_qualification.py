"""Offline, one-line Receiver comparison. Inputs are detached observations, never paths."""

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta
from decimal import Context, Decimal, Inexact, localcontext
from hashlib import sha256
from typing import NamedTuple
from zoneinfo import ZoneInfo

from receipt_tables import OTHER_AREAS, TABLES, QualificationError, record_count, require, selected_rows


class Line(NamedTuple):
    po_number: str
    item_number: str
    part_number: str
    stock_unit: str
    purchase_unit: str
    units_per_purchase: Decimal
    ordered: Decimal
    freight: Decimal


class Event(NamedTuple):
    operation: str
    receiver_number: str
    stock_quantity: Decimal
    received_date: date
    area: str
    packing_slip: str
    freight: Decimal | None = None
    transfer_number: str | None = None
    debit_number: str | None = None


@dataclass(frozen=True, slots=True)
class Capture:
    source_id: str
    capture_id: str
    previous_id: str | None
    captured_at: datetime
    tables: Mapping[str, bytes | memoryview] = field(repr=False)


@dataclass(frozen=True, slots=True)
class Refresh:
    """Allowlisted facts from a separately checked refresh. No receipt or credential is opened."""

    source_id: str
    capture_id: str
    captured_at: datetime
    purchase_sha256: str
    partmast_sha256: str

    def check(self, final):
        require(
            self.source_id == final.source_id
            and self.capture_id == final.capture_id
            and isinstance(self.captured_at, datetime)
            and self.captured_at.utcoffset() == timedelta(0)
            and self.captured_at == final.captured_at,
            "refresh_identity",
        )
        for name, digest in (("PURCHASE", self.purchase_sha256), ("PARTMAST", self.partmast_sha256)):
            require(
                isinstance(digest, str) and digest.lower() == sha256(final.tables[name]).hexdigest(), "refresh_digest"
            )


@dataclass(frozen=True, slots=True)
class StoresObservation:
    """Selected rows and physical record counts retained at one original observation."""

    source_id: str
    observed_at: datetime
    counts: Mapping[str, int]
    # Keep selected_rows' (deleted, row) pairs. Missing status is not evidence
    # that a historical record was active, even if the final one is.
    records: Mapping[str, Sequence[tuple[bool, Mapping[str, str]]]] = field(repr=False)


@dataclass(frozen=True, slots=True)
class StoresProof:
    """Bind the normal PO/part refresh to the two separately observed document tables."""

    refresh: Refresh
    receive_sha256: str
    stocktra_sha256: str


class StoresPosition(NamedTuple):
    """Narrow final position. Does not certify a sequence of full historical captures."""

    receivers: tuple[str, ...]
    added_to_stores: Decimal
    line_on_order: Decimal
    part_on_order: Decimal
    receipt_freight: Decimal
    freight_difference: Decimal


class Result(NamedTuple):
    receipts: int
    transfers: int
    debits: int
    corrections: int
    usable: Decimal
    held: Decimal
    rejected: Decimal
    on_order: Decimal
    receipt_freight: Decimal
    freight_difference: Decimal
    refresh_matched: bool


ZERO = Decimal(0)
_AREAS = {
    "receive_po": ("Stores", "Hold"),
    "correct_receipt": ("Hold",),
    "accept_receipt": ("Stores",),
    "reject_receipt": ("Return",),
}


def _id(value, pattern=r"[0-9]{6}"):
    require(isinstance(value, str) and re.fullmatch(pattern, value) and value.strip("0"), "invalid_identity")


def _amount(value, places=3, *, zero=False):
    require(
        isinstance(value, Decimal)
        and value.is_finite()
        and 0 <= value < 10_000_000
        and (zero or value > 0)
        and value == value.quantize(Decimal(1).scaleb(-places)),
        "invalid_quantity",
    )


def _validate(line, events):
    require(isinstance(line, Line) and isinstance(events, Sequence) and events, "missing_expectations")
    _id(line.po_number)
    _id(line.item_number, r"[0-9]{4}")
    for name in (line.part_number, line.purchase_unit, line.stock_unit):
        require(isinstance(name, str) and name and name.isprintable() and name.strip() == name, "invalid_label")
    _amount(line.ordered)
    _amount(line.units_per_purchase, 6)
    _amount((line.ordered * line.units_per_purchase).normalize())
    _amount(line.freight, 2, zero=True)
    for event in events:
        require(isinstance(event, Event) and event.area in _AREAS.get(event.operation, ()), "invalid_operation")
        _id(event.receiver_number)
        _amount(event.stock_quantity)
        require(isinstance(event.received_date, date) and not isinstance(event.received_date, datetime), "invalid_date")
        slip = event.packing_slip
        require(
            isinstance(slip, str) and slip.strip() == slip and slip.isprintable() and len(slip) <= 20, "invalid_slip"
        )
        if event.operation == "receive_po":
            _amount(event.freight, 2, zero=True)
        else:
            require(event.freight is None, "unexpected_freight")
        if event.operation == "accept_receipt":
            _id(event.transfer_number, r"[A-Z][0-9]{5}")
        else:
            require(event.transfer_number is None, "unexpected_transfer")
        if event.operation == "reject_receipt":
            _id(event.debit_number)
        else:
            require(event.debit_number is None, "unexpected_debit")


def _day(text):
    require(re.fullmatch(r"[0-9]{2}/[0-9]{2}/[0-9]{4}", text), "invalid_date")
    return datetime.strptime(text, "%m/%d/%Y").date()


def _number(text):
    require(re.fullmatch(r"-?[0-9]{1,12}(?:\.[0-9]{1,6})?", text), "invalid_number")
    return Decimal(text)


def _check(row, expected, reason):
    for key, value in expected.items():
        observed = _number(row[key]) if isinstance(value, Decimal) else row[key]
        require(observed == value, reason)


class _Background:
    """Retain the global document maxima and only the history for this part or PO."""

    def __init__(self, line, check_latest):
        self.line = line
        self.fingerprint = sha256()
        self.outstanding = ZERO
        self._lines = {}
        self.check_latest = check_latest
        self.maxima: dict[str, str] = {}
        self.last_date = date.min

    def check_next(self, event):
        # Fixed-width keys sort numerically, then A00000 through Z99999.
        # Corrections update an existing document and reserve nothing new.
        if event.operation == "accept_receipt":
            require(event.transfer_number > self.maxima["STOCKTRA"], "transfer_sequence")
        elif event.operation in ("receive_po", "reject_receipt"):
            number = event.debit_number or event.receiver_number
            require(number > self.maxima["RECEIVE"], "receiver_sequence")

    def include(self, table, deleted, row):
        self.fingerprint.update(repr((table, deleted, row)).encode())
        if deleted or row["PARTNO"].upper() != self.line.part_number.upper():
            return
        if table == "RECEIVE" and self.check_latest:
            _id(row["RECEIVENO"])
            self.last_date = max(self.last_date, _day(row["DATERECD"]))
        if table != "PURCHASE":
            return
        key = row["PONO"], row["ITEMNO"]
        active = row["COMPLETE"] == "N"
        require(active or row["COMPLETE"] == "Y", "unknown_completion")
        require(key not in self._lines or not (active or self._lines[key]), "ambiguous_other_line")
        self._lines[key] = active
        if active:
            require(all(key) and row["UNIT"] == self.line.purchase_unit, "unknown_other_line")
            ordered, received = _number(row["ONORDER"]), _number(row["QTYREC"])
            require(0 <= received <= ordered, "invalid_other_line")
            self.outstanding += (ordered - received) * self.line.units_per_purchase


def _read(cut, line, receivers, transfers, check_latest, *, stores_only=False):
    require(set(cut.tables) == TABLES, "table_set")
    keys = {"PARTNO": {line.part_number}}
    result = {}
    background = _Background(line, check_latest)
    for table in sorted(TABLES):
        probes = dict(keys)
        if table in {"PURCHASE", "RECEIVE"}:
            probes["PONO"] = {line.po_number}
        if table in {"STOCKTRA", "RECEIVE"}:
            probes["RECEIVENO"] = receivers
        if table == "STOCKTRA":
            probes["STKTRANO"] = transfers
            probes["RELDOCNO"] = {line.po_number}
        records = result[table] = {}
        for deleted, row in selected_rows(table, cut.tables[table], probes, background.maxima):
            same_line = row.get("PONO") == line.po_number and row.get("ITEMNO") == line.item_number
            if stores_only:
                # Direct Stores has no linked transfer, even one without a
                # Receiver number. Never hide a second order line as history.
                same_po = row.get("PONO", "").strip() == line.po_number
                linked = row.get("RECEIVENO", "").strip() in receivers
                if table == "STOCKTRA":
                    require(not linked and row["RELDOCNO"].strip() != line.po_number, "unexpected_transfer")
                elif same_po or linked:
                    require(same_line, "unexpected_line")
            if (
                table == "PARTMAST"
                or same_line
                or row.get("RECEIVENO") in receivers
                or row.get("STKTRANO", "").upper() in transfers
            ):
                key = row.get("STKTRANO", row.get("RECEIVENO", "single"))
                require(not deleted and key and key not in records, "ambiguous_document")
                records[key] = row
            else:
                background.include(table, deleted, row)
    require(result["PURCHASE"] and result["PARTMAST"], "missing_line_or_part")
    return result, background


class _Opening:
    """The independently observed order basis and opening inventory."""

    def __init__(self, line, opening, background):
        self.line = line
        self.identities = {
            "PONO": line.po_number,
            "ITEMNO": line.item_number,
            "PARTNO": line.part_number,
            "UNIT": line.purchase_unit,
            "ONORDER": line.ordered,
        }
        self.master = opening["PARTMAST"]["single"]
        self.other_areas = {area: _number(self.master[area]) for area in OTHER_AREAS}
        self.physical = _number(self.master["ONHAND"]) + sum(self.other_areas.values())
        self.po_date = opening["PURCHASE"]["single"]["PODATE"]
        require(_number(self.master["ONORDER"]) == self.ordered + background.outstanding, "opening_order")
        require(_number(self.master["AREA7QTY"]) == 0, "unresolved_opening_hold")

    @property
    def ordered(self):
        return self.line.ordered * self.line.units_per_purchase


@dataclass
class _Totals:
    usable: Decimal = ZERO
    held: Decimal = ZERO
    rejected: Decimal = ZERO
    received: Decimal = ZERO
    freight: Decimal = ZERO
    debits: int = 0
    corrections: int = 0


@dataclass
class _Custody:
    latest_day: date
    correctable: str | None = None
    pending: dict[str, Decimal] = field(default_factory=dict)
    area_by_slip: dict[str, str] = field(default_factory=dict)

    def record_delivery(self, event):
        slip = event.packing_slip.casefold()
        first_area = self.area_by_slip.get(slip)
        if first_area is not None:
            # Native direct deliveries can each lack a slip. Inspection needs
            # an unambiguous link to the original held Receiver.
            require(slip == "" and first_area == event.area == "Stores", "duplicate_packing_slip")
        self.area_by_slip[slip] = event.area


class _Expected:
    """Apply each operation once against the independent opening basis."""

    def __init__(self, line, opening, background):
        self.basis = _Opening(line, opening, background)
        self.totals = _Totals()
        self.receivers = {}
        self.transfers = {}
        self.custody = _Custody(background.last_date)

    def _receiver(self, number, event, boxes, *, area, freight):
        self.custody.latest_day = max(self.custody.latest_day, event.received_date)
        # The movement is already in the running balances. Undo only its signed
        # quantity to recover the physical total before this individual document.
        after = self.basis.physical + self.totals.usable + self.totals.held
        self.receivers[number] = self.basis.identities | {
            "RECEIVENO": number,
            "ORGAREAQTY": after - boxes * self.basis.line.units_per_purchase,
            "QTYREC": boxes,
            "INTOAREA": area,
            "DATERECD": event.received_date.strftime("%m/%d/%Y"),
            "BACKORDER": self.basis.line.ordered - self.totals.received,
            "PACKLIST": event.packing_slip,
            "FREIGHT": freight,
        }

    def _transfer(self, event):
        self.totals.usable += event.stock_quantity
        self.transfers[event.transfer_number] = {
            "STKTRANO": event.transfer_number,
            "ACTION": "RECFB",
            "INVENTAREA": "7  QC HOLD",
            "RECEIVENO": event.receiver_number,
            "RELDOCNO": self.basis.line.po_number,
            "PARTNO": self.basis.line.part_number,
            "UNIT": self.basis.line.stock_unit,
            "QTYISSUED": ZERO,
            "RETURNQTY": event.stock_quantity,
            "DATEISSUE": event.received_date.strftime("%m/%d/%Y"),
        }

    def apply(self, event):
        number, qty = event.receiver_number, event.stock_quantity
        require(event.received_date >= _day(self.basis.po_date), "receipt_before_order")
        cutoff = self.basis.master["LASTPHYDAT"]
        if cutoff:
            require(event.received_date > _day(cutoff), "physical_count_cutoff")
        else:
            require(event.operation == "receive_po" and event.area == "Stores", "unknown_count_cutoff")
        # A release is a transfer in stock units. The other operations change
        # a receiving document in purchase units, including negative debits.
        if event.operation != "accept_receipt":
            boxes = qty / self.basis.line.units_per_purchase
            require(boxes == boxes.quantize(Decimal("0.001")), "inexact_purchase_quantity")
        custody = self.custody
        previous, custody.correctable = custody.correctable, None
        if event.operation == "receive_po":
            custody.record_delivery(event)
            self.totals.received += boxes
            require(self.totals.received <= self.basis.line.ordered, "excess_receipt")
            self.totals.freight += event.freight
            if event.area == "Stores":
                self.totals.usable += qty
                self._receiver(number, event, boxes, area="STORES", freight=event.freight)
            else:
                self.totals.held += qty
                custody.pending[number] = qty
                custody.correctable = number
                self._receiver(number, event, boxes, area="QC HOLD", freight=event.freight)
            return

        require(number in custody.pending and custody.pending[number] >= qty, "insufficient_hold")
        original = self.receivers[number]
        require(original["PACKLIST"] == event.packing_slip, "wrong_packing_slip")
        arrival = _day(original["DATERECD"])
        require(arrival <= event.received_date, "before_held_receipt")
        custody.pending[number] -= qty
        self.totals.held -= qty
        if event.operation == "correct_receipt":
            require(number == previous and custody.pending[number] > 0, "not_correctable")
            require(custody.latest_day <= arrival, "later_part_receipt")
            original["QTYREC"] -= boxes
            original["BACKORDER"] += boxes
            self.totals.received -= boxes
            self.totals.corrections += 1
        elif event.operation == "accept_receipt":
            self._transfer(event)
        elif event.operation == "reject_receipt":
            # The debit has its own number and retains the original, unique
            # slip. The reader deliberately never opens the free-text memo.
            self.totals.rejected += qty
            self.totals.debits += 1
            self._receiver(event.debit_number, event, -boxes, area="QC HOLD", freight=ZERO)
        else:
            raise QualificationError("unsupported_event")

    def check(self, tables):
        line, master = self.basis.line, self.basis.master
        _check(
            tables["PURCHASE"]["single"],
            self.basis.identities
            | {
                "QTYREC": self.totals.received,
                "REJQTY": self.totals.rejected / line.units_per_purchase,
                "COMPLETE": "Y" if self.totals.received == line.ordered else "N",
                "FREIGHT": line.freight,
                "PODATE": self.basis.po_date,
            },
            "purchase_mismatch",
        )
        _check(
            tables["PARTMAST"]["single"],
            {
                **self.basis.other_areas,
                "PARTNO": line.part_number,
                "UNIT": line.stock_unit,
                "POUNIT": line.purchase_unit,
                "PORATIO": line.units_per_purchase,
                "LASTPHYDAT": master["LASTPHYDAT"],
                "ONHAND": _number(master["ONHAND"]) + self.totals.usable,
                "AREA7QTY": _number(master["AREA7QTY"]) + self.totals.held,
                "ONORDER": _number(master["ONORDER"]) - self.totals.received * line.units_per_purchase,
            },
            "stock_mismatch",
        )
        for table, expected in (("RECEIVE", self.receivers), ("STOCKTRA", self.transfers)):
            require(tables[table].keys() == expected.keys(), "document_set")
            for number, document in expected.items():
                row = tables[table][number]
                # A native RECFB can leave its unused issue direction all spaces.
                # Preserve the raw evidence for every other comparison.
                if table == "STOCKTRA" and row["ACTION"] == "RECFB" and row["QTYISSUED"] == "":
                    row = row | {"QTYISSUED": "0"}
                _check(row, document, "document_mismatch")

    def result(self, refresh_matched):
        return Result(
            len(self.receivers) - self.totals.debits,
            len(self.transfers),
            self.totals.debits,
            self.totals.corrections,
            self.totals.usable,
            self.totals.held,
            self.totals.rejected,
            self.basis.ordered - self.totals.received * self.basis.line.units_per_purchase,
            self.totals.freight,
            self.totals.freight - self.basis.line.freight,
            refresh_matched,
        )


def checked_captures(captures, expected):
    """Require one ordered, complete chain of observations from one detached copy."""
    seen = set()
    prior = timestamp = source = None
    for index, cut in enumerate(captures):
        require(index < expected, "extra_capture")
        require(isinstance(cut, Capture) and isinstance(cut.tables, Mapping), "missing_capture")
        # A lazy mapping might return different images on two lookups. Read
        # and hash the very same four references, without duplicating the DBFs.
        cut = replace(cut, tables=dict(cut.tables))
        _id(cut.capture_id, r"[A-Za-z0-9_-]{1,128}")
        _id(cut.source_id, r"[A-Za-z0-9_-]{1,128}")
        require(source is None or source == cut.source_id, "source_changed")
        require(cut.capture_id not in seen and cut.previous_id == prior, "stale_capture")
        require(isinstance(cut.captured_at, datetime) and cut.captured_at.utcoffset() == timedelta(0), "utc_required")
        require(timestamp is None or timestamp < cut.captured_at, "capture_out_of_order")
        seen.add(cut.capture_id)
        prior, timestamp, source = cut.capture_id, cut.captured_at, cut.source_id
        yield cut
    require(len(seen) == expected, "missing_capture")


def _observations(line, events, captures, refresh):
    receivers = {event.receiver_number for event in events}
    receivers.update(event.debit_number for event in events if event.debit_number is not None)
    transfers = {event.transfer_number for event in events if event.transfer_number is not None}
    check_latest = any(event.operation == "correct_receipt" for event in events)
    for index, cut in enumerate(checked_captures(captures, len(events) + 1)):
        timestamp = cut.captured_at
        tables, background = _read(cut, line, receivers, transfers, check_latest)
        if index == len(events) and refresh is not None:
            require(isinstance(refresh, Refresh), "invalid_refresh")
            refresh.check(cut)
        del cut
        yield timestamp.astimezone(ZoneInfo("America/Chicago")).date(), tables, background


def _stores_rows(observation, source, counts, previous):
    require(isinstance(observation, StoresObservation) and observation.source_id == source, "source_changed")
    stamp = observation.observed_at
    require(isinstance(stamp, datetime) and stamp.utcoffset() == timedelta(0), "utc_required")
    require(previous is None or previous < stamp, "observation_order")
    sizes = dict(observation.counts)
    require(sizes == counts and all(type(n) is int and n >= 0 for n in sizes.values()), "observation_counts")
    records = {}
    for name, rows in observation.records.items():
        records[name] = []
        for deleted, row in rows:
            require(deleted is False, "inactive_observation")
            records[name].append(dict(row))
    require(set(records) == TABLES and not records["STOCKTRA"], "observation_scope")
    result = {"STOCKTRA": {}}
    for name in ("PARTMAST", "PURCHASE"):
        require(len(records[name]) == 1, "ambiguous_document")
        result[name] = {"single": records[name][0]}
    receipts = records["RECEIVE"]
    indexed = {row["RECEIVENO"]: row for row in receipts}
    require(len(receipts) == len(indexed), "ambiguous_document")
    result["RECEIVE"] = indexed
    return stamp, result


def _stores_position(line, events, observations, final, proof):
    _validate(line, events)
    require(len(observations) == len(events) + 1, "observation_count")
    require(all(e.area == "Stores" and e.operation == "receive_po" for e in events), "stores_only")
    numbers = tuple(e.receiver_number for e in events)
    require(numbers == tuple(sorted(set(numbers))), "receiver_sequence")
    require(isinstance(proof, StoresProof) and isinstance(proof.refresh, Refresh), "invalid_refresh")
    require(isinstance(final, Capture) and final.previous_id is None, "invalid_final_capture")
    final = replace(final, tables=dict(final.tables))
    for value in (final.source_id, final.capture_id):
        _id(value, r"[A-Za-z0-9_-]{1,128}")
    require(set(final.tables) == TABLES, "table_set")
    Refresh.check(proof.refresh, final)
    for name, digest in (("RECEIVE", proof.receive_sha256), ("STOCKTRA", proof.stocktra_sha256)):
        require(isinstance(digest, str) and digest.lower() == sha256(final.tables[name]).hexdigest(), "document_digest")

    tables, background = _read(final, line, set(numbers), set(), False, stores_only=True)
    counts = {name: record_count(name, image) for name, image in final.tables.items()}
    counts["RECEIVE"] -= len(events)
    stamp, opening = _stores_rows(observations[0], final.source_id, counts, None)
    expected = _Expected(line, opening, background)
    expected.check(opening)
    local = ZoneInfo("America/Chicago")
    require(_day(expected.basis.po_date) <= stamp.astimezone(local).date(), "unissued_order")
    for event, observation in zip(events, observations[1:], strict=True):
        counts["RECEIVE"] += 1
        stamp, recorded = _stores_rows(observation, final.source_id, counts, stamp)
        require(event.received_date <= stamp.astimezone(local).date(), "capture_before_event")
        expected.apply(event)
        expected.check(recorded)
    require(stamp < final.captured_at, "stale_refresh")
    expected.check(tables)
    result = expected.result(True)
    require(result.on_order == 0, "incomplete_line")
    return StoresPosition(
        numbers,
        result.usable,
        result.on_order,
        background.outstanding,
        result.receipt_freight,
        result.freight_difference,
    )


def checked_stores(
    line: Line, events: Sequence[Event], observations: Sequence[StoresObservation], final: Capture, proof: StoresProof
) -> StoresPosition:
    """Check one completed single-line Stores order after an independent, read-only refresh.

    Earlier selected rows can prove the observed states, never the unobserved
    history. Reuse the full comparator's quantities and custody checks without
    manufacturing any missing predecessor images or document maxima.
    """
    try:
        with localcontext(Context(prec=48)) as context:
            context.traps[Inexact] = True
            return _stores_position(line, tuple(events), tuple(observations), final, proof)
    except QualificationError:
        raise
    except (ArithmeticError, AttributeError, BufferError, LookupError, TypeError, ValueError):
        raise QualificationError("invalid_or_incomplete_evidence") from None


def compare(
    line: Line, events: Sequence[Event], captures: Iterable[Capture], *, refresh: Refresh | None = None
) -> Result:
    """Compare the issued baseline and one subsequent detached image per event."""
    try:
        with localcontext(Context(prec=48)) as context:
            context.traps[Inexact] = True
            events = tuple(events)
            _validate(line, events)
            cuts = _observations(line, events, captures, refresh)
            day, opening, baseline = next(cuts)
            expected = _Expected(line, opening, baseline)
            require(_day(expected.basis.po_date) <= day, "unissued_order")
            expected.check(opening)
            previous = baseline
            for event in events:
                previous.check_next(event)
                day, observed, background = next(cuts)
                require(event.received_date <= day, "capture_before_event")
                require(background.fingerprint.digest() == baseline.fingerprint.digest(), "surrounding_history_changed")
                expected.apply(event)
                expected.check(observed)
                previous = background
            require(next(cuts, None) is None, "extra_capture")
            return expected.result(refresh is not None)
    except QualificationError:
        raise
    except (ArithmeticError, LookupError, StopIteration, TypeError, ValueError):
        raise QualificationError("invalid_or_incomplete_evidence") from None
