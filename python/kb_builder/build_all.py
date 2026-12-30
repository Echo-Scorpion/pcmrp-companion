"""
PCMRP Knowledge Base - Full Build Pipeline

Runs all extraction and build steps in order:
  1. extract_manual.py  - Docling PDF -> full markdown
  2. split_chapters.py  - Split markdown into chapter files
  3. extract_schema.py  - DBF -> SCHEMA.md
  4. build_index.py     - Generate INDEX.md + FAQ.md

Usage: python build_all.py [--skip-docling]
  --skip-docling  Skip the Docling extraction (Phase 1a) if you already have
                  the full markdown file from a previous run.
"""

import subprocess
import sys
import time
from pathlib import Path

SCRIPT_DIR = Path(__file__).parent
REPO_ROOT = SCRIPT_DIR.parent.parent  # python/ -> repo root
DATA_DIR = REPO_ROOT / "data"
FULL_MD_PATH = DATA_DIR / "knowledge-base" / "pcmrp_manual_960_full.md"

STEPS = [
    ("Phase 1a: Extract manual with Docling", "extract_manual.py"),
    ("Phase 1b: Split into chapter files", "split_chapters.py"),
    ("Phase 2:  Extract database schemas", "extract_schema.py"),
    ("Phase 3:  Build index", "build_index.py"),
]


def run_step(description: str, script: str) -> bool:
    """Run a single build step."""
    print(f"\n{'=' * 60}")
    print(f"  {description}")
    print(f"  Script: {script}")
    print(f"{'=' * 60}\n")

    script_path = SCRIPT_DIR / script
    if not script_path.exists():
        print(f"ERROR: Script not found: {script_path}")
        return False

    start = time.time()
    result = subprocess.run(
        [sys.executable, str(script_path)],
        cwd=str(SCRIPT_DIR),
    )
    elapsed = time.time() - start

    if result.returncode != 0:
        print(f"\nFAILED: {script} exited with code {result.returncode}")
        print(f"Time: {elapsed:.1f}s")
        return False

    print(f"\nCompleted in {elapsed:.1f}s")
    return True


def main():
    skip_docling = "--skip-docling" in sys.argv

    print("PCMRP Knowledge Base - Full Build Pipeline")
    print(f"Data directory: {DATA_DIR}")
    print()

    if skip_docling:
        if FULL_MD_PATH.exists():
            print("Skipping Docling extraction (--skip-docling)")
            print(f"Using existing: {FULL_MD_PATH}")
            steps = STEPS[1:]  # Skip Phase 1a
        else:
            print(f"ERROR: --skip-docling specified but {FULL_MD_PATH} does not exist.")
            print("Run without --skip-docling first.")
            sys.exit(1)
    else:
        steps = STEPS

    total_start = time.time()

    for description, script in steps:
        if not run_step(description, script):
            print(f"\nBuild failed at: {description}")
            sys.exit(1)

    total_elapsed = time.time() - total_start
    print(f"\n{'=' * 60}")
    print(f"  BUILD COMPLETE - Total time: {total_elapsed:.1f}s")
    print(f"{'=' * 60}")
    print()
    print("Next steps:")
    print("  1. Register MCP server:")
    print("     claude mcp add --transport stdio pcmrp -- python -m mcp_server.server")
    print("  2. Restart Claude Code to pick up the new MCP server and skill")
    print("  3. Ask a PCMRP question to test!")


if __name__ == "__main__":
    main()
