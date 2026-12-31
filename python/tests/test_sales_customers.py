"""Address Book projection from detached fixtures. Purchasing and unrelated people stay separate."""

import json

from tests.test_purchase_reporting import purchase_source
from tests.test_source_generation import prepare, source_files, write_table

CUSTOMER = dict(
    ID="P01",
    NAME="North utility",
    TYPE="CUS",
    STATUS="APP",
    PNAME="Attention office",
    ADDRESS="55 River Ave",
    ADDRESS2="Floor 2",
    CITY="Lake City",
    STATE="MN",
    ZIP="55041",
    COUNTRY="USA",
    CONTACT="Jules North",
    PHONE="555-0155",
    E_MAIL="orders@example.test",
    FAXNO="555-0161",
    SHIPVIA="Ground",
    TERMS="Net 30",
    COMMENT="PRIVATE MEMO",
)


def crm_files(root, *rows):
    root.mkdir()
    data = purchase_source(root)
    address = root / "sales"
    address.mkdir()
    write_table(
        address,
        "ADDRBOOK",
        "ID C(12); NAME C(50); TYPE C(3); STATUS C(3); TERMS C(20); PNAME C(41); "
        "ADDRESS C(40); ADDRESS2 C(40); CITY C(30); STATE C(12); ZIP C(12); COUNTRY C(35); "
        "CONTACT C(30); PHONE C(20); E_MAIL C(64); FAXNO C(20); SHIPVIA C(32); COMMENT M",
        [
            *rows,
            CUSTOMER | dict(ID="V001", TYPE="VEN", ADDRESS="Private supplier road"),
            CUSTOMER | dict(ID="E1", TYPE="EMP", CONTACT="Private employee"),
        ],
    )
    return data | {"ADDRBOOK.DBF": (address / "ADDRBOOK.DBF").read_bytes()}


def test_projection_includes_customers_without_orders_and_no_other_people_or_memos(tmp_path):
    sealed = prepare(
        tmp_path / "ready",
        crm_files(tmp_path / "data", CUSTOMER, CUSTOMER | dict(ID="P02", NAME="Western supply", CONTACT="Alex West")),
    )
    with sealed.open_reader() as (reader, _):
        db = reader.snapshot.conn
        rows = [dict(row) for row in db.execute("SELECT * FROM source_sales_customers ORDER BY account_number")]
        assert len(rows) == 2
        assert rows[0]["account_number"] == "P01" and rows[1]["contact"] == "Alex West"
        assert rows[0]["postal_address"].splitlines() == [
            "Attention office",
            "55 River Ave",
            "Floor 2",
            "Lake City, MN 55041",
            "USA",
        ]
        assert rows[0]["email"] == "orders@example.test" and rows[0]["terms"] == "Net 30"
        assert "private" not in json.dumps(rows).casefold()
        assert "P01" not in json.dumps([dict(row) for row in db.execute("SELECT * FROM sales")])


def test_legacy_snapshot_and_supplier_only_fields_are_supported(tmp_path):
    plain = prepare(tmp_path / "old", source_files(tmp_path / "plain"))
    with plain.open_reader() as (reader, _):
        assert not reader.snapshot.conn.execute(
            "SELECT 1 FROM sqlite_master WHERE name='source_sales_customers'"
        ).fetchone()
    sealed = prepare(tmp_path / "narrow", purchase_source(tmp_path))
    with sealed.open_reader() as (reader, _):
        row = reader.snapshot.conn.execute("SELECT * FROM source_sales_customers").fetchone()
        assert row["account_number"] == "X" and row["postal_address"] == row["email"] == ""
