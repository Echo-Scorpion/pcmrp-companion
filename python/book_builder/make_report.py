"""Production Orders Report generator — assemblies that need manufacturing.

Lists all assemblies (PART_ASSY=A) that need to be manufactured,
grouped by work order type. Trimmed to 6 columns:
Part #, Description, Type, Need, On Hand, To Make.
Hero column: To Make (bold, light blue background).
"""

import os
from decimal import Decimal
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import landscape, letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import (
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

from book_builder.path_utils import compress_serials, sanitize_path_component
from book_builder.quantity_text import quantity_text
from pcmrp.models import BomNode, TicketType, flatten_bom_nodes


def _build_filename(serial_numbers: list[str] | None) -> str:
    """Build a smart filename from serial numbers."""
    if serial_numbers:
        compressed = sanitize_path_component(compress_serials(serial_numbers), fallback="")
        if compressed and len(compressed.encode("utf-16-le")) <= 200:
            return f"Production Orders - {compressed}.pdf"
    return "PRODUCTION_ORDERS.pdf"


def generate_make_report(
    bom_trees: list[list[BomNode]],
    aerial_labels: list[str],
    output_dir: str,
    output_filename: str | None = None,
    filter_needs_only: bool = False,
    work_order_types: list[str] | None = None,
    serial_numbers: list[str] | None = None,
    part_types: list[str] | None = None,
    production_order_items: list[dict] | None = None,
    planning_metadata: dict[str, str] | None = None,
) -> str:
    """Generate a Production Orders report PDF for assemblies that need manufacturing.

    Args:
        bom_trees: List of BOM trees (one per aerial).
        aerial_labels: List of aerial part numbers (for the title).
        output_dir: Directory to save the PDF.
        output_filename: Filename for the report. If None, uses smart filename.
        filter_needs_only: If True, exclude items with net_needed <= 0.
        work_order_types: List of type names to group by. If None, uses all
            types found in the data.
        serial_numbers: Optional list of serial numbers for smart filename.
        part_types: Optional list of part type names to filter by.
        production_order_items: Canonical Production Planning rows. When set,
            these replace BOM-tree collection while preserving the PDF layout.
        planning_metadata: Canonical snapshot, date, and policy provenance.

    Returns:
        Path to the generated PDF.
    """
    os.makedirs(output_dir, exist_ok=True)

    if output_filename is None:
        output_filename = _build_filename(serial_numbers or aerial_labels)
    filepath = os.path.join(output_dir, output_filename)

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
        "make_desc",
        fontName="Helvetica",
        fontSize=8,
        leading=10,
    )

    title = f"PRODUCTION ORDER REPORT - {', '.join(aerial_labels[:3])}"
    if len(aerial_labels) > 3:
        title += f" +{len(aerial_labels) - 3} more"
    elements.append(Paragraph(escape(title), styles["Title"]))
    elements.append(Spacer(1, 0.2 * inch))

    part_map: dict[str, dict] = {}
    if production_order_items is not None:
        part_map = {str(item["part_number"]).upper(): dict(item) for item in production_order_items}
    else:
        # Legacy tree callers can supply their selected part types below.
        for tree in bom_trees:
            all_nodes = flatten_bom_nodes(tree)
            for n in all_nodes:
                if not n.is_made:
                    continue
                tt_str = n.ticket_type.value if isinstance(n.ticket_type, TicketType) else str(n.ticket_type)
                key = n.part_number.upper()
                if key in part_map:
                    part_map[key]["qty_required"] += Decimal(str(n.qty_required))
                    part_map[key]["net_needed"] += Decimal(str(n.net_needed))
                else:
                    part_map[key] = {
                        "part_number": n.part_number,
                        "description": n.description,
                        "ticket_type": tt_str,
                        "qty_required": Decimal(str(n.qty_required)),
                        "on_hand": n.on_hand,
                        "on_order": n.on_order,
                        "net_needed": Decimal(str(n.net_needed)),
                    }

    # Filter out items that don't need making (if requested)
    if filter_needs_only:
        part_map = {k: v for k, v in part_map.items() if v["net_needed"] > 0}

    # Apply part type filter
    if part_types is not None:
        upper_types = [t.upper() for t in part_types]
        part_map = {k: v for k, v in part_map.items() if v["ticket_type"].upper() in upper_types}

    # Determine grouping order
    if work_order_types is not None:
        section_order = work_order_types
    else:
        # Discover all unique types from the data
        found_types = sorted(set(v["ticket_type"] for v in part_map.values()))
        section_order = found_types

    header_bg = colors.HexColor("#2C3E50")
    zebra_bg = colors.HexColor("#F5F7FA")
    grid_color = colors.HexColor("#DEE2E6")
    hero_bg = colors.HexColor("#E3F2FD")

    total_make = 0
    printed_types = set()
    for type_name in section_order:
        type_upper = type_name.upper() if isinstance(type_name, str) else type_name.value.upper()
        # Use the same case-insensitive identity for sections as for their members.
        if type_upper in printed_types:
            continue
        printed_types.add(type_upper)
        items = [
            p
            for p in part_map.values()
            if (p["ticket_type"].upper() if isinstance(p["ticket_type"], str) else p["ticket_type"].value.upper())
            == type_upper
        ]
        items.sort(key=lambda p: (-p["net_needed"], p["part_number"]))

        section_label = type_name.replace("_", " ") if isinstance(type_name, str) else type_name.value.replace("_", " ")

        # Section header
        elements.append(Spacer(1, 0.15 * inch))
        elements.append(
            Paragraph(
                f"{escape(section_label)} ({len(items)} items, {sum(1 for i in items if i['net_needed'] > 0)} to make)",
                styles["Heading3"],
            )
        )

        if not items:
            elements.append(Paragraph("No items in this section.", styles["Normal"]))
            continue

        # 6 columns: Part #, Description, Type, Need, On Hand, To Make
        headers = ["Part #", "Description", "Type", "Need", "On Hand", "To Make"]
        rows = [headers]

        for p in items:
            to_make = quantity_text(p["net_needed"]) if p["net_needed"] > 0 else "-"
            rows.append(
                [
                    p["part_number"],
                    Paragraph(escape(p["description"]), desc_style),
                    p["ticket_type"],
                    quantity_text(p["qty_required"]),
                    quantity_text(p["on_hand"]),
                    to_make,
                ]
            )
            if p["net_needed"] > 0:
                total_make += 1

        col_widths = [100, 280, 80, 65, 65, 75]
        t = Table(rows, colWidths=col_widths, repeatRows=1)

        style_cmds = [
            ("BACKGROUND", (0, 0), (-1, 0), header_bg),
            ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
            ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE", (0, 0), (-1, 0), 8),
            ("FONTNAME", (0, 1), (-1, -1), "Helvetica"),
            ("FONTSIZE", (0, 1), (-1, -1), 8),
            ("ALIGN", (0, 0), (-1, -1), "CENTER"),
            ("ALIGN", (1, 0), (1, -1), "LEFT"),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LEFTPADDING", (0, 0), (-1, -1), 3),
            ("RIGHTPADDING", (0, 0), (-1, -1), 3),
            ("TOPPADDING", (0, 0), (-1, -1), 2),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
        ]

        num_rows = len(rows)
        for i in range(1, num_rows):
            if i % 2 == 0:
                style_cmds.append(("BACKGROUND", (0, i), (-1, i), zebra_bg))
        for i in range(num_rows):
            style_cmds.append(("LINEBELOW", (0, i), (-1, i), 0.5, grid_color))

        # Hero column "To Make" (col index 5): bold + light blue background
        to_make_col = 5
        for i in range(1, num_rows):
            style_cmds.append(("BACKGROUND", (to_make_col, i), (to_make_col, i), hero_bg))
            style_cmds.append(("FONTNAME", (to_make_col, i), (to_make_col, i), "Helvetica-Bold"))

        # Highlight items that need making
        make_red = colors.HexColor("#FFEBEE")
        for i, p in enumerate(items, start=1):
            if p["net_needed"] > 0:
                for col in range(to_make_col):
                    style_cmds.append(("BACKGROUND", (col, i), (col, i), make_red))

        t.setStyle(TableStyle(style_cmds))
        elements.append(t)

    # Summary
    elements.append(Spacer(1, 0.3 * inch))
    elements.append(
        Paragraph(
            f"Total assemblies to manufacture: {total_make}",
            styles["Normal"],
        )
    )

    def record_planning_metadata(canvas, _document) -> None:
        if not planning_metadata:
            return
        provenance = (
            f"Planning snapshot: {planning_metadata['snapshot_id']}; "
            f"As of: {planning_metadata['as_of_date']}; "
            f"Policy: {planning_metadata['policy_version']}"
        )
        canvas.setSubject(provenance)
        canvas.setKeywords(
            [
                planning_metadata["snapshot_id"],
                planning_metadata["as_of_date"],
                planning_metadata["policy_version"],
            ]
        )

    doc.build(
        elements,
        onFirstPage=record_planning_metadata,
        onLaterPages=record_planning_metadata,
    )
    return filepath
