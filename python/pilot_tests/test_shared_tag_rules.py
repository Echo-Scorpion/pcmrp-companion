"""Pure compatibility and least-privilege checks for the shared tag selectors."""

import pytest
from pydantic import ValidationError

from book_builder.service.kanban_links import changed_link
from book_builder.service.shared_tags import card_counts, denied_tags, labels, shared_rules
from book_builder.service.sop_access import SopReadGroup, SopReadPolicy, _restricted_keys


def group(**options):
    values = {"name": "Inspectors", "tags": ("Café",), "members": ("sop",), "kanban": True, "kanban_members": ("card",)}
    return SopReadGroup(**(values | options))


def test_sop_only_serialization_and_replay_digest_stay_unchanged():
    old = SopReadGroup(name="Gages", tags=("Bay 4",), members=("sop",))
    assert old.model_dump_json() == '{"name":"Gages","folders":[],"tags":["Bay 4"],"members":["sop"]}'
    policy = SopReadPolicy(groups=(old,))
    assert not labels(policy, kanban=True)
    assert labels(policy, kanban=False) == ("Bay 4",)
    assert not denied_tags(policy, (), "card")
    assert not shared_rules(policy)


def test_matching_never_adds_an_area_or_uses_the_other_reader_list():
    policy = SopReadPolicy(groups=(group(folders=("Cell",)),))
    assert denied_tags(policy, (), "sop") == ["café"]
    assert not denied_tags(policy, (), "card")
    assert _restricted_keys(policy, "card") == {"tag:café", "folder:cell"}
    assert not _restricted_keys(policy, "sop")
    assert denied_tags(policy, ("CAFE\u0301", "Private"), "card") == ["café", "private"]
    assert denied_tags(policy, (), "other") == ["café"]


def test_overlapping_shared_groups_require_all_without_duplicate_picker_labels():
    other = group(name="Second", tags=("CAFE\u0301", "Gages"), kanban_members=())
    policy = SopReadPolicy(groups=(group(), other))
    assert denied_tags(policy, (), "card") == ["café", "gages"]
    assert labels(policy, kanban=True) == ("Café", "Gages")
    assert shared_rules(policy) != shared_rules(SopReadPolicy(groups=(group(),)))
    assert shared_rules(policy) == shared_rules(SopReadPolicy(groups=(other, group())))
    assert shared_rules(policy) != shared_rules(
        SopReadPolicy(groups=(group(), other.model_copy(update={"kanban_members": ("card",)})))
    )


@pytest.mark.parametrize(
    "options",
    [
        {"kanban": False},
        {"kanban_members": ("a", "a")},
        {"tags": (), "folders": ("Cell",)},
        {"tags": ("A,B",)},
        {"tags": ("a" * 29,)},
    ],
)
def test_invalid_shared_scopes_cannot_be_saved(options):
    with pytest.raises(ValidationError):
        group(**options)


def test_a_reference_is_checked_again_for_new_ids_revival_and_first_printed_sop_code():
    baseline = {"procedure_id": "QC", "retired": False, "qr_target": "refill"}
    assert changed_link(None, "QC", False, False)
    assert changed_link(baseline, "OTHER", False, False)
    assert changed_link(baseline, "QC", False, True)
    assert changed_link(baseline | {"retired": True}, "QC", False, False)
    assert not changed_link(baseline, "QC", False, False)
    assert not changed_link(baseline, "QC", True, False)
    assert not changed_link(baseline | {"qr_target": "procedure"}, "QC", False, True)
    assert not changed_link(baseline, None, False, False)


def test_preview_samples_are_bounded_and_never_include_unrelated_private_cards_or_labels():
    rows = [{"card_id": f"R-{n:02d}", "tags": ["stock"], "state": None} for n in range(14)]
    rows.extend(
        [
            {"card_id": "HIDDEN", "tags": ["unrelated"], "state": "requested"},
            {"card_id": "BOTH", "tags": ["stock", "private"], "state": "requested"},
            {"card_id": "PREVIOUS", "tags": ["other"], "state": "reordered"},
        ]
    )
    counts = card_counts(rows, {"other"}, {"stock"}, {"unrelated": "Unrelated", "private": "Private"})
    assert counts["kanban_open"] == counts["kanban_removed"] == counts["kanban_supervisor_only"] == 1
    assert counts["kanban_cards"] == 15
    assert len(counts["kanban_examples"]) == 12 and counts["kanban_examples"][0] == "BOTH"
    assert counts["kanban_removed_examples"] == ("PREVIOUS",)
    assert counts["kanban_private_tags"] == ("Private",)
    assert "HIDDEN" not in str(counts)
