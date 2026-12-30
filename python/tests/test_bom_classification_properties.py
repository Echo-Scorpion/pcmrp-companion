"""Current BOM classification and drawing inclusion, independently of work-order selection."""

from itertools import product

import pytest

from book_builder.bom_exploder import BomExploder
from book_builder.document_drawing import print_part
from book_builder.production_catalog import PrintResolution, PrintResolver
from pcmrp.models import TicketType
from pcmrp.planning_inputs import PlanningConfiguration
from tests.test_bom_exploder import MockReader


def test_only_a_leading_str_comma_selects_weld_before_the_raw_child_rule():
    descriptions = (
        ("STR, FRAME", True),
        ("  str, frame", True),
        ("BRACKET, STR, LEFT", False),
        ("XSTR, FRAME", False),
        ("STRAINER, MAIN", False),
        ("STR FRAME", False),
    )
    for (description, weld), source_type, forced in product(descriptions, ("", "UNKNOWN", "ASSEMBLY"), (False, True)):
        reader = MockReader()
        reader.add_part("FRAME", description, part_assy="A", parttype=source_type)
        reader.add_part("INSERT", "ADAPTER")
        reader.add_bom_line("ROOT", "FRAME", 1)
        reader.add_bom_line("FRAME", "INSERT", 1)
        overrides = {"INSERT": {"is_raw_material": True}} if forced else {}
        policy = PlanningConfiguration(overrides, (), ())
        (frame,) = BomExploder(reader, policy).explode_descriptive("ROOT")

        expected = TicketType.FAB if forced else TicketType.ASSEMBLY
        if weld:
            expected = TicketType.WELD
        if source_type == "ASSEMBLY":
            expected = TicketType.ASSEMBLY
        assert frame.ticket_type == expected, (description, source_type, forced)


@pytest.fixture
def drawings(tmp_path):
    pdf = pytest.importorskip("pypdf", reason="Drawing resolution checks a readable PDF page")
    for name in ("SRC001.pdf", "ALT001.pdf"):
        writer = pdf.PdfWriter()
        writer.add_blank_page(width=612, height=792)
        writer.write(tmp_path / name)
    return PrintResolver(str(tmp_path))


def _component(flag, description, location, override=None):
    reader = MockReader()
    # The source FAB type wins for assemblies, but a native Part defaults to PURCHASED.
    reader.add_part("SRC001", description, part_assy=flag, locate=location, parttype="FAB")
    reader.add_bom_line("ROOT", "SRC001", 1)
    policy = PlanningConfiguration({"SRC001": override} if override else {}, (), ())
    (node,) = BomExploder(reader, policy).explode_descriptive("ROOT")
    return node


def test_classified_components_keep_matching_drawings_except_for_purchased_raw_materials(drawings, tmp_path):
    prefixes = ("FLAT", "TUBE", "PLATE", "MCL", "ROUND", "ANGLE", "CHANNEL", "BAR")
    materials = (
        *((f"{prefix} STOCK", "BIN", True) for prefix in prefixes),
        ("STOCK", "STLRK", True),
        ("STOCK", " flt ", True),
        ("ADAPTER, PLATE", "BIN", False),
        ("ADAPTER", "XFLT", False),
    )
    # Reuse the same matching file across classifications. An exclusion must be
    # distinguishable from a failed lookup or a file that could not be read.
    match = PrintResolution("SRC001", (str(tmp_path / "SRC001.pdf"),))
    excluded = PrintResolution("SRC001", exclusion="purchased_raw_material")
    variants = (("P", TicketType.PURCHASED), ("A", TicketType.FAB))
    for (description, location, raw), (flag, kind) in product(materials, variants):
        node = _component(flag, description, location)
        assert node.ticket_type == kind, (description, location, flag)
        part = print_part(node)
        assert (part.ticket_type, part.raw_material) == (kind.value, raw), (description, location, flag)
        expected = excluded if raw and flag == "P" else match
        assert drawings.resolve(part) == expected, (description, location, flag)


def test_captured_overrides_change_the_drawing_decision_for_the_same_part(drawings, tmp_path):
    overrides = {"locate": "STLRK", "notes": "Use stock rack"}
    node = _component("P", "ADAPTER", "BIN", overrides)
    assert (node.locate, node.override_notes) == ("STLRK", "Use stock rack")
    assert drawings.resolve(print_part(node)) == PrintResolution("SRC001", exclusion="purchased_raw_material")

    changed = _component("P", "ADAPTER", "BIN", overrides | {"ticket_type": "FAB"})
    assert changed.is_override and changed.ticket_type == TicketType.FAB
    assert drawings.resolve(print_part(changed)) == PrintResolution("SRC001", (str(tmp_path / "SRC001.pdf"),))

    custom = overrides | {"print_file": "ALT001.pdf", "has_print": True}
    selected = _component("P", "ADAPTER", "BIN", custom)
    assert selected.override_has_print is True
    assert drawings.resolve(print_part(selected)) == PrintResolution("SRC001", (str(tmp_path / "ALT001.pdf"),))
    hidden = _component("P", "ADAPTER", "BIN", custom | {"has_print": False})
    assert drawings.resolve(print_part(hidden)) == PrintResolution("SRC001", exclusion="explicit_exclusion")
