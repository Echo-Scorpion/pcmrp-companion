"""PDF generators for work orders, section dividers, and book labels using reportlab."""

import os
import re
from decimal import Decimal
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.graphics.shapes import Drawing, Rect
from reportlab.lib import colors
from reportlab.lib.pagesizes import landscape, letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.pdfgen import canvas
from reportlab.platypus import (
    BaseDocTemplate,
    Frame,
    PageTemplate,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

from book_builder.path_utils import sanitize_path_component
from book_builder.quantity_text import quantity_text
from pcmrp.models import AerialInfo, BomNode, flatten_bom_nodes
from pcmrp.shipout import is_shipout

# --- Color constants ---
_HEADER_BG = colors.HexColor("#2C3E50")
_ZEBRA_BG = colors.HexColor("#F5F7FA")
_GRID_COLOR = colors.HexColor("#DEE2E6")
_FOOTER_GRAY = colors.HexColor("#999999")

_TICKET_COLORS = {
    "WELD": colors.HexColor("#E65100"),
    "FAB": colors.HexColor("#1565C0"),
    "ASSEMBLY": colors.HexColor("#2E7D32"),
}
_TICKET_DEFAULT_COLOR = colors.HexColor("#616161")


def _draw_checkbox(size=8):
    """Return a small Drawing flowable with an empty checkbox square."""
    d = Drawing(size, size)
    d.add(Rect(0, 0, size, size, fillColor=colors.white, strokeColor=colors.black, strokeWidth=0.5))
    return d


# --- Shared table styling helper ---
def _apply_standard_table_style(table, num_rows):
    """Apply the standard dark-header / zebra-stripe / horizontal-grid style."""
    style_commands = [
        # Header row
        ("BACKGROUND", (0, 0), (-1, 0), _HEADER_BG),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, 0), 10),
        # Body
        ("FONTNAME", (0, 1), (-1, -1), "Helvetica"),
        ("FONTSIZE", (0, 1), (-1, -1), 9),
        ("ALIGN", (0, 0), (-1, -1), "CENTER"),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 3),
        ("RIGHTPADDING", (0, 0), (-1, -1), 3),
        ("TOPPADDING", (0, 0), (-1, -1), 2),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
    ]
    # Zebra striping (data rows only, starting at row index 1)
    for i in range(1, num_rows):
        if i % 2 == 0:
            style_commands.append(("BACKGROUND", (0, i), (-1, i), _ZEBRA_BG))
    # Horizontal grid lines only
    for i in range(num_rows):
        style_commands.append(("LINEBELOW", (0, i), (-1, i), 0.5, _GRID_COLOR))

    table.setStyle(TableStyle(style_commands))


# -------------------------------------------------------------------------
# Work Order
# -------------------------------------------------------------------------


def _work_order_header_footer(canvas_obj, doc, assembly, aerial, quantity, company_name="UTEM"):
    """onPage callback: draws header and footer directly on the canvas."""
    canvas_obj.saveState()
    page_w, page_h = landscape(letter)  # 792 x 612

    margin = 0.4 * inch

    # --- HEADER ---
    # Company name
    canvas_obj.setFont("Helvetica-Bold", 14)
    canvas_obj.drawString(margin, page_h - margin - 14, company_name)

    # Ticket type badge at top-right
    tt = assembly.ticket_type
    ticket_label = (tt.value if hasattr(tt, "value") else str(tt)).replace("_", " ")
    badge_color = _TICKET_COLORS.get(ticket_label, _TICKET_DEFAULT_COLOR)
    badge_w = 100
    badge_h = 20
    badge_x = page_w - margin - badge_w
    badge_y = page_h - margin - badge_h
    canvas_obj.setFillColor(badge_color)
    canvas_obj.roundRect(badge_x, badge_y, badge_w, badge_h, 3, fill=1, stroke=0)
    canvas_obj.setFillColor(colors.white)
    canvas_obj.setFont("Helvetica-Bold", 11)
    text_w = canvas_obj.stringWidth(ticket_label, "Helvetica-Bold", 11)
    canvas_obj.drawString(badge_x + (badge_w - text_w) / 2, badge_y + 5, ticket_label)

    # BOM number and description
    canvas_obj.setFillColor(colors.black)
    canvas_obj.setFont("Helvetica", 11)
    bom_line = f"{assembly.part_number}  Rev {assembly.rev_level}  -  {assembly.description}"
    canvas_obj.drawString(margin, page_h - margin - 34, bom_line)

    # Info row: key/value pairs in a small table
    info_y = page_h - margin - 55
    labels = ["Location", "Qty to Make", "Sales Order", "Aerial"]
    values = [
        assembly.locate or "N/A",
        quantity_text(quantity),
        aerial.sales_order,
        aerial.part_number,
    ]

    # Draw light background for info row
    info_width = page_w - 2 * margin
    canvas_obj.setFillColor(colors.HexColor("#F0F0F0"))
    canvas_obj.rect(margin, info_y - 14, info_width, 30, fill=1, stroke=0)

    col_w = info_width / len(labels)
    # Labels row
    canvas_obj.setFillColor(colors.HexColor("#666666"))
    canvas_obj.setFont("Helvetica", 7)
    for i, lbl in enumerate(labels):
        canvas_obj.drawString(margin + i * col_w + 4, info_y + 10, lbl)
    # Values row
    canvas_obj.setFillColor(colors.black)
    canvas_obj.setFont("Helvetica-Bold", 9)
    for i, val in enumerate(values):
        canvas_obj.drawString(margin + i * col_w + 4, info_y - 4, val)

    # --- FOOTER ---
    canvas_obj.setFont("Helvetica", 7)
    canvas_obj.setFillColor(_FOOTER_GRAY)
    canvas_obj.drawRightString(page_w - margin, margin - 5, f"Page {doc.page}")

    canvas_obj.restoreState()


