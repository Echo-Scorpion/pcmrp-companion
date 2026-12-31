"""Seal the customer part of the verified address book in the private service snapshot."""

_REQUIRED = frozenset({"ID", "NAME", "TYPE", "STATUS"})
_FIELDS = _REQUIRED | {
    "PNAME",
    "ADDRESS",
    "ADDRESS2",
    "CITY",
    "STATE",
    "ZIP",
    "COUNTRY",
    "CONTACT",
    "PHONE",
    "E_MAIL",
    "FAXNO",
    "TERMS",
    "SHIPVIA",
}


def _text(row, key):
    value = row.get(key)
    # Never coerce an unexpected scalar into an ID, postal code or phone number.
    if not isinstance(value, str):
        return ""
    return " ".join(value.split())


def _customer(row):
    def field(name):
        return _text(row, name)

    city = ", ".join(filter(None, (field("CITY"), field("STATE"))))
    region = " ".join(filter(None, (city, field("ZIP"))))
    street = [field("ADDRESS"), field("ADDRESS2"), region, field("COUNTRY")]
    address = "\n".join(filter(None, (field("PNAME"), *street))) if any(street) else ""
    return (
        field("ID"),
        field("NAME"),
        field("STATUS"),
        address,
        field("CONTACT"),
        field("PHONE"),
        field("E_MAIL"),
        field("FAXNO"),
        field("TERMS"),
        field("SHIPVIA"),
    )


def seal_sales_customers(connection, reader):
    # Only the already-verified copy is used. Filter deleted rows and non-customers
    # before decoding any of the optional columns. Never select a memo or private note.
    rows = reader.read_table_fields(
        "ADDRBOOK", _FIELDS, required_fields=_REQUIRED, exact_scalars_only=True, match_text=("TYPE", "CUS")
    )
    connection.execute(
        "CREATE TABLE source_sales_customers (account_number TEXT, customer TEXT, status TEXT, postal_address TEXT, "
        "contact TEXT, phone TEXT, email TEXT, fax TEXT, terms TEXT, ship_via TEXT)"
    )
    connection.executemany(
        "INSERT INTO source_sales_customers VALUES (?,?,?,?,?,?,?,?,?,?)",
        (_customer(row) for row in rows if _text(row, "TYPE").upper() == "CUS"),
    )
