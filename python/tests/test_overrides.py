import os
import tempfile

import pytest

from book_builder.bom_exploder import BomExploder
from pcmrp.db import LocalDB
from pcmrp.models import TicketType

# Reuse MockReader from bom_exploder tests
from tests.test_bom_exploder import MockReader


@pytest.fixture
def db():
    fd, path = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    d = LocalDB(path)
    yield d
    d.close()
    os.unlink(path)


def test_override_replaces_auto_classification(db):
    reader = MockReader()
    reader.add_part("TOP", part_assy="A")
    reader.add_part("BRACKET", part_assy="A", descript="BRACKET, MOUNT")  # Auto: ASSEMBLY
    reader.add_bom_line("TOP", "BRACKET", 1, "0001")

    db.set_override("BRACKET", ticket_type="WELD")

    exploder = BomExploder(reader, override_db=db)
    nodes = exploder.explode_descriptive("TOP")
    assert nodes[0].ticket_type == TicketType.WELD


def test_no_override_uses_auto(db):
    reader = MockReader()
    reader.add_part("TOP", part_assy="A")
    reader.add_part("FRAME", part_assy="A", descript="STR, MAIN FRAME")  # Auto: WELD
    reader.add_bom_line("TOP", "FRAME", 1, "0001")

    exploder = BomExploder(reader, override_db=db)
    nodes = exploder.explode_descriptive("TOP")
    assert nodes[0].ticket_type == TicketType.WELD  # No override set, auto stands


def test_is_raw_material_override(db):
    """is_raw_material override on a child should cause parent to classify as FAB."""
    reader = MockReader()
    reader.add_part("TOP", part_assy="A")
    # Parent assembly with a child that is NOT normally raw material
    reader.add_part("FRAME", part_assy="A", descript="FRAME, CUSTOM")
    reader.add_part("WIDGET", part_assy="P", descript="WIDGET SPECIAL", locate="SHELF")
    reader.add_bom_line("TOP", "FRAME", 1, "0001")
    reader.add_bom_line("FRAME", "WIDGET", 2, "0001")

    # Without override, WIDGET is not raw material, so FRAME => ASSEMBLY
    exploder_no_override = BomExploder(reader, override_db=db)
    nodes = exploder_no_override.explode_descriptive("TOP")
    assert nodes[0].ticket_type == TicketType.ASSEMBLY

    # Override WIDGET as raw material => FRAME should become FAB
    db.set_override("WIDGET", is_raw_material=1)
    exploder = BomExploder(reader, override_db=db)
    nodes = exploder.explode_descriptive("TOP")
    assert nodes[0].ticket_type == TicketType.FAB


def test_locate_override(db):
    """locate override should replace the node's locate field."""
    reader = MockReader()
    reader.add_part("TOP", part_assy="A")
    reader.add_part("BRACKET", part_assy="P", locate="SHELF-A")
    reader.add_bom_line("TOP", "BRACKET", 1, "0001")

    db.set_override("BRACKET", locate="BIN-42")

    exploder = BomExploder(reader, override_db=db)
    nodes = exploder.explode_descriptive("TOP")
    assert nodes[0].locate == "BIN-42"


def test_notes_override(db):
    """notes override should populate override_notes on the node."""
    reader = MockReader()
    reader.add_part("TOP", part_assy="A")
    reader.add_part("PANEL", part_assy="P", descript="PANEL, SIDE")
    reader.add_bom_line("TOP", "PANEL", 1, "0001")

    db.set_override("PANEL", notes="Use galvanized version for coastal orders")

    exploder = BomExploder(reader, override_db=db)
    nodes = exploder.explode_descriptive("TOP")
    assert nodes[0].override_notes == "Use galvanized version for coastal orders"


def test_has_print_override(db):
    """has_print and print_file overrides should populate override fields on the node."""
    reader = MockReader()
    reader.add_part("TOP", part_assy="A")
    reader.add_part("MOUNT", part_assy="A", descript="MOUNT, BRACKET")
    reader.add_bom_line("TOP", "MOUNT", 1, "0001")

    db.set_override("MOUNT", has_print=1, print_file="DWG-12345.pdf")

    exploder = BomExploder(reader, override_db=db)
    nodes = exploder.explode_descriptive("TOP")
    assert nodes[0].override_has_print is True
    assert nodes[0].override_print_file == "DWG-12345.pdf"


def test_bom_node_is_override_flag(db):
    """is_override should be True when ticket_type comes from SQLite override."""
    reader = MockReader()
    reader.add_part("TOP", part_assy="A")
    reader.add_part("BRACKET", part_assy="A", descript="BRACKET, MOUNT")  # Auto: ASSEMBLY
    reader.add_bom_line("TOP", "BRACKET", 1, "0001")

    # Without override, is_override should be False
    exploder_no = BomExploder(reader, override_db=db)
    nodes_no = exploder_no.explode_descriptive("TOP")
    assert nodes_no[0].is_override is False

    # With ticket_type override, is_override should be True
    db.set_override("BRACKET", ticket_type="WELD")
    exploder = BomExploder(reader, override_db=db)
    nodes = exploder.explode_descriptive("TOP")
    assert nodes[0].ticket_type == TicketType.WELD
    assert nodes[0].is_override is True


def test_is_override_in_to_dict(db):
    """is_override should appear in the to_dict() output."""
    reader = MockReader()
    reader.add_part("TOP", part_assy="A")
    reader.add_part("PART_A", part_assy="A", descript="PART A")
    reader.add_bom_line("TOP", "PART_A", 1, "0001")

    db.set_override("PART_A", ticket_type="FAB")
    exploder = BomExploder(reader, override_db=db)
    nodes = exploder.explode_descriptive("TOP")
    d = nodes[0].to_dict()
    assert "is_override" in d
    assert d["is_override"] is True


def test_is_override_false_for_non_ticket_overrides(db):
    """is_override should remain False when override has notes/locate but NOT ticket_type."""
    reader = MockReader()
    reader.add_part("TOP", part_assy="A")
    reader.add_part("PANEL", part_assy="P", descript="PANEL, SIDE")
    reader.add_bom_line("TOP", "PANEL", 1, "0001")

    # Override only notes, not ticket_type
    db.set_override("PANEL", notes="Use galvanized version")
    exploder = BomExploder(reader, override_db=db)
    nodes = exploder.explode_descriptive("TOP")
    assert nodes[0].is_override is False
    assert nodes[0].override_notes == "Use galvanized version"
