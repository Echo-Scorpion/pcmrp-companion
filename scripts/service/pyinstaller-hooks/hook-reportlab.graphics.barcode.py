"""ReportLab registers these barcode widgets dynamically before the QR encoder can load."""

# The locked graphics.barcode.widgets._BCW builds imports from strings. Attach
# this list to the barcode package so unrelated worker graphs stay unchanged.
hiddenimports = [
    "reportlab.graphics.barcode.code128",
    "reportlab.graphics.barcode.code39",
    "reportlab.graphics.barcode.code93",
    "reportlab.graphics.barcode.common",
    "reportlab.graphics.barcode.ecc200datamatrix",
    "reportlab.graphics.barcode.usps",
    "reportlab.graphics.barcode.usps4s",
]
