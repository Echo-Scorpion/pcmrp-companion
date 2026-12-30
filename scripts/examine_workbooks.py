from pathlib import Path


def _pdf_library():
    try:
        import pymupdf
    except ImportError as exc:
        raise RuntimeError("This optional PDF tool requires PyMuPDF in the current environment.") from exc
    return pymupdf


def examine_pdf(pdf_path, pages_range="1-15"):
    """Extract text and metadata from PDF pages"""

    print(f"\n{'='*80}")
    print(f"EXAMINING: {Path(pdf_path).name}")
    print(f"{'='*80}\n")

    with _pdf_library().open(pdf_path) as doc:

        # Parse page range
        start, end = pages_range.split('-')
        start = int(start) - 1  # Convert to 0-indexed
        if start < 0 or start >= len(doc) or int(end) <= start:
            raise ValueError("Choose an ascending page range that begins in the document.")
        end = min(int(end), len(doc))  # Don't exceed document length

        print(f"Total pages in document: {len(doc)}")
        print(f"Examining pages: {start+1} to {end}")
        print(f"\n{'-'*80}\n")

        for page_num in range(start, end):
            page = doc[page_num]

            print(f"\n{'#'*80}")
            print(f"PAGE {page_num + 1}")
            print(f"{'#'*80}\n")

            # Get page dimensions
            rect = page.rect
            print(f"Page size: {rect.width:.1f} x {rect.height:.1f} points")

            # Extract text
            text = page.get_text()

            if text.strip():
                print(f"\n--- TEXT CONTENT ---\n")
                print(text)
            else:
                print("\n[NO TEXT EXTRACTED - Likely scanned image]")

            # Get images on page
            images = page.get_images()
            if images:
                print(f"\n--- IMAGES ON PAGE ---")
                print(f"Number of images: {len(images)}")
                for img_index, img in enumerate(images):
                    print(f"  Image {img_index + 1}: xref={img[0]}, dimensions={img[2]}x{img[3]}")

            # Check for drawings/annotations
            drawings = page.get_drawings()
            if drawings:
                print(f"\n--- DRAWINGS/ANNOTATIONS ---")
                print(f"Number of drawing elements: {len(drawings)}")

            print(f"\n{'-'*80}")


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Inspect user-supplied PDF files locally.")
    parser.add_argument("pdfs", type=Path, nargs="+")
    parser.add_argument("--pages", default="1-15")
    args = parser.parse_args()
    for pdf in args.pdfs:
        if not pdf.is_file():
            parser.error(f"File unavailable: {pdf.name}")
    try:
        _pdf_library()
        for pdf in args.pdfs:
            examine_pdf(str(pdf), args.pages)
    except (OSError, RuntimeError, ValueError) as exc:
        parser.error(str(exc))
