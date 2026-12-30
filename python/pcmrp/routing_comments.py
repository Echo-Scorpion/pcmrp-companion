"""Read the twenty native routing or assembly instructions attached to a BOM parent."""

import json

from dbfread import DBF

from .source_capture import CaptureError

SLOT_NAMES = tuple(f"COMMENT{n}" for n in range(1, 21))
EMPTY_SLOTS = ("",) * 20


def import_routing_comments(connection, path):
    table = DBF(str(path), ignorecase=False)
    fields = {f.name: (f.type, f.length) for f in table.fields}
    if (
        fields.get("BOMNO") != ("C", 31)
        or table.encoding != "cp1252"
        or any(fields.get(name) != ("C", 78) for name in SLOT_NAMES)
    ):
        raise CaptureError("Unrecognized pc/MRP BOM Comments layout or code page")
    connection.execute("CREATE TABLE source_bom_routing (parent TEXT NOT NULL, slots TEXT NOT NULL)")
    connection.executemany(
        "INSERT INTO source_bom_routing VALUES (?,?)",
        ((row["BOMNO"].strip().upper(), json.dumps([row[name] for name in SLOT_NAMES])) for row in table),
    )
    connection.execute("CREATE INDEX source_bom_routing_parent ON source_bom_routing(parent)")
