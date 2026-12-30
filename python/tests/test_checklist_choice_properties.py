"""Model and template selection must be per aerial even in a combined Book."""

from itertools import combinations, permutations, product
from types import SimpleNamespace

from book_builder.checklist_manager import CHECKLIST_REGISTRY, ChecklistManager
from book_builder.production_selections import ProductionSelections


def test_combining_orders_preserves_every_aerial_model_in_both_picker_modes():
    parts = {
        "UTLN-A": {"DESCRIPT": "UTLN aerial", "MODEL_NO": "UTLN41"},
        "UTLN-B": {"DESCRIPT": "UTLN SKYTEL UTEC ASC", "MODEL_NO": " ", "MODELNO": ""},
        "UTLN-C": {"DESCRIPT": "UTLN shop unit (asp)", "MODEL_NO": ""},
    }
    expected = dict(zip(parts, ("UTLN41", "ASC", "ASP"), strict=True))
    orders = {"SO-A": ["UTLN-A"], "SO-B": ["UTLN-B", "UTLN-C"]}
    rows = [{"SONO": order, "PARTNO": item} for order, items in orders.items() for item in items]
    for source in permutations([*rows, rows[0], {"SONO": "SO-B", "PARTNO": "FREIGHT"}]):
        reader = SimpleNamespace(get_open_sales_orders=lambda source=source: list(source), get_part=parts.get)
        owner = ProductionSelections(reader, SimpleNamespace(capture=lambda: SimpleNamespace(demands=())))
        for requested in permutations(orders):
            roots = [item for so in requested for item in orders[so]]
            for selection in ({"sales_order": list(requested)}, {"aerials": roots}):
                units = owner.book_units(selection)
                assert len(units) == len(expected)
                assert {u["part_number"]: u["model_prefix"] for u in units} == expected
                assert all(
                    ChecklistManager.base_filename(u["model_prefix"]) == CHECKLIST_REGISTRY[expected[u["part_number"]]]
                    for u in units
                )


def test_combined_aerials_keep_each_unambiguous_equipment_code_in_either_order(tmp_path):
    # The second aerial has a family name followed by a standalone equipment code.
    manager = ChecklistManager(str(tmp_path))
    expected = "UTLN35A & UVN35A Production Checklist"
    for code, wrapper, case in product(
        ("ASC", "ASP", "ARP"), ("{}", "({})", "[{}]", "{},", "{}."), (str.upper, str.lower)
    ):
        rows = (
            ("Unit with a known model", "UTLN35A", "UTLN35A"),
            (f"UTLN shop assembly {wrapper.format(case(code))}", "", code),
        )
        for group in permutations(rows):
            for description, explicit, known in group:
                model = manager.source_model(description, explicit)
                assert model == known
                assert manager.select_template(model) == (expected, None)


def test_explicit_model_and_exact_tokens_outweigh_spelling_collisions():
    pick = ChecklistManager.source_model
    for left, right in permutations(CHECKLIST_REGISTRY, 2):
        assert pick(f"{right} {left}", left) == left
        assert pick(f"{right} {left}", "") == right
        assert pick(f"{right} {left}", "BASE-MULTI") == right
        assert pick(f"Unit {right} at bench", "") == right
        assert pick(f"Unit {right} at bench", "UNLISTED") == "UNLISTED"
    for left, right in combinations(CHECKLIST_REGISTRY, 2):
        assert ChecklistManager.base_filename(pick(f"Unknown unit {left} or {right}", "")) is None
    for prefix, letter in product(("ASC", "ARP", "ASP"), "ABCDEFGHIJKLMNOPQRSTUVWXYZ"):
        assert ChecklistManager.base_filename(prefix + letter + "40") is None


def test_template_selection_prefers_the_same_available_format_for_every_variant(tmp_path):
    folder = tmp_path / "Production Checklists"
    folder.mkdir()
    for suffixes in [[], [".docx"], [".docx", ".pdf"]]:
        for title in set(CHECKLIST_REGISTRY.values()):
            for suffix in suffixes:
                (folder / (title + suffix)).touch()
        manager = ChecklistManager(str(tmp_path))
        for key, title in CHECKLIST_REGISTRY.items():
            wanted = folder / (title + suffixes[-1]) if suffixes else None
            for spec in (key, key.lower(), key + "9"):
                assert manager.select_template(spec) == (title, wanted)