def _work_order_elements(assembly: BomNode, quantity: float, *, include_override_notes: bool = False) -> list:
    """Render component multiplication and document rows through one shared path."""
    styles = getSampleStyleSheet()
    elements = []

    # --- Paragraph style for wrapping description ---
    desc_style = ParagraphStyle(
        "desc_cell",
        fontName="Helvetica",
        fontSize=9,
        leading=11,
    )

    # --- BOM table ---
    # Removed: MODEL NO, UOM.  Added: PULLED checkbox at end.
    col_widths = [36, 24, 100, 295, 50, 55, 60, 50, 45]
    headers = ["ITEM", "P/A", "PART NUMBER", "DESCRIPTION", "LOC", "QTY/EA", "TOTAL", "OH", "PULLED"]
    bom_rows = [headers]

    for child in assembly.children:
        total_qty = child.work_order_total
        if total_qty is None:
            total_qty = Decimal(str(child.qty_per)) * Decimal(str(quantity))
        clean_desc = re.sub(r"^[*\u2022.\u00b7\s]+", "", child.description)
        # Create a style with paddingLeft for visual indentation instead of character dots
        indent_px = child.level * 12 if child.level > 0 else 0
        if indent_px > 0:
            indented_style = ParagraphStyle(
                f"desc_indent_{child.level}",
                parent=desc_style,
                leftIndent=indent_px,
            )
            desc_para = Paragraph(escape(clean_desc), indented_style)
        else:
            desc_para = Paragraph(escape(clean_desc), desc_style)

        bom_rows.append(
            [
                child.item_number.zfill(4),
                child.part_assy,
                child.part_number,
                desc_para,
                child.locate,
                quantity_text(child.qty_per, 2),
                quantity_text(total_qty, 2),
                quantity_text(child.on_hand),
                _draw_checkbox(),
            ]
        )

    bom_table = Table(bom_rows, colWidths=col_widths, repeatRows=1)

    # Build style commands
    num_rows = len(bom_rows)
    style_cmds = [
        ("BACKGROUND", (0, 0), (-1, 0), _HEADER_BG),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, 0), 10),
        ("FONTNAME", (0, 1), (-1, -1), "Helvetica"),
        ("FONTSIZE", (0, 1), (-1, -1), 9),
        ("ALIGN", (0, 0), (-1, -1), "CENTER"),
        ("ALIGN", (3, 0), (3, -1), "LEFT"),  # Description left-aligned
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 3),
        ("RIGHTPADDING", (0, 0), (-1, -1), 3),
        ("TOPPADDING", (0, 0), (-1, -1), 2),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
    ]
    for i in range(1, num_rows):
        if i % 2 == 0:
            style_cmds.append(("BACKGROUND", (0, i), (-1, i), _ZEBRA_BG))
    for i in range(num_rows):
        style_cmds.append(("LINEBELOW", (0, i), (-1, i), 0.5, _GRID_COLOR))

    bom_table.setStyle(TableStyle(style_cmds))
    elements.append(bom_table)

    # --- BOM Comments section ---
    if assembly.refdesmemo and assembly.refdesmemo.strip():
        elements.append(Spacer(1, 0.2 * inch))
        comment_title = ParagraphStyle("comment_title", fontName="Helvetica-Bold", fontSize=10)
        elements.append(Paragraph("BOM Comments:", comment_title))
        elements.append(Spacer(1, 0.05 * inch))
        elements.append(Paragraph(escape(assembly.refdesmemo), styles["Normal"]))

    # --- Override notes section ---
    override_notes = getattr(assembly, "override_notes", "") if include_override_notes else ""
    if override_notes and override_notes.strip():
        elements.append(Spacer(1, 0.2 * inch))
        notes_title = ParagraphStyle("notes_title", fontName="Helvetica-Bold", fontSize=10)
        elements.append(Paragraph("Notes:", notes_title))
        elements.append(Spacer(1, 0.05 * inch))
        elements.append(Paragraph(escape(override_notes), styles["Normal"]))

    return elements


def generate_work_order(assembly: BomNode, aerial: AerialInfo, output_dir: str, company_name: str = "UTEM") -> str:
    """
    Generate a single work order PDF for one assembly.

    Args:
        assembly: The root BomNode for the assembly.
        aerial: AerialInfo containing sales order, account, customer PO, etc.
        output_dir: Directory to save the PDF.
        company_name: Company name for header. Defaults to "UTEM".

    Returns:
        The filepath to the generated PDF.
    """
    output_path = Path(output_dir)
    output_path.mkdir(parents=True, exist_ok=True)

    safe_part = sanitize_path_component(assembly.part_number, fallback="part")
    safe_rev = sanitize_path_component(assembly.rev_level or "NA", fallback="NA")
    filename = f"WO_{safe_part}_Rev{safe_rev}.pdf"
    filepath = str(output_path / filename)

    page_w, page_h = landscape(letter)
    margin = 0.4 * inch

    # Frame leaves room for the header drawn by onPage
    frame = Frame(
        margin,
        margin + 10,  # slightly above bottom for footer
        page_w - 2 * margin,
        page_h - 2 * margin - 70,  # leave top space for header
        id="main",
    )

    work_order_quantity = assembly.net_needed if assembly.net_needed > 0 else assembly.qty_required

    def _on_page(c, doc):
        _work_order_header_footer(c, doc, assembly, aerial, work_order_quantity, company_name)

    template = PageTemplate(id="work_order", frames=[frame], onPage=_on_page)
    doc = BaseDocTemplate(filepath, pagesize=landscape(letter))
    doc.addPageTemplates([template])

    elements = _work_order_elements(assembly, work_order_quantity, include_override_notes=True)
    doc.build(elements)
    return filepath


