from book_builder.service.bom_release_compare import compare_observed_bom


def line(quantity, reference, key):
    return dict(
        line_id=key,
        part_number="BRACKET",
        item_number="7",
        quantity=quantity,
        reference=reference,
        effective_from="2026-12-07",
        effective_to=None,
    )


def compare(before, after, **overrides):
    values = dict(
        expected_parent="PARENT",
        observed_parent="PARENT",
        expected_revision="A",
        observed_revision="A",
        expected_kind="P",
        observed_kind="P",
    )
    return compare_observed_bom(before, after, **(values | overrides))


def test_vendor_keys_can_differ_while_repeated_occurrences_and_signed_decimals_match():
    assert (
        compare(
            [line(-2.5, "left", "a"), line(3, "right", "b")], [line("-2.5000", "left", "x"), line("3.0", "right", "y")]
        )
        == ()
    )


def test_readback_detects_swaps_missing_fields_and_wrong_count_without_collapsing_repeats():
    before = [line(-2.5, "left", "a"), line(3, "right", "b"), line(3, "right", "c")]
    after = [line(3, "right", "new-a"), line(-2.5, "left", "new-b")]
    del after[1]["effective_to"]
    assert compare(before, after) == (
        "line_count",
        "line:1:quantity",
        "line:1:reference",
        "line:2:quantity",
        "line:2:reference",
        "line:2:effective_to",
    )


def test_wrong_parent_revision_class_and_unobservable_official_header_cannot_verify():
    assert compare(
        [],
        [],
        observed_parent="OTHER",
        observed_revision="B",
        observed_kind="A",
        require_header_comment=True,
        expected_comment="Approved",
    ) == (
        "parent",
        "revision",
        "classification",
        "header_comment",
    )
    assert compare([], [], require_header_comment=True, expected_comment="ok", observed_comment="ok") == ()


def test_nonfinite_quantities_and_unknown_classification_never_verify():
    assert compare([line("NaN", "", "a")], [line("NaN", "", "b")], expected_kind="", observed_kind="") == (
        "classification",
        "line:1:quantity",
    )
