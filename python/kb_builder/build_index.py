"""
PCMRP Index Builder - Phase 3
Builds INDEX.md by scanning chapter files and SCHEMA.md.
Also creates an empty FAQ.md.

Requires: extract_manual.py + split_chapters.py + extract_schema.py to have run first.

Usage: python build_index.py
"""

import re
import sys
from collections import Counter
from pathlib import Path

SCRIPT_DIR = Path(__file__).parent
REPO_ROOT = SCRIPT_DIR.parent.parent  # python/ -> repo root
DATA_DIR = REPO_ROOT / "data"
CHAPTERS_DIR = DATA_DIR / "knowledge-base" / "chapters"
SCHEMA_PATH = DATA_DIR / "knowledge-base" / "SCHEMA.md"
INDEX_PATH = DATA_DIR / "knowledge-base" / "INDEX.md"
FAQ_PATH = DATA_DIR / "knowledge-base" / "FAQ.md"

# Stop words to exclude from keyword extraction
STOP_WORDS = {
    "the",
    "and",
    "for",
    "are",
    "but",
    "not",
    "you",
    "all",
    "can",
    "had",
    "her",
    "was",
    "one",
    "our",
    "out",
    "has",
    "have",
    "will",
    "from",
    "they",
    "been",
    "said",
    "each",
    "which",
    "their",
    "this",
    "that",
    "with",
    "would",
    "there",
    "what",
    "about",
    "when",
    "make",
    "like",
    "time",
    "just",
    "know",
    "take",
    "into",
    "year",
    "your",
    "some",
    "could",
    "them",
    "than",
    "other",
    "then",
    "now",
    "look",
    "only",
    "come",
    "over",
    "such",
    "also",
    "back",
    "after",
    "use",
    "two",
    "how",
    "first",
    "well",
    "way",
    "even",
    "new",
    "want",
    "because",
    "any",
    "these",
    "give",
    "most",
    "see",
    "page",
    "click",
    "enter",
    "select",
    "press",
    "field",
    "button",
    "screen",
    "window",
    "menu",
    "option",
    "number",
    "date",
    "name",
    "type",
    "list",
    "file",
    "data",
    "record",
    "item",
    "note",
    "example",
    "following",
    "using",
    "used",
    "does",
    "section",
    "chapter",
    "below",
    "above",
    "figure",
    "shown",
    "display",
    "print",
    "edit",
    "view",
    "delete",
    "save",
    "open",
    "close",
    "add",
    "remove",
    "change",
    "set",
    "get",
    "put",
}

# Key domain terms for cross-referencing
DOMAIN_TERMS = [
    "cost",
    "part number",
    "BOM",
    "bill of materials",
    "invoice",
    "purchase order",
    "sales order",
    "receiver",
    "stockroom",
    "work order",
    "MRP",
    "accounting",
    "general ledger",
    "chart of accounts",
    "accounts payable",
    "accounts receivable",
    "credit memo",
    "debit memo",
    "serial number",
    "lot number",
    "barcode",
    "ECN",
    "routing",
    "inspection",
    "quote",
    "inventory",
    "on hand",
    "on order",
    "on demand",
    "WIP",
    "FIFO",
    "average cost",
    "standard cost",
    "last cost",
    "address book",
    "customer",
    "vendor",
    "employee",
    "physical inventory",
    "cycle count",
    "audit trail",
    "shipper",
    "shipment",
    "label",
    "report",
    "macro",
    "password",
    "backup",
    "import",
    "export",
    "QuickBooks",
    "tax",
    "check",
    "payment",
    "deposit",
    "commission",
    "shortage",
    "surplus",
    "scrap",
    "yield",
    "transfer",
]


def extract_table_names(schema_path: Path) -> list[str]:
    """Extract table names from SCHEMA.md."""
    if not schema_path.exists():
        return []
    text = schema_path.read_text(encoding="utf-8")
    return re.findall(r"^### (\w+)\s+\(", text, re.MULTILINE)


def extract_keywords(text: str, top_n: int = 15) -> list[str]:
    """Extract top keywords from text, excluding stop words."""
    words = re.findall(r"\b[a-zA-Z]{3,}\b", text.lower())
    filtered = [w for w in words if w not in STOP_WORDS]
    counts = Counter(filtered)
    return [word for word, _ in counts.most_common(top_n)]


