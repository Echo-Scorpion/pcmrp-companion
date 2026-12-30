"""
PCMRP MCP Server
Provides tools for searching the PCMRP knowledge base, querying database
schemas, running live queries against .dbf files, and managing an FAQ cache.

Registered with: claude mcp add --transport stdio pcmrp -- python -m mcp_server.server
"""

import logging
import operator as comparison
import os
import re
from decimal import Decimal, InvalidOperation
from functools import lru_cache
from pathlib import Path

from dbfread import DBF
from mcp.server.fastmcp import FastMCP

# All logging to stderr (stdout is reserved for MCP JSON-RPC)
logging.basicConfig(level=logging.INFO, stream=__import__("sys").stderr)
log = logging.getLogger("pcmrp")

# ---------- Path resolution ----------

# Walk up from python/mcp_server/server.py to repo root, then into data/
REPO_ROOT = Path(__file__).resolve().parent.parent.parent  # python/mcp_server/ -> python/ -> repo root
DATA_DIR = REPO_ROOT / "data"
CHAPTERS_DIR = DATA_DIR / "knowledge-base" / "chapters"
SCHEMA_PATH = DATA_DIR / "knowledge-base" / "SCHEMA.md"
INDEX_PATH = DATA_DIR / "knowledge-base" / "INDEX.md"
FAQ_PATH = DATA_DIR / "knowledge-base" / "FAQ.md"
PCMRP_DATA = Path(os.environ.get("PCMRP_DATA_PATH") or DATA_DIR / "pcmrp_copy")

# ---------- In-memory data ----------

# Search index: list of (filename, heading, text) tuples
search_index: list[tuple[str, str, str]] = []

# Full chapter contents
chapters: dict[str, str] = {}

# Schema text
schema_text: str = ""

# Index text
index_text: str = ""

# FAQ entries
faq_entries: list[dict[str, str]] = []


def load_data():
    """Load all knowledge base data into memory at startup."""
    global schema_text, index_text
    chapters.clear()
    search_index.clear()
    faq_entries.clear()
    schema_text = index_text = ""

    # Load chapters and build search index
    if CHAPTERS_DIR.exists():
        for f in sorted(CHAPTERS_DIR.glob("*.md")):
            content = f.read_text(encoding="utf-8")
            chapters[f.name] = content

            # Split into sections for granular search
            parts = re.split(r"^(#{1,2}\s+.+)$", content, flags=re.MULTILINE)
            current_heading = f.stem
            current_text = ""
            for part in parts:
                if re.match(r"^#{1,2}\s+", part):
                    if current_text.strip():
                        search_index.append((f.name, current_heading, current_text))
                    current_heading = part.strip()
                    current_text = ""
                else:
                    current_text += part
            if current_text.strip():
                search_index.append((f.name, current_heading, current_text))

    log.info(f"Loaded {len(chapters)} chapters, {len(search_index)} sections")

    # Load schema
    if SCHEMA_PATH.exists():
        schema_text = SCHEMA_PATH.read_text(encoding="utf-8")
        log.info(f"Loaded schema ({len(schema_text):,} chars)")

    # Load index
    if INDEX_PATH.exists():
        index_text = INDEX_PATH.read_text(encoding="utf-8")
        log.info(f"Loaded index ({len(index_text):,} chars)")

    # Load FAQ
    if FAQ_PATH.exists():
        faq_text = FAQ_PATH.read_text(encoding="utf-8")
        for block in re.split(r"^### ", faq_text, flags=re.MULTILINE):
            if not block.strip():
                continue
            q_match = re.search(r"Q:\s*(.+)", block)
            a_match = re.search(r"A:\s*(.+?)(?=\nRef:|\Z)", block, re.DOTALL)
            r_match = re.search(r"Ref:\s*(.+)", block)
            if q_match:
                faq_entries.append(
                    {
                        "q": q_match.group(1).strip(),
                        "answer": a_match.group(1).strip() if a_match else "",
                        "ref": r_match.group(1).strip() if r_match else "",
                    }
                )
        log.info(f"Loaded {len(faq_entries)} FAQ entries")


# ---------- Load data at import time ----------
load_data()

# ---------- MCP Server ----------

mcp = FastMCP(
    "pcmrp",
    instructions=(
        "PCMRP ERP system knowledge base. Use these tools to answer questions "
        "about PCMRP workflows, database tables, settings, and troubleshooting."
    ),
)


