"""Synthetic manual shared by desktop revision and signed publication tests."""

from io import BytesIO

from docx import Document
from docx.shared import Inches
from PIL import Image, ImageDraw


def example(qty="12", suffix=" the plate."):
    doc = Document()
    doc.add_heading("Check the first piece", level=1)
    p = doc.add_paragraph()
    p.add_run("Check").bold = True
    p.add_run(suffix)
    photo = Image.new("RGB", (600, 185), "#e9f1f7")
    drawing = ImageDraw.Draw(photo)
    drawing.rounded_rectangle([80, 28, 520, 158], 15, fill="#aac6db", outline="#214460", width=6)
    for x in [120, 480]:
        for y in [62, 124]:
            drawing.ellipse([x-17, y-17, x+17, y+17], fill="#fff", outline="#214460", width=4)
    drawing.line([235, 28, 235, 96, 364, 96, 364, 28], fill="#214460", width=6)
    image = BytesIO()
    photo.save(image, format="PNG")
    doc.add_picture(image, width=Inches(4.25))
    table = doc.add_table(rows=1, cols=2)
    table.style = "Table Grid"
    table.cell(0, 0).text = "Qty"
    table.cell(0, 1).text = qty
    data = BytesIO()
    doc.save(data)
    return data.getvalue()