# -------------------------------------------------------------------------
# Standalone Work Order (no aerial context)
# -------------------------------------------------------------------------


def _standalone_wo_header_footer(canvas_obj, doc, assembly, qty, company_name="UTEM", as_of_date=None, reference=None):
    """onPage callback for standalone work orders (no aerial context)."""
    canvas_obj.saveState()
    page_w, page_h = landscape(letter)
    margin = 0.4 * inch

    # Company name
    canvas_obj.setFont("Helvetica-Bold", 14)
    canvas_obj.drawString(margin, page_h - margin - 14, company_name)

    # Ticket type badge at top-right
    tt = assembly.ticket_type
    ticket_label = (tt.value if hasattr(tt, "value") else str(tt)).replace("_", " ")
    badge_color = _TICKET_COLORS.get(ticket_label, _TICKET_DEFAULT_COLOR)
    badge_w = 100
    badge_h = 20
    badge_x = page_w - margin - badge_w
    badge_y = page_h - margin - badge_h
    canvas_obj.setFillColor(badge_color)
    canvas_obj.roundRect(badge_x, badge_y, badge_w, badge_h, 3, fill=1, stroke=0)
    canvas_obj.setFillColor(colors.white)
    canvas_obj.setFont("Helvetica-Bold", 11)
    text_w = canvas_obj.stringWidth(ticket_label, "Helvetica-Bold", 11)
    canvas_obj.drawString(badge_x + (badge_w - text_w) / 2, badge_y + 5, ticket_label)

    # BOM number and description
    canvas_obj.setFillColor(colors.black)
    if reference:
        canvas_obj.setFont("Courier-Bold", 11)
        canvas_obj.drawCentredString(page_w / 2, page_h - margin - 10, reference)
        canvas_obj.setFont("Helvetica", 8)
        canvas_obj.drawCentredString(
            page_w / 2, page_h - margin - 20, "Check this ID in Work Orders. Paper alone does not authorize production."
        )
    canvas_obj.setFont("Helvetica", 11)
    bom_line = f"{assembly.part_number}  Rev {assembly.rev_level}  -  {assembly.description}"
    canvas_obj.drawString(margin, page_h - margin - 34, bom_line)

    # Info row: Location, Qty to Make, Date (no Sales Order / Aerial)
    from datetime import date

    info_y = page_h - margin - 55
    labels = ["Location", "Qty to Make", "Date"]
    printed_date = date.fromisoformat(as_of_date) if as_of_date else date.today()
    values = [assembly.locate or "N/A", str(int(qty)), printed_date.strftime("%m/%d/%Y")]

    info_width = page_w - 2 * margin
    canvas_obj.setFillColor(colors.HexColor("#F0F0F0"))
    canvas_obj.rect(margin, info_y - 14, info_width, 30, fill=1, stroke=0)

    col_w = info_width / len(labels)
    canvas_obj.setFillColor(colors.HexColor("#666666"))
    canvas_obj.setFont("Helvetica", 8)
    for i, lbl in enumerate(labels):
        canvas_obj.drawString(margin + i * col_w + 4, info_y + 10, lbl)
    canvas_obj.setFillColor(colors.black)
    canvas_obj.setFont("Helvetica-Bold", 11)
    for i, val in enumerate(values):
        canvas_obj.drawString(margin + i * col_w + 4, info_y - 8, val)

    # Footer
    canvas_obj.setFillColor(colors.HexColor("#999999"))
    canvas_obj.setFont("Helvetica", 7)
    canvas_obj.drawString(margin, margin - 2, f"WORK ORDER  |  {assembly.part_number}")
    canvas_obj.drawRightString(page_w - margin, margin - 2, f"Page {doc.page}")
    canvas_obj.restoreState()


def generate_standalone_work_order(
    assembly: BomNode,
    qty: int,
    output_dir: str,
    company_name: str = "UTEM",
    as_of_date: str | None = None,
    reference: str | None = None,
) -> str:
    """Generate a standalone work order PDF (no aerial/sales order context).

    Args:
        assembly: The root BomNode for the assembly (with children populated).
        qty: User-specified quantity to make.
        output_dir: Directory to save the PDF.
        company_name: Company name for header.
        as_of_date: Captured business date for a reviewed packet, in ISO format.
        reference: Service document and packet number to verify in Work Orders.

    Returns:
        Path to the generated PDF.
    """
    output_path = Path(output_dir)
    output_path.mkdir(parents=True, exist_ok=True)

    safe_part = sanitize_path_component(assembly.part_number, fallback="part")
    safe_rev = sanitize_path_component(assembly.rev_level or "NA", fallback="NA")
    stem = f"WO_{safe_part}_Rev{safe_rev}_x{qty}"
    # A batch owns its output directory. Windows can map several reviewed parts
    # to the same filename (A/B and A_B), even with distinct part identities.
    if len(stem.encode("utf-16-le")) > 240:
        stem = f"WO_x{qty}"
    destination = output_path / f"{stem}.pdf"
    copy = 1
    while destination.exists():
        copy += 1
        destination = output_path / f"{stem}_{copy}.pdf"
    filepath = str(destination)

    page_w, page_h = landscape(letter)
    margin = 0.4 * inch

    frame = Frame(
        margin,
        margin + 10,
        page_w - 2 * margin,
        page_h - 2 * margin - 70,
        id="main",
    )

    def _on_page(c, doc):
        _standalone_wo_header_footer(c, doc, assembly, qty, company_name, as_of_date, reference)

    template = PageTemplate(id="standalone_wo", frames=[frame], onPage=_on_page)
    doc = BaseDocTemplate(filepath, pagesize=landscape(letter))
    doc.addPageTemplates([template])

    elements = _work_order_elements(assembly, qty)
    doc.build(elements)
    return filepath


