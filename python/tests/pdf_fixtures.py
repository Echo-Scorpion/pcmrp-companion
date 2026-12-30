"""Small genuine PDF fixtures for packet and spool tests."""

from pypdf import PdfWriter


def write_pdf(path, title="Test packet", page_sizes=((612, 792),)):
    writer = PdfWriter()
    for width, height in page_sizes:
        writer.add_blank_page(width=width, height=height)
    writer.add_metadata({"/Title": title})
    writer.write(path)
