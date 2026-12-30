"""Check the order that new contributors can run without a desktop or service."""

from pathlib import Path

import pytest

from examples.plan_order import main


def test_readme_shows_the_current_calculation(capsys):
    main([])
    output = capsys.readouterr().out
    assert "5 from stock, 3 to build" in output
    assert "6 required, 6 allocated, 0 to buy" in output
    assert "2027-01-08 (3 days late)" in output
    assert "2027-01-11 (5 days late)" in output
    readme = (Path(__file__).parents[2] / "README.md").read_text(encoding="utf-8")
    assert f"```text\n{output}```" in readme


@pytest.mark.parametrize(
    ("args", "finish", "reason"),
    [
        (["--receipt", "2027-01-05"], "2027-01-06 (on time)", None),
        (["--receipt", "2027-01-06"], "2027-01-07 (1 day late)", None),
        (["--receipt", "unknown"], "unknown", "missing receipt"),
        (["--receipt", "2027-01-01"], "unknown", "overdue receipt"),
        (["--unassigned"], "unknown", "missing center"),
    ],
)
def test_only_the_dates_and_blockers_change(args, finish, reason, capsys):
    main(args)
    output = capsys.readouterr().out
    assert "6 required, 6 allocated, 0 to buy" in output
    assert f"Finite finish   {finish}\n" in output
    if reason:
        assert f"Blocked by      {reason}" in output
    else:
        assert "Blocked by" not in output
    if "--unassigned" in args:
        assert "Forward finish  2027-01-11" in output


@pytest.mark.parametrize("value", ["2027-02-29", "01/08/2027", "9999-12-31"])
def test_invalid_or_out_of_range_dates_get_a_usage_error(value, capsys):
    with pytest.raises(SystemExit) as exc:
        main(["--receipt", value])
    assert exc.value.code == 2
    response = capsys.readouterr()
    assert not response.out
    assert "error:" in response.err