# -------------------------------------------------------------------------
# Section Divider
# -------------------------------------------------------------------------


def generate_section_divider(
    section_name: str, output_dir: str, ticket_color: str | None = None, work_orders: list[dict] | None = None
) -> str:
    """Generate a branded section divider page.

    Args:
        section_name: The section name (e.g., "WELD", "FAB", "ASSEMBLY").
        output_dir: Directory to save the PDF.
        ticket_color: Optional hex color for the ticket type band. Defaults to type-specific color.
        work_orders: Optional list of dicts with "part_number" and "description" keys
            to display in a table below the banner.

    Returns:
        The filepath to the generated PDF.
    """
    output_path = Path(output_dir)
    output_path.mkdir(parents=True, exist_ok=True)

    filename = f"DIVIDER_{section_name.upper()}.pdf"
    filepath = str(output_path / filename)

    c = canvas.Canvas(filepath, pagesize=landscape(letter))
    width, height = landscape(letter)

    margin = 0.5 * inch

    # --- UTEM branding at top ---
    c.setFont("Helvetica-Bold", 12)
    c.setFillColor(colors.HexColor("#666666"))
    c.drawString(margin, height - margin, "UTEM")

    # --- Colored band ---
    band_color_hex = ticket_color
    if not band_color_hex:
        color_map = {
            "WELD": "#E65100",
            "FAB": "#1565C0",
            "ASSEMBLY": "#2E7D32",
        }
        band_color_hex = color_map.get(section_name.upper(), "#616161")

    band_h = 60
    band_y = height * 0.75 - band_h / 2
    c.setFillColor(colors.HexColor(band_color_hex))
    c.rect(0, band_y, width, band_h, fill=1, stroke=0)

    # --- Section name in white on the band ---
    c.setFillColor(colors.white)
    font_size = 40
    text = section_name.upper()
    text_w = c.stringWidth(text, "Helvetica-Bold", font_size)
    # Scale down if text is too wide
    while text_w > (width - 2 * margin) and font_size > 24:
        font_size -= 4
        text_w = c.stringWidth(text, "Helvetica-Bold", font_size)
    c.setFont("Helvetica-Bold", font_size)
    c.drawCentredString(width / 2, band_y + (band_h - font_size) / 2, text)

    # --- "Work Orders" subtitle below band ---
    c.setFont("Helvetica", 14)
    c.setFillColor(colors.HexColor("#666666"))
    c.drawCentredString(width / 2, band_y - 25, "Work Orders")

    # --- Work order table below subtitle ---
    if work_orders:
        table_top = band_y - 45
        row_h = 18
        col1_w = 150  # Part Number
        width - 2 * margin - col1_w  # Description

        # Header
        c.setFont("Helvetica-Bold", 9)
        c.setFillColor(colors.HexColor("#333333"))
        c.drawString(margin, table_top, "PART NUMBER")
        c.drawString(margin + col1_w, table_top, "DESCRIPTION")

        # Horizontal line under header
        c.setStrokeColor(colors.HexColor("#999999"))
        c.setLineWidth(0.5)
        c.line(margin, table_top - 4, width - margin, table_top - 4)

        # Rows
        c.setFont("Helvetica", 8)
        c.setFillColor(colors.HexColor("#444444"))
        for i, wo in enumerate(work_orders):
            y = table_top - 18 - i * row_h
            if y < margin + 20:  # Don't overflow into footer
                break
            c.drawString(margin, y, wo.get("part_number", ""))
            # Truncate long descriptions
            desc = wo.get("description", "")
            if len(desc) > 80:
                desc = desc[:77] + "..."
            c.drawString(margin + col1_w, y, desc)

    c.save()
    return filepath


# -------------------------------------------------------------------------
# Book Label  (stays PORTRAIT)
# -------------------------------------------------------------------------


# -------------------------------------------------------------------------
# Cover Page (new, replaces book label in assembled book)
# -------------------------------------------------------------------------


def _clean_customer_name(raw_name: str) -> str:
    """Extract company name from CUSTCORP fixed-width field.

    PCMRP stores the customer record as a fixed-width string:
      Company Name (≈78 chars) | Address | City | State | Zip
    All packed with trailing spaces, no newlines.
    """
    if not raw_name:
        return ""
    # The field is fixed-width padded with spaces.  Look for the first
    # occurrence of 3+ consecutive spaces (the gap between company name
    # and the address block) — the company name is everything before that.
    import re as _re

    m = _re.search(r"\s{3,}", raw_name)
    if m:
        return raw_name[: m.start()].strip()
    # Fallback: if no multi-space gap found, just strip the whole thing
    return raw_name.strip()


