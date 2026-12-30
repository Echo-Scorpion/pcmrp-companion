from pcmrp.classifier import classify, is_raw_material
from pcmrp.models import BomNode, TicketType


def make_part(part_assy="A", descript="", locate="", parttype=""):
    return {"PART_ASSY": part_assy, "DESCRIPT": descript, "LOCATE": locate, "PARTTYPE": parttype}


def make_child_node(descript="", locate="", part_assy="P", part_number="X"):
    return BomNode(
        part_number=part_number,
        description=descript,
        model_no="",
        rev_level="",
        level=1,
        qty_per=1,
        qty_required=1,
        on_hand=0,
        effective_available=0,
        part_assy=part_assy,
        locate=locate,
        uom="EA",
        item_number="0001",
        refdesmemo="",
        net_needed=1,
        ticket_type=TicketType.PURCHASED,
        children=[],
    )


# --- Rule 1: Purchased ---


def test_rule1_purchased():
    assert classify(make_part(part_assy="P")) == TicketType.PURCHASED


# --- Rule 2: Sub-assembly ---


def test_rule2_sub_assembly_sa():
    assert classify(make_part(locate="S/A")) == TicketType.SUB_ASSEMBLY


def test_rule2_sub_assembly_bench():
    assert classify(make_part(locate="BENCH")) == TicketType.SUB_ASSEMBLY


def test_legacy_spelling_uses_the_shared_type_for_source_rules_and_manual_assignments():
    types = {"SUB ASSEMBLY", "RAW MATERIAL", "CNC PLASMA"}
    assert classify(make_part(locate="BENCH"), valid_types=types) == "SUB ASSEMBLY"
    assert classify(make_part(parttype="RAW_MATERIAL"), valid_types=types) == "RAW MATERIAL"
    assert classify(make_part(part_assy="P"), valid_types=types, type_override="SUB_ASSEMBLY") == "SUB ASSEMBLY"
    assert classify(make_part(locate="BENCH"), valid_types=types, type_override="CNC PLASMA") == "CNC PLASMA"


def test_sub_assembly_has_one_name_with_any_registry_or_source_spelling():
    for types in (None, {"SUB_ASSEMBLY"}, {"SUB ASSEMBLY"}, {"SUB_ASSEMBLY", "SUB ASSEMBLY"}):
        for name in ("SUB_ASSEMBLY", "SUB ASSEMBLY"):
            assert classify(make_part(parttype=name), valid_types=types) == "SUB ASSEMBLY"
            assert classify(make_part(part_assy="P"), valid_types=types, type_override=name) == "SUB ASSEMBLY"
        assert classify(make_part(locate="BENCH"), valid_types=types) == "SUB ASSEMBLY"


def test_distinct_registered_raw_material_and_custom_types_keep_their_identity():
    types = {"RAW MATERIAL", "RAW_MATERIAL", "LASER CUT", "LASER_CUT"}
    for name in types:
        assert classify(make_part(parttype=name), valid_types=types) == name


def test_rule2_sub_assembly_assy():
    assert classify(make_part(locate="ASSY")) == TicketType.SUB_ASSEMBLY


# --- Rule 3: PARTTYPE override ---


def test_parttype_override():
    """Non-empty PARTTYPE that matches a valid TicketType should be used."""
    assert classify(make_part(descript="BRACKET, MOUNT", parttype="WELD")) == TicketType.WELD


def test_parttype_fab_override():
    assert classify(make_part(descript="BRACKET, MOUNT", parttype="FAB")) == TicketType.FAB


def test_parttype_empty_falls_through():
    """Empty PARTTYPE should not affect classification."""
    assert classify(make_part(descript="STR, MAIN FRAME", parttype="")) == TicketType.WELD


def test_parttype_whitespace_falls_through():
    """Whitespace-only PARTTYPE should not affect classification."""
    assert classify(make_part(descript="STR, MAIN FRAME", parttype="   ")) == TicketType.WELD


def test_parttype_invalid_falls_through():
    """Invalid PARTTYPE value should fall through to heuristic rules."""
    assert classify(make_part(descript="STR, MAIN FRAME", parttype="BOGUS")) == TicketType.WELD


