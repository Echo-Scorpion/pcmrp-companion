"""Independent read-back of the four synthetic Playwright print samples.

No application code or barcode encoder is used to find or validate the values.
Run only on the temporary PDF fixtures produced by the Kanban floor spec.
"""

from __future__ import annotations

from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SHEETS = {
    "scan-bin-credit.pdf": 2,
    "scan-bin-a6.pdf": 2,
    "scan-bin-standard.pdf": 2,
    "scan-pull-a6.pdf": 1,
}


def require_counts(values, count):
    if Counter(values) != Counter([b"BRKT/a-5.01"] * count):
        raise ValueError(
            f"Expected {count} exact Code 128 values. Read {len(values)} symbols."
        )


def main():
    import pypdfium2 as pdfium
    import zxingcpp

    source = ROOT / "tmp/detached-checks"
    for name, count in SHEETS.items():
        (match,) = source.glob("*/" + name)
        if match.is_symlink() or not match.resolve().is_relative_to(source.resolve()):
            raise ValueError("Expected a detached print sample")
        with pdfium.PdfDocument(match) as pdf:
            if len(pdf) != 1:
                raise ValueError(f"Expected one page for {name}")
            page = pdf[0]
            width, height = page.get_size()
            if abs(width - 595) > 3 or abs(height - 842) > 3:
                raise ValueError(
                    f"Expected portrait A4 for {name}, got {width} x {height} points"
                )
            for dpi in (203, 300):
                bitmap = page.render(scale=dpi / 72, grayscale=True)
                try:
                    with bitmap.to_pil() as image:
                        values = [
                            bytes(symbol.bytes)
                            for symbol in zxingcpp.read_barcodes(
                                image, formats=zxingcpp.BarcodeFormat.Code128
                            )
                        ]
                        require_counts(values, count)
                        print(f"{name} {dpi} dpi · {len(values)} exact Code 128 scans")
                finally:
                    bitmap.close()


if __name__ == "__main__":
    main()