def generate_cover_page(
    serial_numbers: list[str],
    customer_name: str,
    output_dir: str,
    model_prefix: str = "",
    sales_order: str = "",
    book_subtitle: str = "PRODUCTION BOOK",
    reference_line: str | None = None,
    as_of_date: str | None = None,
) -> str:
    """Generate a professional portrait cover page for the production book.

    Args:
        serial_numbers: List of serial/part numbers for the book.
        customer_name: Raw customer name (will be cleaned of address).
        output_dir: Directory to save the PDF.
        model_prefix: Model prefix (e.g., "UTLN35A").
        sales_order: Sales order number.

    Returns:
        The filepath to the generated PDF.
    """
    from datetime import date

    output_path = Path(output_dir)
    output_path.mkdir(parents=True, exist_ok=True)

    filename = "COVER.pdf"
    filepath = str(output_path / filename)

    page_w, page_h = letter  # Portrait: 612 x 792
    c = canvas.Canvas(filepath, pagesize=letter)

    margin = 0.75 * inch
    center_x = page_w / 2

    # --- UTEM company name ---
    c.setFont("Helvetica-Bold", 28)
    c.drawCentredString(center_x, page_h - 1.5 * inch, "UTEM")

    # Subtle horizontal rule
    rule_y = page_h - 1.8 * inch
    c.setStrokeColor(colors.HexColor("#DEE2E6"))
    c.setLineWidth(1)
    c.line(margin, rule_y, page_w - margin, rule_y)

    # --- Subtitle ---
    c.setFont("Helvetica", 14)
    c.setFillColor(colors.HexColor("#666666"))
    c.drawCentredString(center_x, rule_y - 30, book_subtitle or "PRODUCTION BOOK")

    # --- Serial number(s) as hero text ---
    serial_text = ", ".join(serial_numbers)
    c.setFont("Helvetica-Bold", 48)
    c.setFillColor(colors.black)
    # If text is too wide, reduce font size
    text_w = c.stringWidth(serial_text, "Helvetica-Bold", 48)
    font_size = 48
    while text_w > (page_w - 2 * margin) and font_size > 24:
        font_size -= 2
        text_w = c.stringWidth(serial_text, "Helvetica-Bold", font_size)
    c.setFont("Helvetica-Bold", font_size)
    c.drawCentredString(center_x, page_h / 2 + 40, serial_text)

    # --- Model prefix ---
    if model_prefix:
        c.setFont("Helvetica", 18)
        c.setFillColor(colors.HexColor("#444444"))
        c.drawCentredString(center_x, page_h / 2, model_prefix)

    # --- Info section below center ---
    info_y = page_h / 2 - 60

    # Customer name (cleaned)
    cleaned_name = _clean_customer_name(customer_name)
    if cleaned_name:
        c.setFont("Helvetica", 14)
        c.setFillColor(colors.HexColor("#333333"))
        c.drawCentredString(center_x, info_y, cleaned_name)
        info_y -= 30

    # Sales order
    if sales_order:
        c.setFont("Helvetica", 12)
        c.setFillColor(colors.HexColor("#666666"))
        c.drawCentredString(center_x, info_y, f"Sales Order: {sales_order}")
        info_y -= 25

    if reference_line:
        c.setFont("Helvetica", 11)
        c.setFillColor(colors.HexColor("#666666"))
        c.drawCentredString(center_x, info_y, reference_line)
        info_y -= 22

    # Date generated
    c.setFont("Helvetica", 11)
    c.setFillColor(colors.HexColor("#999999"))
    printed_date = date.fromisoformat(as_of_date) if as_of_date else date.today()
    c.drawCentredString(center_x, info_y, f"Generated: {printed_date.strftime('%B %d, %Y')}")

    # --- Bottom rule + footer ---
    footer_rule_y = margin + 30
    c.setStrokeColor(colors.HexColor("#DEE2E6"))
    c.setLineWidth(0.5)
    c.line(margin, footer_rule_y, page_w - margin, footer_rule_y)

    c.save()
    return filepath


# -------------------------------------------------------------------------
# Expanded BOM
# -------------------------------------------------------------------------


