"""
PCMRP Schema Extraction - Phase 2
Reads all .dbf files and produces a pipe-delimited SCHEMA.md reference.

Usage: python extract_schema.py
"""

import os
import sys
from pathlib import Path

from dbfread import DBF

SCRIPT_DIR = Path(__file__).parent
REPO_ROOT = SCRIPT_DIR.parent.parent  # python/ -> repo root
DATA_DIR = REPO_ROOT / "data"
PCMRP_DATA = Path(os.environ.get("PCMRP_DATA_PATH") or DATA_DIR / "pcmrp_copy")
OUTPUT_PATH = DATA_DIR / "knowledge-base" / "SCHEMA.md"

# Patterns to exclude from schema (backups, temps, system files)
EXCLUDE_PREFIXES = ("char0", "char1", "tmp", "tmpb")
EXCLUDE_SUBSTRINGS = ("copy", "_old", "_bad", "foxuser", "grph")
EXCLUDE_EXACT = set()


def should_include(filename: str) -> bool:
    """Check if a .dbf file should be included in the schema."""
    lower = filename.lower()
    base = os.path.splitext(lower)[0]

    for prefix in EXCLUDE_PREFIXES:
        if base.startswith(prefix):
            return False

    for sub in EXCLUDE_SUBSTRINGS:
        if sub in lower:
            return False

    if base in EXCLUDE_EXACT:
        return False

    return True


def categorize_table(name: str) -> str:
    """Categorize a table by its purpose."""
    upper = name.upper()

    core = {
        "PARTMAST",
        "BOM",
        "PURCHASE",
        "SALES",
        "INVOICE",
        "RECEIVE",
        "STOCKTRA",
        "QUOTE",
        "REQUEST",
        "SHIPPING",
        "SHIPMENT",
        "SHIPITEM",
        "SHIPLOG",
        "SCHEDULE",
        "CONTACTS",
        "CONTACTLOG",
        "CONTDET",
    }
    accounting = {
        "TRANSACT",
        "TRANDETAIL",
        "CHARTACC",
        "BILLING",
        "CCARD",
        "STAXENT",
        "COSTSALE",
    }
    inventory = {
        "PARTVEND",
        "PARTPRICE",
        "CUSTPRICE",
        "SNLOT",
        "SNLOTDET",
        "CLOSEDAT",
        "MOVEMENT",
        "PIH",
    }
    config = {
        "USERSETS",
        "LISTS",
        "FORMSETS",
        "QUERIES",
        "DIVISION",
        "ROUTETMPLTS",
        "RTMPLATE",
        "INSPCRIT",
        "INSPECT",
        "INSPTPLT",
        "IMPTMPLT",
        "EDIRULES",
        "EDISETTING",
        "TERMCOND",
        "MSG",
        "TRANSLATION",
        "POPMSSG",
    }
    hr = {"EMPLOYEE", "EMPTIMESH", "LABORCODE"}
    quality = {"ECN", "INSPECT", "INSPCRIT", "INSPTPLT"}
    modules = {
        "ROUTING",
        "CALENDAR",
        "TASKS",
        "EFFL",
        "SANAL",
        "CARTPAGES",
        "FLINKS",
    }

    if upper in core:
        return "Core Business"
    if upper in accounting:
        return "Accounting"
    if upper in inventory:
        return "Inventory"
    if upper in config:
        return "Configuration"
    if upper in hr:
        return "HR/Employee"
    if upper in quality:
        return "Quality/ECN"
    if upper in modules:
        return "Optional Modules"
    return "Other"


def extract_schema():
    """Extract schema from all .dbf files."""
    dbf_files = sorted(
        [f for f in os.listdir(PCMRP_DATA) if f.lower().endswith(".dbf") and should_include(f)],
        key=str.lower,
    )

    print(f"Found {len(dbf_files)} tables to document (after filtering)")

    lines = []
    lines.append("# PCMRP Database Schema Reference")
    lines.append("")
    lines.append(f"Total tables: {len(dbf_files)}")
    lines.append("")
    lines.append("Format: `FIELD_NAME|TYPE|LENGTH.DECIMAL`")
    lines.append("")
    lines.append(
        "Types: C=Character, N=Numeric, D=Date, L=Logical, M=Memo, "
        "G=General, B=Double, F=Float, I=Integer, Y=Currency, T=DateTime"
    )
    lines.append("")

    # Group by category
    categorized: dict[str, list] = {}
    errors = []

    for fname in dbf_files:
        fpath = PCMRP_DATA / fname
        table_name = os.path.splitext(fname)[0].upper()
        category = categorize_table(table_name)

        try:
            table = DBF(str(fpath), load=False)
            record_count = table.header.numrecords
            fields = [(f.name, f.type, f.length, f.decimal_count) for f in table.fields]
        except Exception as e:
            errors.append((fname, str(e)))
            continue

        entry = {
            "name": table_name,
            "filename": fname,
            "fields": fields,
            "record_count": record_count,
            "field_count": len(fields),
        }

        if category not in categorized:
            categorized[category] = []
        categorized[category].append(entry)

    # Write by category
    category_order = [
        "Core Business",
        "Accounting",
        "Inventory",
        "Configuration",
        "HR/Employee",
        "Quality/ECN",
        "Optional Modules",
        "Other",
    ]

    for category in category_order:
        if category not in categorized:
            continue
        tables = categorized[category]
        lines.append(f"## {category}")
        lines.append("")

        for t in sorted(tables, key=lambda x: x["name"]):
            lines.append(f"### {t['name']} ({t['field_count']} fields, {t['record_count']:,} records)")
            lines.append(f"File: {t['filename']}")
            lines.append("```")
            for name, ftype, length, decimal in t["fields"]:
                if decimal > 0:
                    lines.append(f"{name}|{ftype}|{length}.{decimal}")
                else:
                    lines.append(f"{name}|{ftype}|{length}")
            lines.append("```")
            lines.append("")

    if errors:
        lines.append("## Errors")
        lines.append("")
        for fname, err in errors:
            lines.append(f"- {fname}: {err}")
        lines.append("")

    # Write output
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text("\n".join(lines), encoding="utf-8")
    print(f"Schema written to {OUTPUT_PATH}")

    total_tables = sum(len(v) for v in categorized.values())
    print(f"Documented {total_tables} tables across {len(categorized)} categories")
    if errors:
        print(f"Errors: {len(errors)}")


def main():
    if not PCMRP_DATA.exists():
        print(f"ERROR: Data directory not found at {PCMRP_DATA}")
        sys.exit(1)

    extract_schema()


if __name__ == "__main__":
    main()
