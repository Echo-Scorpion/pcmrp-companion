"""The company language selector accepts only supported language IDs, never locale paths or employee input."""

from uuid import uuid4

import pytest
from pydantic import ValidationError

from book_builder.service.personal_language import SavePersonalLanguageBody
from book_builder.service.personal_menu import PersonalSettings


def test_interface_selector_preserves_old_choices_and_limits_new_locales():
    context = {"instance_id": str(uuid4()), "actor_sid": "S-1-5-21-1-2-3-1001"}
    for code in "en es pt de uk nl it pl vi zh sk ht no fr km ja ar si fil th my".split():
        assert (
            SavePersonalLanguageBody(expected_context=context, expected_revision=None, language=code).language == code
        )
    for code in ("zh/zh", "FR", "none", None, "", "javascript:", "es-MX", "KM", "es\n"):
        with pytest.raises(ValidationError):
            SavePersonalLanguageBody(expected_context=context, expected_revision=None, language=code)
    old = PersonalSettings(
        default_menu="top", menu_revision="4", language_available=True, language_revision="3", interface_language="es"
    ).model_dump()
    assert set(old) == {
        "default_menu",
        "menu_revision",
        "language_available",
        "language_revision",
        "interface_language",
    }
