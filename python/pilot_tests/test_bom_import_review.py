"""A repeated worksheet needs a decision about each matching position before it can be appended."""

from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, component, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_preview_compares_six_normalized_rows_and_retains_only_confirmed_repeats(engineering, policies, workspace):  # noqa: F811
    publish(policies, quantity=1)

    def worksheet():
        return [component("COMP", i + 1) | dict(item_number=str(i), reference=f"Seal {i}") for i in range(6)]

    first = change(detail(engineering, "SUB"), lines=worksheet())
    assert engineering("save", first)[0] == 200
    rows = worksheet()
    rows[0].update(reference="  seal   0 ", item_number="000")
    rows.append(component("LEAF"))
    candidate = change(detail(engineering, "SUB"), lines=rows, declared_units={rows[1]["line_id"]: "box"})
    preview = workspace("import_preview", incoming=candidate, mode="append")[1]["result"]
    assert [row["match"] for row in preview["rows"]] == ["exact", "unit_changed"] + ["exact"] * 4 + ["new"]
    assert preview["rows"][1]["unit"] == "EA" and preview["rows"][1]["prior_unit"] == "EA"
    assert preview["rows"][0]["prior_revision"] == 1
    stage = dict(
        kind="import",
        effective_date="2026-12-24",
        reason="Distinct assembly positions",
        parents=[candidate],
        import_review=dict(mode="append", comparison=preview["comparison"], choices={}),
    )
    assert workspace("stage", write=True, **stage) == (409, {"error": "bom_repeat_unconfirmed"})
    choices = {line["line_id"]: "skip" for line in rows[:6]}
    choices[rows[2]["line_id"]] = "distinct"
    stage["import_review"]["choices"] = choices
    saved = workspace("stage", write=True, **stage)[1]["result"]
    record = workspace("proposals")[1]["result"]["rows"][0]
    assert [line["decision"] for line in record["import_rows"]] == [
        "skip",
        "skip",
        "distinct",
        "skip",
        "skip",
        "skip",
        "append",
    ]
    assert workspace("apply", write=True, proposal_id=saved["proposal_id"], reason="OK", accept_warnings=True)[0] == 200
    after = detail(engineering, "SUB")["draft"]
    assert [line["quantity"] for line in after["lines"]] == [1, 2, 3, 4, 5, 6, 3, 1]
    assert after["lines"][-2]["line_id"] != after["lines"][2]["line_id"]


def test_second_person_sees_staged_prior_import_only_at_its_destination(engineering, policies, workspace):  # noqa: F811
    publish(policies, quantity=1)
    candidate = change(detail(engineering, "LEAF"), lines=[component("SUB", 0.5)])
    preview = workspace("import_preview", incoming=candidate, mode="append")[1]["result"]
    stage = dict(
        kind="import",
        effective_date="2026-12-24",
        reason="Supplier list",
        parents=[candidate],
        import_review=dict(mode="append", comparison=preview["comparison"], choices={}),
    )
    assert preview["rows"][0]["match"] == "new"
    first = workspace("stage", write=True, **stage)[1]["result"]
    assert workspace("stage", write=True, **stage)[0] == 409
    other = change(detail(engineering, "UTLN-TEST"), lines=[component("SUB", 0.5)])
    assert workspace("import_preview", incoming=other, mode="append")[1]["result"]["rows"][0]["match"] == "new"
    repeated = change(detail(engineering, "LEAF"), lines=[component("SUB", 0.5)])
    row = workspace("import_preview", incoming=repeated, mode="append")[1]["result"]["rows"][0]
    assert row["match"] == "prior_import" and row["prior_proposal_id"] == first["proposal_id"]
    publish(policies, quantity=1, stock_units={"SUB": "BX"})
    assert workspace("apply", write=True, proposal_id=first["proposal_id"], reason="Ok")[0] == 409
    assert detail(engineering, "LEAF")["draft"] is None


def test_in_sheet_duplicates_require_explicit_choices_and_replace_preserves_intentional_positions(
    engineering,  # noqa: F811
    policies,  # noqa: F811
    workspace,  # noqa: F811
):
    publish(policies, quantity=1)
    parent = detail(engineering, "ROOT")
    incoming = change(parent, lines=[component("COMP"), component("COMP")])
    preview = workspace("import_preview", incoming=incoming, mode="append")[1]["result"]
    assert [row["match"] for row in preview["rows"]] == ["new", "sheet_repeat"]
    assert preview["rows"][1]["prior_row"] == 2
    stage = dict(kind="import", effective_date="2026-12-24", reason="Complete list", parents=[incoming])
    review = dict(mode="replace", comparison=preview["comparison"], choices={})
    assert workspace("stage", write=True, import_review=review, **stage)[0] == 409
    review["comparison"] = workspace("import_preview", incoming=incoming, mode="replace")[1]["result"]["comparison"]
    staged = workspace("stage", write=True, import_review=review, **stage)[1]["result"]
    assert (
        workspace("apply", write=True, proposal_id=staged["proposal_id"], reason="Complete", accept_warnings=True)[0]
        == 200
    )
    current = detail(engineering, "ROOT")
    assert [row["part_number"] for row in current["draft"]["lines"]] == ["COMP", "COMP"]
    legacy = change(current)
    legacy["lines"].append(component("COMP"))
    assert workspace("stage", write=True, **(stage | {"parents": [legacy]})) == (
        409,
        {"error": "bom_repeat_unconfirmed"},
    )
