from pathlib import Path


def _pdf_library():
    try:
        import pymupdf
    except ImportError as exc:
        raise RuntimeError("This optional PDF tool requires PyMuPDF in the current environment.") from exc
    return pymupdf


def extract_pdf_info(pdf_path, max_pages=15, output_file=None):
    """Extract text and metadata from first N pages of a PDF"""
    fitz = _pdf_library()
    with fitz.open(pdf_path) as doc:
        output = []
        output.append(f"\n{'='*80}")
        output.append(f"FILE: {Path(pdf_path).name}")
        output.append(f"{'='*80}")
        output.append(f"Total pages: {len(doc)}")
        output.append(f"Reading pages: 1-{min(max_pages, len(doc))}")
        output.append(f"{'='*80}\n")

        for page_num in range(min(max_pages, len(doc))):
            page = doc[page_num]

            output.append(f"\n{'-'*80}")
            output.append(f"PAGE {page_num + 1}")
            output.append(f"{'-'*80}")
            output.append(f"Page size: {page.rect.width:.1f} x {page.rect.height:.1f} pts")
            output.append(f"Orientation: {'Landscape' if page.rect.width > page.rect.height else 'Portrait'}")

            # Extract text
            text = page.get_text()

            if text.strip():
                output.append(f"\nExtracted Text ({len(text)} chars):")
                output.append("-" * 40)
                output.append(text[:2000])  # First 2000 chars
                if len(text) > 2000:
                    output.append(f"\n... [truncated, {len(text) - 2000} more chars] ...")
            else:
                output.append("\n[No extractable text - likely scanned image or drawing]")

            # Check for images
            image_list = page.get_images()
            if image_list:
                output.append(f"\n[Contains {len(image_list)} embedded image(s) - likely engineering drawings/prints]")


    result_text = "\n".join(output)
    if output_file:
        output_file.write(result_text)
    return result_text


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Inspect user-supplied PDF files locally.")
    parser.add_argument("pdfs", type=Path, nargs="+")
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--max-pages", type=int, default=15)
    args = parser.parse_args()
    if args.max_pages < 1:
        parser.error("Use a positive page count.")
    for pdf in args.pdfs:
        if not pdf.is_file():
            parser.error(f"File unavailable: {pdf.name}")
    try:
        _pdf_library()
        with args.output.open("x", encoding="utf-8") as outfile:
            for pdf in args.pdfs:
                extract_pdf_info(str(pdf), max_pages=args.max_pages, output_file=outfile)
    except (OSError, RuntimeError, ValueError) as exc:
        parser.error(str(exc))