def generate_expanded_bom(assembly: BomNode, output_dir: str, filename_suffix: str | None = None) -> str:
    """Generate a full recursive BOM table for one level-1 assembly.

    Args:
        assembly: A BomNode representing a level-1 assembly with children.
        output_dir: Directory to save the PDF.

    Returns:
        The filepath to the generated PDF.
    """
    output_path = Path(output_dir)
    output_path.mkdir(parents=True, exist_ok=True)

    safe_part = sanitize_path_component(assembly.part_number, fallback="part")
    safe_suffix = sanitize_path_component(str(filename_suffix), fallback="") if filename_suffix else ""
    suffix = f"_{safe_suffix}" if safe_suffix else ""
    filename = f"EXPANDED_BOM_{safe_part}{suffix}.pdf"
    filepath = str(output_path / filename)

    doc = SimpleDocTemplate(
        filepath,
        pagesize=landscape(letter),
        topMargin=0.5 * inch,
        bottomMargin=0.5 * inch,
        leftMargin=0.4 * inch,
        rightMargin=0.4 * inch,
    )
    styles = getSampleStyleSheet()
    elements = []

    desc_style = ParagraphStyle(
        "expanded_desc",
        fontName="Helvetica",
        fontSize=9,
        leading=11,
    )

    elements.append(Paragraph(f"{assembly.part_number} - {assembly.description}", styles["Title"]))
    top_level_comments = _node_comments_text(assembly)
    elements.append(Spacer(1, 0.2 * inch))

    headers = ["PART #", "DESCRIPTION", "LOC", "TYPE", "QTY/EA", "REQ", "OH", "PULLED"]
    rows = [headers]

    def _walk(node, depth=0):
        clean_desc = re.sub(r"^[*\u2022.\u00b7\s]+", "", node.description)
        tt = node.ticket_type
        type_str = tt.value if hasattr(tt, "value") else str(tt)
        # PCMRP convention: dot-prefix indicates BOM level (.PART, ..PART, ...PART)
        dot_prefix = "." * depth
        rows.append(
            [
                dot_prefix + node.part_number,
                Paragraph(clean_desc, desc_style),
                node.locate,
                type_str,
                quantity_text(node.qty_per, 2),
                quantity_text(node.qty_required, 2),
                quantity_text(node.on_hand),
                _draw_checkbox(),
            ]
        )
        for child in node.children:
            _walk(child, depth + 1)

    for child in assembly.children:
        _walk(child, 0)

    if len(rows) == 1:
        elements.append(Paragraph("No child components.", styles["Normal"]))
    else:
        col_widths = [110, 250, 45, 55, 50, 55, 45, 45]
        t = Table(rows, colWidths=col_widths, repeatRows=1)
        _apply_standard_table_style(t, len(rows))
        # Left-align part number and description columns.
        t.setStyle(
            TableStyle(
                [
                    ("ALIGN", (0, 0), (0, -1), "LEFT"),
                    ("ALIGN", (1, 0), (1, -1), "LEFT"),
                ]
            )
        )
        elements.append(t)

    if top_level_comments:
        comment_title_style = ParagraphStyle(
            "expanded_top_comment_title",
            parent=styles["Heading4"],
            fontName="Helvetica-Bold",
            fontSize=10,
            leading=12,
            spaceAfter=2,
        )
        comment_body_style = ParagraphStyle(
            "expanded_top_comment_body",
            parent=styles["Normal"],
            fontName="Helvetica",
            fontSize=9,
            leading=11,
            spaceAfter=8,
        )
        elements.append(Spacer(1, 0.2 * inch))
        elements.append(Paragraph("BOM Comments:", comment_title_style))
        elements.append(Paragraph(_to_paragraph_text(top_level_comments), comment_body_style))

    doc.build(elements)
    return filepath


# -------------------------------------------------------------------------
# Blank Shortage Template
# -------------------------------------------------------------------------


def generate_blank_shortage_template(output_dir: str, serial_numbers: list[str] | None = None) -> str:
    """Generate a blank shortage template with empty rows for handwriting.

    Portrait orientation with 5 columns and ~30 empty ruled rows.

    Args:
        output_dir: Directory to save the PDF.
        serial_numbers: Optional list of serial numbers to include in title.

    Returns:
        The filepath to the generated PDF.
    """
    filepath = os.path.join(output_dir, "SHORTAGE_TEMPLATE.pdf")

    page_w, page_h = letter  # Portrait: 612 x 792
    c = canvas.Canvas(filepath, pagesize=letter)

    margin = 0.5 * inch
    usable_w = page_w - 2 * margin

    # --- Header ---
    c.setFont("Helvetica-Bold", 8)
    c.setFillColor(colors.HexColor("#666666"))
    c.drawString(margin, page_h - margin + 5, "UTEM")

    serial_text = ", ".join(serial_numbers) if serial_numbers else ""
    title = f"SHORTAGE LIST - {serial_text}" if serial_text else "SHORTAGE LIST"
    c.setFont("Helvetica-Bold", 16)
    c.setFillColor(colors.black)
    c.drawString(margin, page_h - margin - 20, title)

    # --- Table setup ---
    headers = ["Part #", "Description", "LOC", "QTY", "Comments"]
    col_widths = [usable_w * 0.18, usable_w * 0.32, usable_w * 0.10, usable_w * 0.10, usable_w * 0.30]
    row_height = 20  # Generous for handwriting
    header_height = 22

    table_top = page_h - margin - 50
    x = margin

    # --- Header row with dark background ---
    c.setFillColor(_HEADER_BG)
    c.rect(x, table_top - header_height, usable_w, header_height, fill=1, stroke=0)
    c.setFillColor(colors.white)
    c.setFont("Helvetica-Bold", 9)

    col_x = x
    for i, header in enumerate(headers):
        c.drawString(col_x + 4, table_top - header_height + 7, header)
        col_x += col_widths[i]

    # --- Empty rows ---
    num_rows = int((table_top - header_height - margin - 30) / row_height)
    num_rows = min(num_rows, 35)  # Cap at 35

    for row_idx in range(num_rows):
        row_y = table_top - header_height - (row_idx + 1) * row_height

        # Zebra stripe every other row
        if row_idx % 2 == 0:
            c.setFillColor(colors.HexColor("#F8F9FA"))
            c.rect(x, row_y, usable_w, row_height, fill=1, stroke=0)

        # Horizontal line at bottom of row
        c.setStrokeColor(_GRID_COLOR)
        c.setLineWidth(0.5)
        c.line(x, row_y, x + usable_w, row_y)

    # Vertical column dividers
    col_x = x
    table_bottom = table_top - header_height - num_rows * row_height
    for w in col_widths[:-1]:
        col_x += w
        c.setStrokeColor(_GRID_COLOR)
        c.setLineWidth(0.3)
        c.line(col_x, table_top, col_x, table_bottom)

    # Outer border
    c.setStrokeColor(colors.HexColor("#999999"))
    c.setLineWidth(0.5)
    c.rect(x, table_bottom, usable_w, table_top - table_bottom, fill=0, stroke=1)

    c.save()
    return filepath


