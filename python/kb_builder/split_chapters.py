"""
PCMRP Chapter Splitter - Phase 1b
Splits the Docling-generated full markdown into chapter files using the PDF TOC.

Requires: extract_manual.py to have been run first (produces pcmrp_manual_960_full.md)

Usage: python split_chapters.py
"""

import re
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).parent
REPO_ROOT = SCRIPT_DIR.parent.parent  # python/ -> repo root
DATA_DIR = REPO_ROOT / "data"
PDF_PATH = DATA_DIR / "pcmrp_copy" / "PCMRP_MANUAL_960.PDF"
FULL_MD_PATH = DATA_DIR / "knowledge-base" / "pcmrp_manual_960_full.md"
CHAPTERS_DIR = DATA_DIR / "knowledge-base" / "chapters"

# TOC entries to skip (not useful content)
SKIP_TITLES = {"pc-MRP Title Page", "pc-MRP Table of Contents"}


def slugify(text: str, max_len: int = 50) -> str:
    """Convert text to a filename-safe slug."""
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug[:max_len].rstrip("-")


def get_toc_chapters(pdf_path: Path) -> list[dict]:
    """Extract L1 chapter entries from the PDF TOC."""
    import fitz  # PyMuPDF is only needed for TOC extraction.

    doc = fitz.open(str(pdf_path))
    toc = doc.get_toc()
    doc.close()

    chapters = []
    for i, entry in enumerate(toc):
        level, title, page = entry
        if level != 1:
            continue
        title = title.strip()
        if title in SKIP_TITLES:
            continue

        # Extract section number and name
        match = re.match(r"^(\d+(?:\.\d+)*)\s+(.+)", title)
        if match:
            num = match.group(1).replace(".", "-")
            name = match.group(2).strip()
            filename = f"{num}-{slugify(name)}.md"
        else:
            filename = f"{slugify(title)}.md"

        chapters.append(
            {
                "toc_index": i,
                "title": title,
                "page": page,
                "filename": filename,
            }
        )

    return chapters


def find_heading_in_markdown(md_text: str, title: str) -> int | None:
    """Find the position of a heading in the markdown that matches the TOC title.

    Tries multiple matching strategies since Docling may format headings
    differently than the PDF TOC.
    """
    # Clean the title for matching
    clean_title = title.strip()

    # Strategy 1: Exact heading match (# Title or ## Title)
    pattern = rf"^#{{1,3}}\s+{re.escape(clean_title)}\s*$"
    match = re.search(pattern, md_text, re.MULTILINE | re.IGNORECASE)
    if match:
        return match.start()

    # Strategy 2: Match by section number prefix (e.g., "14.7" matches "14.7 ...")
    num_match = re.match(r"^(\d+(?:\.\d+)*)", clean_title)
    if num_match:
        section_num = num_match.group(1)
        # Look for heading starting with this section number
        pattern = rf"^#{{1,3}}\s+{re.escape(section_num)}[\s.\-]"
        match = re.search(pattern, md_text, re.MULTILINE)
        if match:
            return match.start()

    # Strategy 3: Match key words from the title (at least 3-word overlap)
    title_words = set(re.findall(r"\w{3,}", clean_title.lower()))
    if len(title_words) >= 2:
        for heading_match in re.finditer(r"^(#{1,3}\s+.+)$", md_text, re.MULTILINE):
            heading_text = heading_match.group(1).lower()
            heading_words = set(re.findall(r"\w{3,}", heading_text))
            overlap = title_words & heading_words
            if len(overlap) >= min(3, len(title_words)):
                return heading_match.start()

    return None


def split_markdown(md_text: str, chapters: list[dict]) -> dict[str, str]:
    """Split the full markdown into chapter segments."""
    # Find positions for each chapter heading
    positioned = []
    unmatched = []

    for ch in chapters:
        pos = find_heading_in_markdown(md_text, ch["title"])
        if pos is not None:
            positioned.append((pos, ch))
        else:
            unmatched.append(ch)

    if unmatched:
        print(f"WARNING: {len(unmatched)} chapters could not be matched in markdown:")
        for ch in unmatched[:10]:
            print(f"  - {ch['title']}")
        if len(unmatched) > 10:
            print(f"  ... and {len(unmatched) - 10} more")

    if not positioned:
        print("ERROR: No chapters matched. Cannot split.")
        sys.exit(1)

    # Sort by position in the document
    positioned.sort(key=lambda x: x[0])

    # Extract segments
    result = {}
    for i, (pos, ch) in enumerate(positioned):
        if i + 1 < len(positioned):
            next_pos = positioned[i + 1][0]
            content = md_text[pos:next_pos].rstrip() + "\n"
        else:
            content = md_text[pos:].rstrip() + "\n"

        result[ch["filename"]] = content

    return result


def main():
    if not PDF_PATH.exists():
        print(f"ERROR: PDF not found at {PDF_PATH}")
        sys.exit(1)

    if not FULL_MD_PATH.exists():
        print(f"ERROR: Full markdown not found at {FULL_MD_PATH}")
        print("Run extract_manual.py first.")
        sys.exit(1)

    print(f"PDF (for TOC): {PDF_PATH}")
    print(f"Markdown source: {FULL_MD_PATH}")
    print(f"Output dir: {CHAPTERS_DIR}")
    print()

    # Get chapter structure from PDF TOC
    chapters = get_toc_chapters(PDF_PATH)
    print(f"Found {len(chapters)} L1 chapters in PDF TOC")

    # Read the full markdown
    md_text = FULL_MD_PATH.read_text(encoding="utf-8")
    print(f"Full markdown: {len(md_text):,} chars")
    print()

    # Split into chapter files
    chapter_files = split_markdown(md_text, chapters)
    print(f"\nSuccessfully split into {len(chapter_files)} chapter files")

    # Write chapter files
    CHAPTERS_DIR.mkdir(parents=True, exist_ok=True)
    total_chars = 0
    for filename, content in sorted(chapter_files.items()):
        path = CHAPTERS_DIR / filename
        path.write_text(content, encoding="utf-8")
        total_chars += len(content)
        print(f"  {filename}: {len(content):,} chars")

    print(f"\nTotal: {total_chars:,} chars across {len(chapter_files)} files")
    print(f"Output directory: {CHAPTERS_DIR}")


if __name__ == "__main__":
    main()
