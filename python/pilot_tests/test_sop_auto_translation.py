"""An author preference is separate from translated wording and sign-offs."""

import pytest
from pydantic import ValidationError

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_optional_per_language_setting_keeps_legacy_content_and_never_supplies_a_warning_or_approval():
    baseline = procedure()
    legacy = baseline.model_dump_json()
    setting = "auto_translate_on_save"
    assert setting not in legacy
    original = baseline.model_dump(mode="json")
    [es] = original["translations"]
    assert procedure(translations=[es | {setting: False}]).model_dump_json() == legacy
    active = es | {setting: True}
    assert procedure(translations=[active]).model_dump(mode="json")["translations"] == [active]
    for invalid in (
        active | {setting: "true"},
        active | {"machine_approved": True},
        active | {"steps": [es["steps"][0] | {"warning": None}, es["steps"][1]]},
    ):
        with pytest.raises(ValidationError):
            procedure(translations=[invalid])


def test_approved_source_stays_live_while_a_new_language_and_changed_warning_await_review(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    assert publish(call) == "1"
    before = call("procedure", OPERATOR.sid, procedure_id="INS-10")[1]["content"]
    updated = procedure().model_dump(mode="json")
    updated["revision_note"] = "Use both hands and add French."
    updated["steps"][0]["warning"] = "Check the fixture with both hands."
    [es] = updated["translations"]
    es["auto_translate_on_save"] = True
    es["steps"][0]["warning"] = "Revise el soporte con ambas manos."
    updated["translations"].append(
        dict(
            language="fr",
            title="Contrôle de gauche",
            steps=[
                dict(
                    title="Repérer",
                    instruction="Regardez l’étiquette.",
                    expected="Bord gauche visible",
                    warning="Vérifiez le support avec les deux mains.",
                ),
                dict(title="Mesurer", instruction="Lisez le calibre.", expected="12 à 14 mm"),
            ],
        )
    )
    save = dict(content=updated, expected_revision="1", expected_status="approved")
    with pytest.raises(Forbidden):
        call("save-procedure", OPERATOR.sid, **save)
    assert call("save-procedure", **save)[1]["revision"] == "2"
    opened = call("procedure", procedure_id="INS-10", revision="2")[1]
    assert opened["current"]["revision"] == "1" and not opened["reviews"]
    spanish, french = opened["content"]["translations"]
    assert spanish == es and not french.get("auto_translate_on_save")
    assert call("procedure", OPERATOR.sid, procedure_id="INS-10", revision="2")[0] == 409
    review = dict(procedure_id="INS-10", revision="2", decision="approve", note="Compared both warnings.")
    assert call("review-procedure", **review, reviewed_languages=["en", "es"])[0] == 409
    assert call("procedure", OPERATOR.sid, procedure_id="INS-10")[1]["content"] == before
    assert call("review-procedure", **review, reviewed_languages=["en", "es", "fr"])[1]["outcome"] == "approved"
    live = call("procedure", OPERATOR.sid, procedure_id="INS-10")[1]
    assert live["selected"]["revision"] == "2" and live["content"]["translations"] == [spanish, french]
    assert call("procedure", OPERATOR.sid, procedure_id="INS-10", revision="1")[1]["content"] == before
