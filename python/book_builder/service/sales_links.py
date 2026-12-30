"""Only the unposted, released remainder crosses into other opt-in Companion systems."""

import json
from decimal import Decimal

from psycopg.types.json import Jsonb

from .sales_domain import number
from .sales_source import SalesCatalog
from .sales_values import SalesDocument
from .store import StoreConflict

_CHECK = """INSERT INTO companion_service.sales_checks (order_id,revision,generation_id,blocked)
            VALUES (%s,%s,%s,%s)"""


def record_check(connection, order_id, revision, generation_id, blocked):
    connection.execute(_CHECK, (order_id, revision, generation_id, Jsonb(blocked)))


def _enabled(connection):
    row = connection.execute(
        "SELECT mode FROM companion_service.system_changes WHERE system_id='sales' ORDER BY revision DESC LIMIT 1"
    ).fetchone()
    return bool(row and row["mode"] != "off")


def _refresh_enabled(connection):
    installed = connection.execute("SELECT to_regclass('companion_service.sales_schema') AS name").fetchone()
    return bool(installed["name"]) and _enabled(connection)


def sales_demand_for_system(connection):
    """For an already authorized planner transaction only. No actor, prices, addresses or native demand cross here.

    Callers must validate enrollment and require_system for their own system in the same transaction.
    Match each current revision to its exact source generation. With no check there is no safe material release.
    """
    if not _enabled(connection):
        return ()
    orders = connection.execute(
        """SELECT s.order_id,s.status,s.snapshot,c.blocked FROM companion_service.sales_current s
           JOIN companion_service.sales_checks c USING (order_id,revision)
           JOIN companion_service.state t ON t.singleton AND c.generation_id=t.active_generation
           WHERE s.status='open' ORDER BY s.order_id"""
    )
    return tuple(line for order in orders for line in projected_lines(order))


def projected_lines(row):
    if row["status"] != "open" or row["blocked"] is None:
        return
    snapshot = row["snapshot"]
    for line in snapshot["document"]["lines"]:
        if line["line_id"] in row["blocked"]:
            continue
        for portion in line["releases"] if line["blanket"] else (line,):
            key = portion["line_id"]
            remaining = Decimal(portion["quantity"]) - Decimal(snapshot["fulfilled"].get(key, "0"))
            if remaining > 0 and portion["required_on"]:
                # A template is a NEW customer commitment. An overlapping native PO or serial is excluded above.
                yield {
                    "line_id": key,
                    "order_number": order_number(row["order_id"]),
                    "part_number": line["part_number"],
                    "quantity": number(remaining),
                    "required_on": portion["required_on"],
                    "unit": line["unit"],
                }


def order_number(order_id):
    return f"CS-{int(order_id):06d}"


class SalesRefresh:
    """Recheck actual serial classifications and newly overlapping native POs on publication.

    Older schemas and companies without this system need no catalog or writes. The reader is borrowed
    before the publication lock. Only eligibility by line identity is retained, never a native record.
    """

    def __init__(self, store):
        with store.transaction() as connection:
            store.state(connection)
            self.enabled = _refresh_enabled(connection)
        self.catalog = None

    def capture(self, reader):
        if self.enabled:
            self.catalog = SalesCatalog(reader)

    def record(self, connection, generation_id):
        # Recheck under the state lock shared with configuration and order changes.
        if not _refresh_enabled(connection):
            return
        rows = connection.execute(
            "SELECT order_id,revision,snapshot->'document' AS doc FROM companion_service.sales_current WHERE status='open'"
        ).fetchall()
        if not rows:
            return
        if self.catalog is None:
            raise StoreConflict("Sales was enabled during source preparation. Prepare the refresh again.")
        with connection.cursor() as cursor:
            cursor.executemany(
                _CHECK,
                (
                    (row["order_id"], row["revision"], generation_id, Jsonb(self.catalog.blocked(document_of(row))))
                    for row in rows
                ),
            )


def document_of(row):
    return SalesDocument.model_validate_json(json.dumps(row["doc"]))
