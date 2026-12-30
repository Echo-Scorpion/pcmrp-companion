import pytest

from book_builder.bom_exploder import BomExploder
from pcmrp.models import TicketType


# Mock reader that returns controlled data
class MockReader:
    def __init__(self):
        self.parts = {}
        self.boms = {}

    def add_part(
        self,
        partno,
        descript="",
        part_assy="P",
        onhand=0,
        onorder=0,
        locate="",
        unit="EA",
        modelno="",
        revlevel="",
        parttype="",
    ):
        self.parts[partno] = {
            "PARTNO": partno,
            "DESCRIPT": descript,
            "PART_ASSY": part_assy,
            "ONHAND": onhand,
            "ONORDER": onorder,
            "LOCATE": locate,
            "UNIT": unit,
            "MODELNO": modelno,
            "REVLEVEL": revlevel,
            "PARTTYPE": parttype,
        }

    def add_bom_line(self, bomno, partno, qty, itemno="0001", refdesmemo=""):
        self.boms.setdefault(bomno, []).append(
            {
                "BOMNO": bomno,
                "PARTNO": partno,
                "QTY": qty,
                "ITEMNO": itemno,
                "REFDESMEMO": refdesmemo,
                "SDATE": None,
                "EDATE": None,
            }
        )

    def get_part(self, partno):
        return self.parts.get(partno.upper())

    def get_bom_components(self, bomno, ref_date=None):
        return self.boms.get(bomno.upper(), [])


@pytest.fixture
def simple_bom():
    """
    AERIAL (A) qty=1
      |- SUB_ASSY (A) qty=2
      |     |- BOLT (P) qty=4
      |     +- PLATE (P) qty=1
      +- MOTOR (P) qty=1
    """
    reader = MockReader()
    reader.add_part("AERIAL", part_assy="A", descript="AERIAL ASSY")
    reader.add_part("SUB_ASSY", part_assy="A", descript="STR, SUB FRAME", onhand=0)
    reader.add_part("BOLT", part_assy="P", descript="BOLT 1/2", onhand=100)
    reader.add_part("PLATE", part_assy="P", descript="PLATE 1/4 4X8", onhand=5)
    reader.add_part("MOTOR", part_assy="P", descript="MOTOR 5HP", onhand=2)

    reader.add_bom_line("AERIAL", "SUB_ASSY", 2, "0001")
    reader.add_bom_line("AERIAL", "MOTOR", 1, "0002")
    reader.add_bom_line("SUB_ASSY", "BOLT", 4, "0001")
    reader.add_bom_line("SUB_ASSY", "PLATE", 1, "0002")
    return reader


def test_explode_simple_bom(simple_bom):
    exploder = BomExploder(simple_bom)
    nodes = exploder.explode_descriptive("AERIAL", qty_multiplier=1.0)

    assert len(nodes) == 2  # SUB_ASSY + MOTOR at level 0
    sub = nodes[0]
    assert sub.part_number == "SUB_ASSY"
    assert sub.qty_required == 2.0
    assert len(sub.children) == 2  # BOLT + PLATE

    bolt = sub.children[0]
    assert bolt.part_number == "BOLT"
    assert bolt.qty_per == 4
    assert bolt.qty_required == 8.0  # 4 per * 2 parent qty
    assert bolt.on_hand == 100
    assert bolt.net_needed == 0  # 100 on hand, only need 8


def test_qty_multiplier():
    reader = MockReader()
    reader.add_part("TOP", part_assy="A")
    reader.add_part("SCREW", part_assy="P", onhand=0)
    reader.add_bom_line("TOP", "SCREW", 5, "0001")

    exploder = BomExploder(reader)
    nodes = exploder.explode_descriptive("TOP", qty_multiplier=3.0)  # Making 3 units
    assert nodes[0].qty_required == 15.0
    assert nodes[0].net_needed == 0.0  # This adapter does not perform planning.


def test_missing_part_skipped():
    reader = MockReader()
    reader.add_part("TOP", part_assy="A")
    reader.add_bom_line("TOP", "MISSING_PART", 5, "0001")  # Part not in PARTMAST
    exploder = BomExploder(reader)
    nodes = exploder.explode_descriptive("TOP", qty_multiplier=1.0)
    assert len(nodes) == 0  # Missing part should be skipped


# Mock override DB for valid_types tests
class MockOverrideDB:
    def __init__(self, overrides=None, part_types=None):
        self._overrides = overrides or []
        self._part_types = part_types or []

    def list_overrides(self):
        return self._overrides

    def list_part_types(self):
        return self._part_types


def test_custom_parttype_classified_with_valid_types():
    """When override_db has a custom type matching PARTTYPE, classify returns it as a string."""
    reader = MockReader()
    reader.add_part("TOP", part_assy="A")
    reader.add_part("PLASMA_PART", part_assy="A", parttype="CNC PLASMA")
    reader.add_bom_line("TOP", "PLASMA_PART", 1, "0001")

    mock_db = MockOverrideDB(
        overrides=[],
        part_types=[{"name": "CNC PLASMA"}],
    )
    exploder = BomExploder(reader, override_db=mock_db)
    nodes = exploder.explode_descriptive("TOP", qty_multiplier=1.0)

    assert nodes[0].ticket_type == "CNC PLASMA"
    assert not isinstance(nodes[0].ticket_type, TicketType)


def test_custom_parttype_without_db_falls_through():
    """Without override_db, custom PARTTYPE falls through to heuristics."""
    reader = MockReader()
    reader.add_part("TOP", part_assy="A")
    reader.add_part("PLASMA_PART", part_assy="A", parttype="CNC PLASMA")
    reader.add_bom_line("TOP", "PLASMA_PART", 1, "0001")

    exploder = BomExploder(reader, override_db=None)
    nodes = exploder.explode_descriptive("TOP", qty_multiplier=1.0)

    # No valid_types, no STR prefix, no raw material children => ASSEMBLY
    assert nodes[0].ticket_type == TicketType.ASSEMBLY


def test_builtin_parttype_still_returns_enum_with_valid_types():
    """Built-in PARTTYPE values return TicketType enum even when valid_types is set."""
    reader = MockReader()
    reader.add_part("TOP", part_assy="A")
    reader.add_part("WELD_PART", part_assy="A", parttype="WELD")
    reader.add_bom_line("TOP", "WELD_PART", 1, "0001")

    mock_db = MockOverrideDB(
        overrides=[],
        part_types=[{"name": "WELD"}, {"name": "CNC PLASMA"}],
    )
    exploder = BomExploder(reader, override_db=mock_db)
    nodes = exploder.explode_descriptive("TOP", qty_multiplier=1.0)

    assert nodes[0].ticket_type == TicketType.WELD
    assert isinstance(nodes[0].ticket_type, TicketType)