# --- Rule 4: Weld (STR, prefix) ---


def test_weld_str_comma_prefix():
    """Description starting with 'STR,' should classify as WELD."""
    assert classify(make_part(descript="STR, MAIN FRAME")) == TicketType.WELD


def test_weld_str_comma_lowercase():
    """STR, detection is case-insensitive (uppercased internally)."""
    assert classify(make_part(descript="str, side panel")) == TicketType.WELD


def test_strainer_not_weld():
    """STRAINER should NOT match the STR, prefix — classified as ASSEMBLY."""
    assert classify(make_part(descript="STRAINER, HYDRAULIC")) == TicketType.ASSEMBLY


def test_str_without_comma_not_weld():
    """'STR ' (space, no comma) should NOT match the STR, prefix."""
    assert classify(make_part(descript="STR SIDE PANEL")) == TicketType.ASSEMBLY


# --- Rule 5: FAB (raw material children) ---


def test_fab_raw_materials_plate():
    children = [make_child_node("PLATE 1/4 4X8"), make_child_node("BOLT 1/2")]
    assert classify(make_part(), children) == TicketType.FAB


def test_fab_raw_materials_flat():
    children = [make_child_node("FLAT BAR 1/4 X 2")]
    assert classify(make_part(), children) == TicketType.FAB


def test_fab_raw_materials_tube():
    children = [make_child_node("TUBE 2X2X.120")]
    assert classify(make_part(), children) == TicketType.FAB


def test_fab_raw_materials_angle():
    children = [make_child_node("ANGLE 2X2X1/4")]
    assert classify(make_part(), children) == TicketType.FAB


def test_fab_raw_materials_channel():
    children = [make_child_node("CHANNEL 4X5.4")]
    assert classify(make_part(), children) == TicketType.FAB


def test_fab_raw_materials_bar():
    children = [make_child_node("BAR 1/2 DIA")]
    assert classify(make_part(), children) == TicketType.FAB


def test_fab_raw_materials_mcl():
    children = [make_child_node("MCL 1/4 4X8")]
    assert classify(make_part(), children) == TicketType.FAB


def test_fab_raw_materials_round():
    children = [make_child_node("ROUND BAR 1 DIA")]
    assert classify(make_part(), children) == TicketType.FAB


def test_fab_forced_raw_material():
    """is_raw_material override (forced set) triggers FAB."""
    children = [make_child_node("ADAPTER, 90 DEG", part_number="ADPT-001")]
    assert classify(make_part(), children, forced_raw_materials={"ADPT-001"}) == TicketType.FAB


# --- Rule 6: Default ---


def test_rule6_default_assembly():
    assert classify(make_part(descript="BRACKET, MOUNT")) == TicketType.ASSEMBLY


# --- is_raw_material function ---


def test_is_raw_material_plate():
    assert is_raw_material(make_child_node("PLATE 1/4 4X8")) is True


def test_is_raw_material_flat():
    assert is_raw_material(make_child_node("FLAT BAR 1/4 X 2")) is True


def test_is_raw_material_tube():
    assert is_raw_material(make_child_node("TUBE 2X2X.120")) is True


def test_is_raw_material_mcl():
    assert is_raw_material(make_child_node("MCL 1/4 4X8")) is True


def test_is_raw_material_round():
    assert is_raw_material(make_child_node("ROUND BAR 1 DIA")) is True


def test_is_raw_material_angle():
    assert is_raw_material(make_child_node("ANGLE 2X2X1/4")) is True


def test_is_raw_material_channel():
    assert is_raw_material(make_child_node("CHANNEL 4X5.4")) is True


def test_is_raw_material_bar():
    assert is_raw_material(make_child_node("BAR 1/2 DIA")) is True


def test_not_raw_material():
    assert is_raw_material(make_child_node("ADAPTER, 90 DEG")) is False


def test_raw_material_by_location_stlrk():
    assert is_raw_material(make_child_node("SOME PART", locate="STLRK")) is True


def test_raw_material_by_location_flt():
    assert is_raw_material(make_child_node("SOME PART", locate="FLT")) is True


def test_not_raw_material_by_location():
    assert is_raw_material(make_child_node("BOLT 1/2", locate="BIN-01")) is False