# -------------------------------------------------------------------------
# Helper
# -------------------------------------------------------------------------


def _node_comments_text(node: BomNode) -> str:
    """Return combined BOM and part comments for display in BOM tables."""
    notes = []
    bom_note = str(getattr(node, "refdesmemo", "") or "").strip()
    part_note = str(getattr(node, "comment", "") or "").strip()
    if bom_note:
        notes.append(f"BOM: {bom_note}")
    if part_note and part_note != bom_note:
        notes.append(f"Part: {part_note}")
    return "\n".join(notes)


def _to_paragraph_text(text: str) -> str:
    """Escape plain text for reportlab Paragraph and preserve newlines."""
    return escape(text).replace("\n", "<br/>")


# -------------------------------------------------------------------------
# Master BOM (Top Level BOM)
# -------------------------------------------------------------------------


def generate_master_bom(
    tree: list[BomNode],
    aerial: AerialInfo,
    output_dir: str,
    filename_suffix: str | None = None,
) -> str:
    """Master BOM overview -- level-1 assemblies with ticket types (table of contents)."""
    if filename_suffix:
        safe_suffix = sanitize_path_component(filename_suffix, fallback="unit")
        filename = f"MASTER_BOM_{safe_suffix}.pdf"
    else:
        filename = "MASTER_BOM.pdf"
    filepath = os.path.join(output_dir, filename)
    doc = SimpleDocTemplate(
        filepath,
        pagesize=landscape(letter),
        topMargin=0.5 * inch,
        bottomMargin=0.5 * inch,
        leftMargin=0.4 * inch,
        rightMargin=0.4 * inch,
    )
    styles = getSampleStyleSheet()
    elements = []

    desc_style = ParagraphStyle(
        "master_desc",
        fontName="Helvetica",
        fontSize=9,
        leading=11,
    )

    elements.append(Paragraph(f"Top Level BOM - {aerial.part_number}", styles["Title"]))
    elements.append(
        Paragraph(
            f"Sales Order: {aerial.sales_order} | Customer: {_clean_customer_name(aerial.customer_name)}",
            styles["Normal"],
        )
    )
    elements.append(Spacer(1, 0.3 * inch))

    rows = [["ITEM", "PART NUMBER", "DESCRIPTION", "COMMENTS", "TYPE", "QTY", "NET NEEDED", "STATUS", "PULLED"]]
    comment_style = ParagraphStyle(
        "master_comment",
        fontName="Helvetica",
        fontSize=8,
        leading=10,
    )
    for node in tree:
        if node.net_needed > 0 and node.is_made:
            status = "MAKE"
        elif node.net_needed > 0:
            status = "SHORT"
        else:
            status = "OK"
        tt = node.ticket_type
        type_str = tt.value if hasattr(tt, "value") else str(tt)
        rows.append(
            [
                node.item_number.zfill(4),
                node.part_number,
                Paragraph(node.description, desc_style),
                Paragraph(_to_paragraph_text(_node_comments_text(node)), comment_style),
                type_str,
                quantity_text(node.qty_required),
                quantity_text(node.net_needed),
                status,
                _draw_checkbox(),
            ]
        )

    # Landscape usable width ~ 720 pts
    col_widths = [35, 90, 180, 155, 60, 45, 60, 55, 50]
    t = Table(rows, colWidths=col_widths, repeatRows=1)
    num_rows = len(rows)
    _apply_standard_table_style(t, num_rows)
    # Left-align description and comments columns
    t.setStyle(TableStyle([("ALIGN", (2, 0), (3, -1), "LEFT")]))
    elements.append(t)
    doc.build(elements)
    return filepath


# -------------------------------------------------------------------------
# Shortage List
# -------------------------------------------------------------------------


# -------------------------------------------------------------------------
# Shipout List
# -------------------------------------------------------------------------


def generate_shipout_list(
    tree: list[BomNode],
    aerial: AerialInfo,
    output_dir: str,
    shipout_nodes: list[BomNode] | None = None,
    title_override: str | None = None,
    subtitle_override: str | None = None,
) -> str:
    """Shipout list -- items matching shipout identification rules.

    Args:
        tree: Full BOM tree (used as fallback if shipout_nodes not provided).
        aerial: AerialInfo for header.
        output_dir: Directory to save the PDF.
        shipout_nodes: Pre-filtered list of shipout BomNodes. If None, filters
            internally using description heuristic (backward compat).
    """
    filename = "SHIPOUT_LIST.pdf"
    filepath = os.path.join(output_dir, filename)
    doc = SimpleDocTemplate(
        filepath,
        pagesize=letter,  # Portrait
        topMargin=0.5 * inch,
        bottomMargin=0.5 * inch,
        leftMargin=0.5 * inch,
        rightMargin=0.5 * inch,
    )
    styles = getSampleStyleSheet()
    elements = []

    desc_style = ParagraphStyle(
        "shipout_desc",
        fontName="Helvetica",
        fontSize=9,
        leading=11,
    )

    title = title_override or f"SHIPOUT LIST - {aerial.part_number}"
    elements.append(Paragraph(title, styles["Title"]))
    if subtitle_override is not None:
        if subtitle_override.strip():
            elements.append(Paragraph(subtitle_override, styles["Normal"]))
    else:
        info_parts = []
        if aerial.model_prefix:
            info_parts.append(f"Model: {aerial.model_prefix}")
        cleaned_customer = _clean_customer_name(aerial.customer_name)
        if cleaned_customer:
            info_parts.append(f"Customer: {cleaned_customer}")
        if info_parts:
            elements.append(Paragraph(" | ".join(info_parts), styles["Normal"]))
    elements.append(Spacer(1, 0.2 * inch))

    if shipout_nodes is not None:
        shipouts = shipout_nodes
    else:
        all_nodes = flatten_bom_nodes(tree)
        shipouts = [n for n in all_nodes if is_shipout(n.description)]

    rows = [["PART NUMBER", "DESCRIPTION", "QTY", _draw_checkbox()]]
    for n in shipouts:
        rows.append(
            [
                n.part_number,
                Paragraph(n.description, desc_style),
                quantity_text(n.qty_required),
                _draw_checkbox(),
            ]
        )

    if len(rows) == 1:
        elements.append(Paragraph("No shipout items found.", styles["Normal"]))
    else:
        col_widths = [120, 320, 60, 40]
        t = Table(rows, colWidths=col_widths, repeatRows=1)
        num_rows = len(rows)
        _apply_standard_table_style(t, num_rows)
        t.setStyle(TableStyle([("ALIGN", (1, 0), (1, -1), "LEFT")]))
        elements.append(t)

    doc.build(elements)
    return filepath


