"""Released paper labels are independent from a reader's screen preferences."""

from typing import get_args

import pytest
from pydantic import ValidationError

from book_builder.service.kanban_values import KanbanDesign
from book_builder.service.lean_values import stored
from book_builder.service.personal_language import AdditionalLanguage, LanguageChoice


def test_new_appearance_fields_stay_out_of_legacy_release_and_preserve_every_written_value():
    original = stored(KanbanDesign, {"headings": {"source": "Supply"}}).model_dump(mode="json")
    assert not any(
        field in original
        for field in ["header_color", "header_text_color", "custom_field_1", "custom_field_2", "print_language"]
    )
    assert not any(field in original["headings"] for field in ["custom_1", "custom_2"])
    locales = (*get_args(LanguageChoice), *get_args(AdditionalLanguage))
    assert len(locales) == 21
    for language in locales:
        fields = {
            "custom_field_1": "Jig 42",
            "custom_field_2": "0012",
            "print_language": language,
            "header_color": "#CDEFBC",
            "header_text_color": "black",
        }
        restored = stored(
            KanbanDesign,
            original | fields | {"headings": {"custom_1": "Fixture", "custom_2": "Order", "source": "Supply"}},
        )
        record = restored.model_dump(mode="json")
        assert record["headings"]["custom_1"] == "Fixture" and record["headings"]["custom_2"] == "Order"
        assert all(record[key] == value for key, value in fields.items())


@pytest.mark.parametrize(
    "bad",
    [
        {"header_color": "red"},
        {"header_color": "#12345600"},
        {"header_color": "#000000", "header_text_color": "black"},
        {"header_color": "#CCCCCC", "header_text_color": "white"},
        {"header_color": "#777777", "header_text_color": "white"},
        {"header_text_color": "black"},
        {"print_language": "auto"},
        {"custom_field_1": "q" * 26},
        {"custom_field_2": "hello\nshipping"},
        {"headings": {"custom_1": "h" * 25}},
    ],
)
def test_rejects_malformed_or_low_contrast_overrides(bad):
    with pytest.raises(ValidationError):
        stored(KanbanDesign, bad)


def test_dense_grays_have_a_visible_foreground_and_dark_bands_support_white():
    for color, text in (("#767676", "white"), ("#777777", "black"), ("#005e54", "white")):
        assert stored(KanbanDesign, {"header_color": color, "header_text_color": text}).header_text_color == text
