"""In-memory classification checks for captured part types and saved assignments."""

from itertools import product
from types import SimpleNamespace

from pcmrp.classifier import PartClassifications, classify_bom_node, resolve_classifications
from pcmrp.models import BomNode, is_book_work_order_assembly, resolve_work_order_types


def _policy(names, assignments):
    return SimpleNamespace(
        part_types=[{"name": name} for name in names],
        overrides={number: {"ticket_type": name} for number, name in assignments.items()},
    )


def _check_projections(parts, policy, expected):
    # Lookup and planning can ask for a subset. The Book classifies individual
    # nodes from the same facts, including purchased items and bench work.
    assert resolve_classifications(parts, [], policy) == expected
    selected = set(list(parts)[::2]) | {"ABSENT"}
    assert resolve_classifications(parts, [], policy, numbers=selected) == {
        number: name for number, name in expected.items() if number in selected
    }
    lookup = PartClassifications(parts, policy, lambda _: ())
    assert set(expected.values()) <= lookup.possible_names
    valid = {row["name"].upper() for row in policy.part_types}
    for number in reversed(parts):
        part = parts[number]
        node = BomNode(
            part_number=number,
            description="Bracket",
            model_no="",
            rev_level="",
            level=1,
            qty_per=1,
            qty_required=1,
            on_hand=0,
            effective_available=0,
            part_assy=part["PART_ASSY"],
            locate=part.get("LOCATE", ""),
            uom="EA",
            item_number="10",
            refdesmemo="",
            net_needed=1,
        )
        classify_bom_node(node, part, policy.overrides, valid)
        assert node.ticket_type == lookup[number] == expected[number]
        # The legacy Book passes this projection to its derived classification
        # collector. Losing the override marker would let it treat a saved
        # assignment as a source-derived value.
        exported = node.to_dict()
        assert exported["part_number"] == number
        assert exported["ticket_type"] == expected[number]
        assert exported["is_override"] is (number in policy.overrides)


def test_saved_plasma_assignments_survive_registry_changes_without_spreading_to_similar_numbers():
    parts = {
        "0007": {"PART_ASSY": "P"},
        "007": {"PART_ASSY": "A", "LOCATE": "BENCH"},
        "7": {"PART_ASSY": "A", "PARTTYPE": "WELD"},
    }
    defaults = {"0007": "PURCHASED", "007": "SUB ASSEMBLY", "7": "WELD"}
    registries = ((), ("CNC PLASMA",), ("CNC_PLASMA",), ("CNC_PLASMA", "CNC PLASMA"))
    for mask, names in product(range(8), registries):
        assigned = {number: "CNC PLASMA" for i, number in enumerate(parts) if mask & (1 << i)}
        policy = _policy(names, assigned)
        _check_projections(parts, policy, defaults | assigned)
        # Reading the same local records with a different policy must neither
        # erase the earlier assignment nor write it into the source facts.
        assert resolve_classifications(parts, [], _policy(names, {})) == defaults
        assert resolve_classifications(parts, [], policy) == defaults | assigned


def test_plasma_source_visibility_and_work_order_selection_are_independent():
    # None means the name is absent. False means it is registered but disabled
    # for Book work orders. A custom underscore is a separate name.
    for spaced, underscored in product((None, False, True), repeat=2):
        settings = {"CNC PLASMA": spaced, "CNC_PLASMA": underscored}
        registry = [{"name": name, "is_work_order": flag} for name, flag in settings.items() if flag is not None]
        parts = {
            "PLATE-A": {"PART_ASSY": "A", "RAW_PARTTYPE": " cnc plasma ", "PARTTYPE": "WELD"},
            "PLATE-B": {"PART_ASSY": "A", "PARTTYPE": "CNC_PLASMA"},
        }
        expected = {
            "PLATE-A": "ASSEMBLY" if spaced is None else "CNC PLASMA",
            "PLATE-B": "ASSEMBLY" if underscored is None else "CNC_PLASMA",
        }
        policy = SimpleNamespace(part_types=registry, overrides={})
        _check_projections(parts, policy, expected)
        classes = resolve_classifications(parts, [], policy)
        for requested in (None, ["cnc plasma", "CNC_PLASMA", "CNC PLASMA"]):
            enabled = resolve_work_order_types(requested, registry)
            assert enabled == [name for name, flag in settings.items() if flag]
            enabled_types = set(enabled)
            visible = {
                number for number, name in classes.items() if is_book_work_order_assembly("A", name, enabled_types)
            }
            assert visible == ({"PLATE-A"} if spaced else set()) | ({"PLATE-B"} if underscored else set())


def test_legacy_raw_material_names_use_the_registered_spelling_without_merging_distinct_types():
    spaced, underscored = "RAW MATERIAL", "RAW_MATERIAL"
    # When both historical names are registered, each remains the exact
    # identity selected by the source or manual assignment, in either order.
    for registry, first, second in (
        ((spaced,), spaced, spaced),
        ((underscored,), underscored, underscored),
        ((spaced, underscored), spaced, underscored),
        ((underscored, spaced), spaced, underscored),
    ):
        for source_field in ("PARTTYPE", "RAW_PARTTYPE"):
            parts = {
                "SOURCE-A": {"PART_ASSY": "A", source_field: " raw material "},
                "SOURCE-B": {"PART_ASSY": "A", source_field: "raw_material"},
                "MANUAL-A": {"PART_ASSY": "P"},
                "MANUAL-B": {"PART_ASSY": "A", "LOCATE": "BENCH"},
            }
            policy = _policy(registry, {"MANUAL-A": spaced, "MANUAL-B": underscored})
            expected = {"SOURCE-A": first, "SOURCE-B": second, "MANUAL-A": first, "MANUAL-B": second}
            _check_projections(parts, policy, expected)