def generate_shipout_bom(assembly: BomNode, output_dir: str, filename_suffix: str | None = None) -> str:
    """Generate a single-level BOM for a shipout assembly kit (landscape).

    Shows only the direct children of the assembly — not recursively expanded.

    Args:
        assembly: A BomNode representing a shipout assembly.
        output_dir: Directory to save the PDF.

    Returns:
        The filepath to the generated PDF.
    """
    output_path = Path(output_dir)
    output_path.mkdir(parents=True, exist_ok=True)

    safe_part = sanitize_path_component(assembly.part_number, fallback="part")
    safe_suffix = sanitize_path_component(str(filename_suffix), fallback="") if filename_suffix else ""
    suffix = f"_{safe_suffix}" if safe_suffix else ""
    filename = f"SHIPOUT_BOM_{safe_part}{suffix}.pdf"
    filepath = str(output_path / filename)

    doc = SimpleDocTemplate(
        filepath,
        pagesize=landscape(letter),
        topMargin=0.5 * inch,
        bottomMargin=0.5 * inch,
        leftMargin=0.4 * inch,
        rightMargin=0.4 * inch,
    )
    styles = getSampleStyleSheet()
    elements = []

    desc_style = ParagraphStyle(
        "shipout_bom_desc",
        fontName="Helvetica",
        fontSize=9,
        leading=11,
    )

    elements.append(Paragraph(f"Shipout Kit BOM - {assembly.part_number}", styles["Title"]))
    elements.append(Paragraph(assembly.description, styles["Normal"]))
    elements.append(Spacer(1, 0.2 * inch))

    headers = ["PART #", "DESCRIPTION", "P/A", "QTY/EA", "ON HAND", "PULLED", "COMMENTS"]
    rows = [headers]
    comment_style = ParagraphStyle(
        "shipout_bom_comment",
        fontName="Helvetica",
        fontSize=8,
        leading=10,
    )

    for child in assembly.children:
        clean_desc = re.sub(r"^[*\u2022.\u00b7\s]+", "", child.description)
        rows.append(
            [
                child.part_number,
                Paragraph(clean_desc, desc_style),
                child.part_assy,
                quantity_text(child.qty_per, 2),
                quantity_text(child.on_hand),
                _draw_checkbox(),
                Paragraph(_to_paragraph_text(_node_comments_text(child)), comment_style),
            ]
        )

    if len(rows) == 1:
        elements.append(Paragraph("No components in this shipout kit.", styles["Normal"]))
    else:
        col_widths = [90, 225, 40, 55, 55, 45, 165]
        t = Table(rows, colWidths=col_widths, repeatRows=1)
        _apply_standard_table_style(t, len(rows))
        t.setStyle(TableStyle([("ALIGN", (1, 0), (1, -1), "LEFT"), ("ALIGN", (6, 0), (6, -1), "LEFT")]))
        elements.append(t)

    doc.build(elements)
    return filepath


# -------------------------------------------------------------------------
# BOM Comments
# -------------------------------------------------------------------------


def generate_bom_comments(tree: list[BomNode], aerial: AerialInfo, output_dir: str) -> str:
    """BOM comments -- collected REFDESMEMO fields from all nodes."""
    filename = "BOM_COMMENTS.pdf"
    filepath = os.path.join(output_dir, filename)
    doc = SimpleDocTemplate(
        filepath,
        pagesize=landscape(letter),
        topMargin=0.5 * inch,
        bottomMargin=0.5 * inch,
        leftMargin=0.4 * inch,
        rightMargin=0.4 * inch,
    )
    styles = getSampleStyleSheet()
    elements = []

    elements.append(Paragraph(f"BOM COMMENTS - {aerial.part_number}", styles["Title"]))
    elements.append(Spacer(1, 0.2 * inch))

    all_nodes = flatten_bom_nodes(tree)
    comments = [(n.part_number, n.description, n.refdesmemo) for n in all_nodes if n.refdesmemo.strip()]

    if not comments:
        elements.append(Paragraph("No BOM comments found.", styles["Normal"]))
    else:
        for pn, desc, memo in comments:
            elements.append(Paragraph(f"<b>{pn}</b> - {desc}", styles["Heading4"]))
            elements.append(Paragraph(memo, styles["Normal"]))
            elements.append(Spacer(1, 0.15 * inch))

    doc.build(elements)
    return filepath