def extract_headings(text: str) -> tuple[str, list[str]]:
    """Extract H1 title and H2 section headings from markdown."""
    h1_match = re.search(r"^#\s+(.+)$", text, re.MULTILINE)
    h1 = h1_match.group(1).strip() if h1_match else "Unknown"

    h2s = re.findall(r"^##\s+(.+)$", text, re.MULTILINE)
    return h1, [h.strip() for h in h2s]


def find_table_mentions(text: str, table_names: list[str]) -> list[str]:
    """Find which database table names are mentioned in the text."""
    text_upper = text.upper()
    mentioned = []
    for name in table_names:
        if name.upper() in text_upper:
            mentioned.append(name)
    return mentioned


def build_cross_references(chapters: dict[str, str], terms: list[str]) -> dict[str, list[str]]:
    """Build cross-reference map: term -> list of chapter files."""
    xref: dict[str, list[str]] = {}
    for term in terms:
        term_lower = term.lower()
        matching_files = []
        for filename, text in chapters.items():
            if term_lower in text.lower():
                matching_files.append(filename)
        if len(matching_files) >= 2:  # Only include terms in 2+ chapters
            xref[term] = matching_files
    return xref


def main():
    if not CHAPTERS_DIR.exists() or not list(CHAPTERS_DIR.glob("*.md")):
        print(f"ERROR: No chapter files found in {CHAPTERS_DIR}")
        print("Run extract_manual.py and split_chapters.py first.")
        sys.exit(1)

    # Load all chapters
    chapters: dict[str, str] = {}
    for path in sorted(CHAPTERS_DIR.glob("*.md")):
        chapters[path.name] = path.read_text(encoding="utf-8")
    print(f"Loaded {len(chapters)} chapter files")

    # Get table names from schema
    table_names = extract_table_names(SCHEMA_PATH)
    print(f"Found {len(table_names)} table names in schema")

    # Build topic index
    lines = []
    lines.append("# PCMRP Knowledge Base Index")
    lines.append("")
    lines.append("## Topic Index")
    lines.append("FILE|TITLE|KEYWORDS|TABLES")

    for filename in sorted(chapters.keys()):
        text = chapters[filename]
        h1, h2s = extract_headings(text)
        keywords = extract_keywords(text)
        tables = find_table_mentions(text, table_names)

        kw_str = ",".join(keywords[:10])
        tbl_str = ",".join(tables[:8])
        lines.append(f"{filename}|{h1}|{kw_str}|{tbl_str}")

    # Build cross-reference map
    lines.append("")
    lines.append("## Cross-Reference Map")
    lines.append("TERM|FILES")

    xref = build_cross_references(chapters, DOMAIN_TERMS)
    for term in sorted(xref.keys(), key=str.lower):
        files = ",".join(xref[term])
        lines.append(f"{term}|{files}")

    # Build table-to-chapter map
    lines.append("")
    lines.append("## Table-to-Chapter Map")
    lines.append("TABLE|PRIMARY_FILE|RELATED_FILES")

    table_file_map: dict[str, list[str]] = {}
    for filename, text in chapters.items():
        for tbl in find_table_mentions(text, table_names):
            if tbl not in table_file_map:
                table_file_map[tbl] = []
            table_file_map[tbl].append(filename)

    for tbl in sorted(table_file_map.keys()):
        files = table_file_map[tbl]
        primary = files[0]
        related = ",".join(files[1:]) if len(files) > 1 else ""
        lines.append(f"{tbl}|{primary}|{related}")

    # Write INDEX.md
    INDEX_PATH.parent.mkdir(parents=True, exist_ok=True)
    INDEX_PATH.write_text("\n".join(lines), encoding="utf-8")
    print(f"Index written to {INDEX_PATH}")
    print(f"  Topics: {len(chapters)}")
    print(f"  Cross-references: {len(xref)}")
    print(f"  Table mappings: {len(table_file_map)}")

    # Create empty FAQ.md
    if not FAQ_PATH.exists():
        FAQ_PATH.write_text(
            "# PCMRP FAQ\n\nAuto-populated as questions are answered.\n\n",
            encoding="utf-8",
        )
        print(f"Created empty FAQ at {FAQ_PATH}")
    else:
        print(f"FAQ already exists at {FAQ_PATH}")


if __name__ == "__main__":
    main()
