from pathlib import Path


def _pdf_library():
    try:
        import pymupdf
    except ImportError as exc:
        raise RuntimeError("This optional PDF tool requires PyMuPDF in the current environment.") from exc
    return pymupdf


def extract_page_images(pdf_path, output_dir, pages_range="1-15"):
    """Extract each PDF page as an image for visual inspection"""

    pdf_name = Path(pdf_path).stem
    output_path = Path(output_dir) / pdf_name
    output_path.mkdir(parents=True, exist_ok=True)

    print(f"\nProcessing: {pdf_name}")
    print(f"Output directory: {output_path}")

    fitz = _pdf_library()
    with fitz.open(pdf_path) as doc:
        # Parse page range
        start, end = pages_range.split('-')
        start = int(start) - 1  # Convert to 0-indexed
        if start < 0 or start >= len(doc) or int(end) <= start:
            raise ValueError("Choose an ascending page range that begins in the document.")
        end = min(int(end), len(doc))

        print(f"Extracting pages {start+1} to {end} (total in doc: {len(doc)})")

        for page_num in range(start, end):
            page = doc[page_num]

            # Render page to image at high resolution
            mat = fitz.Matrix(2.0, 2.0)  # 2x zoom for better quality
            pix = page.get_pixmap(matrix=mat)

            # Save as PNG
            img_filename = output_path / f"page_{page_num + 1:02d}.png"
            with img_filename.open("xb") as image:
                image.write(pix.tobytes("png"))

            print(f"  Saved: page_{page_num + 1:02d}.png ({pix.width}x{pix.height})")

    print(f"Completed: {pdf_name}\n")


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Inspect user-supplied PDF files locally.")
    parser.add_argument("pdfs", type=Path, nargs="+")
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--pages", default="1-15")
    args = parser.parse_args()
    for pdf in args.pdfs:
        if not pdf.is_file():
            parser.error(f"File unavailable: {pdf.name}")
    try:
        _pdf_library()
        for pdf in args.pdfs:
            extract_page_images(str(pdf), args.output, args.pages)
    except (OSError, RuntimeError, ValueError) as exc:
        parser.error(str(exc))