@lru_cache(maxsize=4096)
def _search_terms(text: str) -> tuple[str, frozenset[str]]:
    lower = text.lower()
    return lower, frozenset(re.findall(r"\w+", lower))


@mcp.tool(
    description=(
        "Search the PCMRP v9.60 manual for relevant sections. "
        "Returns the top matching sections with snippets. "
        "Use for how-to questions, feature explanations, and troubleshooting."
    )
)
def pcmrp_search(query: str, max_results: int = 5) -> str:
    """Full-text search across all chapter files."""
    if not search_index:
        return "Knowledge base not loaded. Run the extraction scripts first."

    query_lower = query.lower()
    query_words = set(re.findall(r"\w+", query_lower))

    results = []
    for filename, heading, text in search_index:
        text_lower, text_words = _search_terms(text)
        heading_lower, heading_words = _search_terms(heading)
        score = 0

        # Exact phrase match (highest signal)
        if query_lower in heading_lower:
            score += 15
        if query_lower in text_lower:
            score += 10

        # Word overlap
        overlap = query_words & text_words
        score += len(overlap) * 2

        # Heading word overlap (boosted)
        h_overlap = query_words & heading_words
        score += len(h_overlap) * 3

        if score > 0:
            results.append((score, filename, heading, text))

    results.sort(key=lambda x: x[0], reverse=True)
    top = results[:max_results]

    if not top:
        return "No results found. Try different search terms."

    output = []
    for _score, filename, heading, text in top:
        snippet = text[:800].strip()
        if len(text) > 800:
            snippet += "\n..."
        output.append(f"### {heading}\n**Source:** {filename}\n\n{snippet}\n")

    return "\n---\n\n".join(output)


@mcp.tool(
    description=(
        "Get the database schema for a specific PCMRP table, "
        "or list all available tables if no table name is given. "
        "Use to understand database structure and field definitions."
    )
)
def pcmrp_schema(table: str = "") -> str:
    """Get schema for a specific table or list all tables."""
    if not schema_text:
        return "Schema not loaded. Run extract_schema.py first."

    if not table:
        # Return table listing
        tables = re.findall(r"^### (\w+)\s+\((.+?)\)", schema_text, re.MULTILINE)
        if not tables:
            return "No tables found in schema."
        lines = ["Available PCMRP tables:\n"]
        for name, info in tables:
            lines.append(f"  {name}: {info}")
        return "\n".join(lines)

    # Find specific table section
    table_upper = table.upper().replace(".DBF", "")
    pattern = rf"^### {re.escape(table_upper)}\b.*?(?=^### |\Z)"
    match = re.search(pattern, schema_text, re.MULTILINE | re.DOTALL)
    if match:
        return match.group(0).strip()

    return f"Table '{table}' not found. Use pcmrp_schema() to list all tables."


@mcp.tool(
    description=(
        "Query live PCMRP .dbf data. Returns records from the specified table. "
        "Use field_name, operator, and value for filtering. "
        "Operators: ==, !=, >, <, >=, <=, contains. "
        "Example: pcmrp_query('PARTMAST', 'PARTNO', 'contains', 'BOLT')"
    )
)
def pcmrp_query(
    table: str,
    field_name: str = "",
    operator: str = "",
    value: str = "",
    limit: int = 20,
) -> str:
    """Query live .dbf data with safe filtering (no eval)."""
    # Find the DBF file (case-insensitive)
    table_upper = table.upper().replace(".DBF", "")
    dbf_path = None
    for f in PCMRP_DATA.iterdir():
        if f.suffix.lower() == ".dbf" and f.stem.upper() == table_upper:
            dbf_path = f
            break

    if not dbf_path:
        return f"Table '{table}' not found in {PCMRP_DATA}."

    if isinstance(limit, bool) or not isinstance(limit, int) or limit <= 0:
        return "Limit must be a positive whole number."
    try:
        records = _query_records(DBF(str(dbf_path), load=False), field_name, operator, value, limit)
    except Exception as e:
        return f"Error reading {table}: {e}"
    if isinstance(records, str):
        return records

    if not records:
        return "No matching records found."

    # Format output - only show non-empty fields
    output = [f"Found {len(records)} record(s) from {table_upper}:\n"]
    for i, rec in enumerate(records):
        output.append(f"--- Record {i + 1} ---")
        for key, val in rec.items():
            if val is not None and str(val).strip():
                output.append(f"  {key}: {val}")
        if i >= limit - 1:
            break

    return "\n".join(output)


