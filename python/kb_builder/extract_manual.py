"""
PCMRP Manual Extraction - Phase 1a
Converts PCMRP_MANUAL_960.PDF to a single markdown file using Docling.
Run this first, then run split_chapters.py to split into chapter files.

Usage: python extract_manual.py
"""

import sys
import time
from pathlib import Path

# Resolve paths relative to this script
SCRIPT_DIR = Path(__file__).parent
REPO_ROOT = SCRIPT_DIR.parent.parent  # python/ -> repo root
DATA_DIR = REPO_ROOT / "data"
PDF_PATH = DATA_DIR / "pcmrp_copy" / "PCMRP_MANUAL_960.PDF"
OUTPUT_PATH = DATA_DIR / "knowledge-base" / "pcmrp_manual_960_full.md"


def main():
    if not PDF_PATH.exists():
        print(f"ERROR: PDF not found at {PDF_PATH}")
        sys.exit(1)

    import torch

    print(f"Source: {PDF_PATH}")
    print(f"Output: {OUTPUT_PATH}")
    print(
        f"CUDA: {torch.cuda.is_available()} ({torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'N/A'})"
    )
    print()

    # Import here so startup errors are clear
    from docling.backend.pypdfium2_backend import PyPdfiumDocumentBackend
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import AcceleratorOptions, PdfPipelineOptions
    from docling.document_converter import DocumentConverter, PdfFormatOption

    # Configure for GPU acceleration with OCR disabled (text-based PDF)
    pipeline_options = PdfPipelineOptions()
    pipeline_options.do_ocr = False
    pipeline_options.accelerator_options = AcceleratorOptions(device="cuda")

    converter = DocumentConverter(
        format_options={
            InputFormat.PDF: PdfFormatOption(
                pipeline_options=pipeline_options,
                backend=PyPdfiumDocumentBackend,
            )
        }
    )

    print("Starting Docling conversion (OCR disabled - text-based PDF)...")
    start = time.time()

    result = converter.convert(str(PDF_PATH))

    elapsed = time.time() - start
    print(f"Conversion completed in {elapsed:.1f} seconds")

    # Export to markdown
    md = result.document.export_to_markdown()
    print(f"Markdown output: {len(md):,} chars, {len(md.splitlines()):,} lines")

    # Write output
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(md, encoding="utf-8")
    print(f"Written to {OUTPUT_PATH}")


if __name__ == "__main__":
    main()
