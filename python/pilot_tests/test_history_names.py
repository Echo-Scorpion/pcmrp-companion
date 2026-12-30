"""Labels for an authorized history page must never require loading the employee list."""

from book_builder.service.history_names import history_names


def test_names_are_batched_for_only_this_page_and_prefer_the_managed_name():
    calls = []

    class People:
        def execute(self, query, params):
            calls.append((query, params))
            return [
                {"sid": "A", "display_name": "  Jae Lee  ", "account_name": "Local sign-in"},
                {"sid": "B", "display_name": None, "account_name": r"OFFICE\Pat"},
                {"sid": "C", "display_name": "  ", "account_name": "S-1-5-21-1-2-3-1001"},
                {"sid": "D", "display_name": None, "account_name": None},
                {"sid": "E", "display_name": "S-1-5-21-1-2-3-1002", "account_name": "Sam"},
            ]

    db = People()
    assert history_names(db, [None, ""]) == {}
    assert not calls
    labels = history_names(db, iter(["A", "B", "B", "C", "D", "E", "absent", None]))
    assert labels == {"A": "Jae Lee", "B": "Pat", "E": "Sam"}
    ((statement, (requested,)),) = calls
    assert "p.sid=ANY(%s)" in statement
    assert sorted(requested) == ["A", "B", "C", "D", "E", "absent"]