def _query_records(db, field_name: str, operator: str, value: str, limit: int) -> list[dict] | str:
    """Read only as far as the requested matches, retaining exact comparisons."""
    numeric = {">": comparison.gt, "<": comparison.lt, ">=": comparison.ge, "<=": comparison.le}
    actual_field = None
    if field_name and operator:
        if operator not in {"==", "!=", "contains", *numeric}:
            return f"Unknown operator '{operator}'. Use: ==, !=, >, <, >=, <=, contains"
        actual_field = next((field.name for field in db.fields if field.name.upper() == field_name.upper()), None)
        if actual_field is None:
            return f"Field '{field_name}' not found. Available fields: {', '.join(field.name for field in db.fields[:20])}..."
    expected = value.strip().lower()
    records = []
    for rec in db:
        matches = True
        if actual_field is not None:
            raw = rec.get(actual_field)
            text = "" if raw is None else str(raw).strip().lower()
            if operator == "==":
                matches = text == expected
            elif operator == "!=":
                matches = text != expected
            elif operator == "contains":
                matches = expected in text
            else:
                try:
                    matches = numeric[operator](Decimal(text or "0"), Decimal(expected))
                except InvalidOperation:
                    matches = False
        if matches:
            records.append(rec)
            if len(records) == limit:
                break
    return records


@mcp.tool(
    description=("Check the FAQ cache for previously answered PCMRP questions. Returns matching Q&A entries if found.")
)
def pcmrp_faq(query: str) -> str:
    """Search FAQ for previously answered questions."""
    if not faq_entries:
        return "No FAQ entries yet."

    query_lower = query.lower()
    query_words = set(re.findall(r"\w+", query_lower))

    matches = []
    for entry in faq_entries:
        q_lower = entry["q"].lower()
        q_words = set(re.findall(r"\w+", q_lower))
        overlap = query_words & q_words

        score = 0
        if query_lower in q_lower or q_lower in query_lower:
            score += 10
        score += len(overlap)

        if score >= 2:
            matches.append((score, entry))

    matches.sort(key=lambda x: x[0], reverse=True)

    if not matches:
        return "No matching FAQ entries found."

    output = []
    for _score, entry in matches[:3]:
        output.append(f"Q: {entry['q']}\nA: {entry['answer']}\nRef: {entry['ref']}\n")

    return "\n---\n".join(output)


@mcp.tool(
    description=(
        "Save a question and answer to the FAQ cache for future sessions. Call this after answering a PCMRP question."
    )
)
def pcmrp_faq_save(question: str, answer: str, reference: str = "") -> str:
    """Save a Q&A pair to FAQ.md."""
    # Deduplication: check for very similar existing questions
    q_words = set(re.findall(r"\w+", question.lower()))
    for existing in faq_entries:
        existing_words = set(re.findall(r"\w+", existing["q"].lower()))
        if q_words and existing_words:
            overlap = len(q_words & existing_words) / max(len(q_words), len(existing_words))
            if overlap > 0.8:
                # Update existing entry
                existing["answer"] = answer
                existing["ref"] = reference
                # Rewrite full FAQ file
                _rewrite_faq()
                return f"Updated existing FAQ entry (similar question found). Total: {len(faq_entries)}"

    # Add new entry
    entry = {"q": question, "answer": answer, "ref": reference}
    faq_entries.append(entry)

    # Append to file
    with open(FAQ_PATH, "a", encoding="utf-8") as f:
        f.write(f"\n### Q: {question}\n")
        f.write(f"A: {answer}\n")
        f.write(f"Ref: {reference}\n")

    return f"FAQ entry saved. Total FAQ entries: {len(faq_entries)}"


@mcp.tool(
    description=(
        "Return the full PCMRP knowledge base index showing all topics, "
        "chapter files, keywords, database table mappings, and cross-references."
    )
)
def pcmrp_index() -> str:
    """Return the full index for navigation."""
    if not index_text:
        return "Index not loaded. Run build_index.py first."
    return index_text


def _rewrite_faq():
    """Rewrite the full FAQ file from in-memory entries."""
    lines = ["# PCMRP FAQ\n", "Auto-populated as questions are answered.\n"]
    for entry in faq_entries:
        lines.append(f"\n### Q: {entry['q']}")
        lines.append(f"A: {entry['answer']}")
        lines.append(f"Ref: {entry['ref']}")
    FAQ_PATH.write_text("\n".join(lines), encoding="utf-8")


if __name__ == "__main__":
    mcp.run(transport="stdio")
