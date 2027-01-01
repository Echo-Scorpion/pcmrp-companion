"""Personal settings at the authenticated service boundary, on an owned test cluster."""

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from pydantic import ValidationError

from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT, Rejected
from book_builder.service.admission import READ_ROUTES, WRITE_ROUTES
from book_builder.service.api_contract import ContextChanged, ServiceContext
from book_builder.service.personal_menu import SavePersonalMenuBody
from book_builder.service.store import Forbidden
from book_builder.service.suggestion_reviews import MySuggestionsQuery, ReviewSuggestionBody, SuggestionStatus
from pilot_tests.test_employee_accounts import PERSONAL, TEMP, session
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, policies  # noqa: F401
from pilot_tests.test_service_users import FLAGS, MANAGER, MANAGER_NAME, OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_personal_contract_forbids_target_overrides_and_private_fields():
    actor = ServiceContext(instance_id=str(uuid4()), actor_sid=OTHER)
    assert "/suggestions/mine" in READ_ROUTES - WRITE_ROUTES
    assert {"/users/navigation", "/suggestions/review"} <= WRITE_ROUTES - READ_ROUTES
    with pytest.raises(ValidationError):
        SavePersonalMenuBody(expected_context=actor, expected_revision=None, layout="top", actor_sid=MANAGER)
    with pytest.raises(ValidationError):
        MySuggestionsQuery(expected_context=actor, actor_sid=MANAGER)
    with pytest.raises(ValidationError):
        MySuggestionsQuery(expected_context=actor, limit=26)
    status = SuggestionStatus(state="reviewing", updated_at=datetime.now(UTC), reply=" Thanks ")
    assert status.reply == "Thanks"
    for field in ("internal_note", "linked_to", "submitted_by", "actor_sid", "request"):
        with pytest.raises(ValidationError):
            SuggestionStatus.model_validate(status.model_dump() | {field: "private"})
    base = {"suggestion_id": "1", "expected_revision": None, "expected_context": actor}
    valid = ReviewSuggestionBody(**base, state="linked", linked_to="2", internal_note=" Note ")
    assert valid.internal_note == "Note"
    assert "expected_state" not in valid.model_dump(mode="json")
    for invalid in (
        {"state": "linked"},
        {"state": "linked", "linked_to": "1"},
        {"state": "linked", "linked_to": "0"},
        {"state": "linked", "linked_to": "9223372036854775808"},
        {"state": "resolved", "linked_to": "2"},
        {"state": "reviewing", "reply": "x" * 801},
        {"state": "received", "internal_note": "bad\x00note"},
    ):
        with pytest.raises(ValidationError):
            ReviewSuggestionBody(**base, **invalid)


@pytest.fixture
def suggestions(users, operations):  # noqa: F811
    send, save, _ = users
    assert save(submit_suggestions=True)[0] == 200
    assert save(MANAGER_NAME, manage_users=True, submit_suggestions=True)[0] == 200

    def submit(sid, message):
        body = {"expected_context": context(operations, sid=sid), "message": message}
        return send("/suggestions/submit", sid, command_id=str(uuid4()), body=body)[1]["suggestion_id"]

    def mine(sid, **query):
        body = {"expected_context": context(operations, sid=sid)} | query
        return send("/suggestions/mine", sid, body=body)[1]

    def review(identity, state, *, revision=None, sid=ADMIN.sid, key=None, **fields):
        body = {
            "expected_context": context(operations, sid=sid),
            "suggestion_id": identity,
            "expected_revision": revision,
            "state": state,
        } | fields
        return send("/suggestions/review", sid, command_id=key or str(uuid4()), body=body)

    return submit, mine, review


def test_earlier_desktops_can_read_new_outcomes_without_replacing_them(suggestions, users):  # noqa: F811
    submit, mine, review = suggestions
    send, _, _ = users
    original = submit(OTHER, "Show the current drawing")
    duplicate = submit(MANAGER, "Show the latest drawing")
    assert review(duplicate, "linked", linked_to=original)[0] == 200
    revision = None
    for outcome, legacy in (("in_progress", "reviewing"), ("complete", "resolved"), ("not_doing", "resolved")):
        saved = review(original, outcome, revision=revision, internal_note="Internal", reply="Thank you")
        assert saved[0] == 200
        revision = saved[1]["revision"]
        # Both earlier readers reject a whole page on encountering a single unrecognized status.
        page = send("/suggestions/list", body={"before_id": None, "limit": 25})[1]
        assert set(page) == {"contract", "context", "suggestions", "next_before_id"}
        assert [row["review"]["state"] for row in page["suggestions"]] == [legacy, legacy]
        assert page["suggestions"][1]["review"]["revision"] == revision
        for sid in (OTHER, MANAGER):
            history = mine(sid, before_id=None, limit=10)["suggestions"][0]["history"]
            assert history[0]["state"] == legacy
            assert history[0]["reply"] == ("Thank you" if sid == OTHER else None)
            assert all(set(event) == {"state", "updated_at", "reply"} for event in history)
        # An older note editor sends its displayed status back with every save.
        assert review(original, legacy, revision=revision, internal_note="Changed") == (
            409,
            {"error": "stale_suggestion"},
        )
        linked_revision = page["suggestions"][0]["review"]["revision"]
        assert review(duplicate, "linked", linked_to=original, revision=linked_revision)[0] == 409
        assert send("/suggestions/list")[1] == page
    assert [item["state"] for item in mine(OTHER)["suggestions"][0]["history"]] == [
        "resolved",
        "resolved",
        "reviewing",
    ]
    assert review(original, "reviewing", revision=revision, expected_state="complete")[0] == 409
    fields = dict(revision=revision, expected_state="not_doing", key=str(uuid4()))
    reopened = review(original, "reviewing", **fields)
    assert reopened[0] == 200 and review(original, "reviewing", **fields) == reopened
    assert review(original, "reviewing", **(fields | {"expected_state": "complete"})) == (
        409,
        {"error": "changed_command"},
    )
    assert mine(MANAGER)["suggestions"][0]["history"][0]["state"] == "reviewing"


def test_suggestion_outcomes_remain_distinct_and_propagate_only_the_state(suggestions, users):  # noqa: F811
    submit, mine, review = suggestions
    send, _, _ = users
    first = submit(OTHER, "A wider preview")
    second = submit(MANAGER, "More space")
    assert review(second, "linked", linked_to=first)[0] == 200
    revision = None
    for state in ("in_progress", "complete", "not_doing"):
        key = str(uuid4())
        fields = {"key": key, "revision": revision, "internal_note": "For administrators only"}
        saved = review(first, state, **fields)
        assert saved[0] == 200
        assert review(first, state, **fields) == saved
        assert review(first, "received", revision=revision) == (409, {"error": "stale_suggestion"})
        revision = saved[1]["revision"]
        inbox = send("/suggestions/list", body={"include_outcomes": True})[1]
        assert inbox["supports_outcomes"] is True
        assert [item["review"]["state"] for item in inbox["suggestions"]] == [state, state]
        for sender in (OTHER, MANAGER):
            event = mine(sender, include_outcomes=True)["suggestions"][0]["history"][0]
            assert event["state"] == state and event["reply"] is None
            assert set(event) == {"state", "updated_at", "reply"}
    assert [event["state"] for event in mine(OTHER, include_outcomes=True)["suggestions"][0]["history"]] == [
        "not_doing",
        "complete",
        "in_progress",
    ]


def test_earlier_inbox_keeps_original_reviews_until_the_owner_upgrades(suggestions, users, monkeypatch):  # noqa: F811
    from book_builder.service import suggestion_reviews
    from book_builder.service import suggestions as inbox
    from book_builder.service.api import ErrorResponse

    monkeypatch.setattr(suggestion_reviews, "supports_outcomes", lambda _: False)
    monkeypatch.setattr(inbox, "supports_outcomes", lambda _: False)
    submit, mine, review = suggestions
    send, _, _ = users
    identity = submit(OTHER, "Draft")
    assert send("/suggestions/list", body={"include_outcomes": True})[1]["supports_outcomes"] is False
    status, error = review(identity, "not_doing")
    assert status == 409 and ErrorResponse(**error).error == "outcome_unavailable"
    assert mine(OTHER)["suggestions"][0]["history"] == []
    assert review(identity, "reviewing")[0] == 200


def test_own_status_excludes_internal_notes_and_other_senders(suggestions, users, operations):  # noqa: F811
    submit, mine, review = suggestions
    send, save, _ = users
    first = submit(OTHER, "Left edge is clipped")
    submit(MANAGER, "Right edge is hidden")
    page = mine(OTHER)
    (entry,) = page["suggestions"]
    assert entry["suggestion_id"] == first and entry["history"] == []
    assert set(entry) == {"suggestion_id", "submitted_at", "message", "history"}
    with pytest.raises(Forbidden):
        review(first, "resolved", sid=MANAGER)
    with pytest.raises(Forbidden):
        send("/suggestions/list", MANAGER)
    with pytest.raises(Rejected):
        mine(OTHER, actor_sid=MANAGER)
    with pytest.raises(ContextChanged):
        mine(OTHER, expected_context=context(operations, sid=MANAGER))
    key = str(uuid4())
    fields = {"reply": "Thanks for reporting", "internal_note": "Check the old template", "key": key}
    result = review(first, "reviewing", **fields)
    assert result[0] == 200
    assert review(first, "reviewing", **fields) == result
    assert review(first, "resolved", key=key) == (409, {"error": "changed_command"})
    assert review(first, "resolved") == (409, {"error": "stale_suggestion"})
    revision = result[1]["revision"]
    inbox = send("/suggestions/list")[1]["suggestions"]
    assert inbox[1]["review"]["revision"] == revision
    assert inbox[1]["review"]["internal_note"] == fields["internal_note"]
    before_note = mine(OTHER)
    note = review(first, "reviewing", revision=revision, internal_note="Compare two templates")
    assert note[0] == 200 and mine(OTHER) == before_note
    revision = note[1]["revision"]
    admin = send("/suggestions/list")[1]["suggestions"][1]["review"]
    assert admin["internal_note"] == "Compare two templates" and admin["reply"] == fields["reply"]
    assert review(first, "resolved", revision=revision, reply="Fixed the margin")[0] == 200
    history = mine(OTHER)["suggestions"][0]["history"]
    assert [event["state"] for event in history] == ["resolved", "reviewing"]
    assert [event["reply"] for event in history] == ["Fixed the margin", fields["reply"]]
    assert all(set(event) == {"state", "updated_at", "reply"} for event in history)
    assert mine(MANAGER)["suggestions"][0]["history"] == []
    assert save(expected=OTHER, revision="1", submit_suggestions=False)[0] == 200
    with pytest.raises(Forbidden):
        mine(OTHER)


def test_duplicates_share_only_status_until_detached(suggestions, users):  # noqa: F811
    submit, mine, review = suggestions
    send, _, _ = users
    first = submit(OTHER, "A particular left edge is clipped")
    second = submit(MANAGER, "A different left edge is clipped")
    third = submit(OTHER, "A third issue")

    def inbox():
        return {i["suggestion_id"]: i["review"] for i in send("/suggestions/list")[1]["suggestions"]}

    def link(source, target, **options):
        return review(source, "linked", linked_to=target, **options)

    assert review(first, "reviewing", reply="Only first sender")[0] == 200
    assert link(second, first, internal_note="Private link", reply="Only second sender")[0] == 200
    current = inbox()
    assert current[first]["linked_count"] == 1 and current[second]["linked_to"] == first
    assert current[second]["state"] == "reviewing"
    with pytest.raises(Rejected):
        link(first, first)
    with pytest.raises(Rejected):
        review(first, "resolved", linked_to=third)
    with pytest.raises(Rejected):
        review(first, "reviewing", internal_note="\x00secret")
    conflict = (409, {"error": "invalid_suggestion_link"})
    assert link(first, third, revision=current[first]["revision"]) == conflict
    assert link(third, second) == conflict
    assert link(third, "999999999") == conflict
    key = str(uuid4())
    for _ in range(2):
        result = review(first, "resolved", revision=current[first]["revision"], reply="First only", key=key)
        assert result[0] == 200
    assert review(second, "resolved", revision=current[second]["revision"]) == (409, {"error": "stale_suggestion"})
    sender = mine(MANAGER)["suggestions"][0]
    assert [(r["state"], r["reply"]) for r in sender["history"]] == [
        ("resolved", None),
        ("reviewing", "Only second sender"),
    ]
    assert "Private link" not in str(sender) and "particular" not in str(sender)
    assert "Only second sender" not in str(mine(OTHER))
    after = inbox()
    assert after[second]["internal_note"] == "Private link"
    assert review(second, "received", revision=after[second]["revision"])[0] == 200
    assert inbox()[first]["linked_count"] == 0
    assert review(first, "reviewing", revision=after[first]["revision"])[0] == 200
    assert mine(MANAGER)["suggestions"][0]["history"][0]["state"] == "received"


def test_private_history_keeps_bounded_latest_events_and_own_page(suggestions):
    submit, mine, review = suggestions
    older = submit(OTHER, "Older idea")
    submit(MANAGER, "Different sender")
    latest = submit(OTHER, "Newer idea")
    revision = None
    for i in range(12):
        revision = review(older, "reviewing", revision=revision, reply=f"Update {i}")[1]["revision"]
    page = mine(OTHER, limit=1)
    assert page["next_before_id"] == latest
    assert page["suggestions"][0]["message"] == "Newer idea"
    page = mine(OTHER, limit=1, before_id=latest)
    assert page["next_before_id"] is None
    assert [r["reply"] for r in page["suggestions"][0]["history"]] == [f"Update {i}" for i in range(11, 1, -1)]
    assert not mine(OTHER, before_id=older)["suggestions"]


def test_menu_default_owned_by_verified_sign_in(users, operations):  # noqa: F811
    send, save, _ = users
    assert save()[0] == 200
    assert save(MANAGER_NAME, manage_users=True)[0] == 200

    def menu(sid):
        return send("/users/access", sid, body={"include_purchasing": True})[1]["personal_settings"]

    def choose(layout, *, revision=None, key=None, sid=OTHER, **fields):
        body = {
            "expected_context": context(operations, sid=sid),
            "expected_revision": revision,
            "layout": layout,
        } | fields
        return send("/users/navigation", sid, command_id=key or str(uuid4()), body=body)

    initial = {
        "default_menu": None,
        "menu_revision": None,
        "language_available": True,
        "interface_language": None,
        "language_revision": None,
    }
    assert menu(OTHER) == menu(MANAGER) == initial
    key = str(uuid4())
    result = choose("top", key=key)
    assert result[0] == 200 and choose("top", key=key) == result
    assert choose("side", key=key) == (409, {"error": "changed_command"})
    assert choose("side") == (409, {"error": "stale_menu"})
    assert menu(OTHER) == initial | {"default_menu": "top", "menu_revision": result[1]["revision"]}
    assert menu(MANAGER) == initial
    assert choose("compact", sid=MANAGER, key=key)[0] == 200
    with pytest.raises(Rejected):
        choose("unknown")
    with pytest.raises(Rejected):
        choose("side", sid=MANAGER, actor_sid=OTHER)
    with pytest.raises(ContextChanged):
        choose("side", sid=MANAGER, expected_context=context(operations, sid=OTHER))
    assert all("personal_settings" not in row for row in send("/users/list", MANAGER)[1]["users"])
    assert menu(OTHER)["default_menu"] == "top" and menu(MANAGER)["default_menu"] == "compact"
    assert choose(None, revision=result[1]["revision"])[0] == 200
    assert menu(OTHER)["default_menu"] is None and menu(OTHER)["menu_revision"] != result[1]["revision"]
    assert save(expected=OTHER, revision="1", enabled=False)[0] == 200
    with pytest.raises(Forbidden):
        choose("top", key=key)


def test_interface_language_follows_only_the_signed_in_employee_and_preserves_their_menu(users, operations):  # noqa: F811
    send, save, _ = users
    assert save()[0] == 200
    assert save(MANAGER_NAME, manage_users=True)[0] == 200

    def current(sid):
        return send("/users/access", sid, body={"include_purchasing": True})[1]["personal_settings"]

    def choose(language, *, sid=OTHER, revision=None, key=None, **changes):
        data = dict(expected_context=context(operations, sid=sid), expected_revision=revision, language=language)
        return send("/users/language", sid, command_id=key or str(uuid4()), body=data | changes)

    assert "/users/language" in WRITE_ROUTES - READ_ROUTES
    assert current(OTHER)["language_available"] and current(OTHER)["language_revision"] is None
    key = str(uuid4())
    first = choose("es", key=key)
    assert first[0] == 200 and choose("es", key=key) == first
    assert choose("en", key=key) == (409, {"error": "changed_command"})
    assert choose("en") == (409, {"error": "stale_language"})
    assert current(OTHER)["interface_language"] == "es" and current(MANAGER)["interface_language"] is None
    assert choose("en", key=key, sid=MANAGER)[0] == 200
    assert current(MANAGER)["interface_language"] == "en"
    assert (
        send(
            "/users/navigation",
            OTHER,
            command_id=str(uuid4()),
            body={"expected_context": context(operations, sid=OTHER), "expected_revision": None, "layout": "compact"},
        )[0]
        == 200
    )
    before = current(OTHER)
    assert before["default_menu"] == "compact" and before["language_revision"] == first[1]["revision"]
    assert choose("en", revision=first[1]["revision"])[0] == 200
    assert current(OTHER)["menu_revision"] == before["menu_revision"]
    assert choose("es", key=key) == first and current(OTHER)["interface_language"] == "en"
    with pytest.raises(Rejected):
        choose("xx")
    with pytest.raises(Rejected):
        choose("en", sid=MANAGER, actor_sid=OTHER)
    with pytest.raises(ContextChanged):
        choose("es", expected_context=context(operations, sid=MANAGER))
    assert all(
        "personal_settings" not in u and "interface_language" not in u for u in send("/users/list", MANAGER)[1]["users"]
    )
    assert save(expected=OTHER, revision="1", enabled=False)[0] == 200
    with pytest.raises(Forbidden):
        choose("es", key=key)


def test_signed_language_preserves_the_old_menu_revision_and_replays_the_real_locale(users, operations):  # noqa: F811
    send, save, _ = users
    assert save()[0] == 200

    def read(sid=OTHER, *, current=True):
        reply = send("/users/access", sid, body={"include_purchasing": True, "include_systems": current})
        assert reply[0] == 200
        return reply[1]["personal_settings"]

    def choose(language, key, revision=None):
        data = dict(expected_context=context(operations, sid=OTHER), expected_revision=revision, language=language)
        return send("/users/language", OTHER, command_id=key, body=data)

    assert read()["supports_additional_languages"]
    assert "supports_additional_languages" not in read(current=False)
    key = str(uuid4())
    first = choose("ar", key)
    assert first[0] == 200 and choose("ar", key) == first
    assert choose("en", key) == (409, {"error": "changed_command"})
    assert choose("uk", str(uuid4())) == (409, {"error": "stale_language"})
    assert read()["interface_locale"] == "ar"
    old = read(current=False)
    assert old["interface_language"] == "en" and old["language_revision"] == first[1]["revision"]
    assert "interface_locale" not in old and "interface_locale" not in read(ADMIN.sid)
    previous = old["language_revision"]
    for code in (
        "pt",
        "de",
        "uk",
        "nl",
        "it",
        "pl",
        "vi",
        "zh",
        "sk",
        "ht",
        "no",
        "fr",
        "km",
        "ja",
        "si",
        "fil",
        "th",
        "my",
    ):
        saved = choose(code, str(uuid4()), previous)
        assert saved[0] == 200
        updated = read()
        assert updated["interface_locale"] == code and updated["interface_language"] == "en"
        assert updated["menu_revision"] == old["menu_revision"]
        previous = saved[1]["revision"]
    # A client that only knows en/es can still switch back using its last revision.
    assert choose("es", str(uuid4()), previous)[0] == 200
    assert "interface_locale" not in read() and read()["interface_language"] == "es"
    assert choose("ar", key) == first and read()["interface_language"] == "es"
    assert save(expected=OTHER, revision="1", enabled=False)[0] == 200
    with pytest.raises(Forbidden):
        choose("ar", key)


def test_employee_default_and_suggestions_follow_the_account_across_sessions(users, operations):  # noqa: F811
    send, _, _ = users
    name = "fixture.employee"
    created = send(
        "/users/create-managed",
        body={
            "expected_context": context(operations),
            "username": name,
            "display_name": "Fixture Employee",
            "temporary_password": TEMP,
            "permissions": FLAGS | {"submit_suggestions": True},
        },
        command_id=str(uuid4()),
    )
    assert created[0] == 200
    expected = context(operations, sid=created[1]["sid"])
    first = session(
        send(
            "/auth/activate",
            BOOTSTRAP_SUBJECT,
            body={"username": name, "temporary_password": TEMP, "new_password": PERSONAL},
        )
    )
    mine = {"expected_context": expected}
    command = mine | {"layout": "top", "expected_revision": None}
    assert send("/users/navigation", first, body=command, command_id=str(uuid4()))[0] == 200
    idea = mine | {"message": "Make the example wider"}
    assert send("/suggestions/submit", first, body=idea, command_id=str(uuid4()))[0] == 200
    assert send("/auth/sign-out", first)[0] == 200
    with pytest.raises(Rejected):
        send("/suggestions/mine", first, body=mine)
    with pytest.raises(Rejected):
        send("/users/navigation", first, body=command, command_id=str(uuid4()))
    again = session(send("/auth/sign-in", BOOTSTRAP_SUBJECT, body={"username": name, "password": PERSONAL}))
    assert send("/users/access", again)[1]["personal_settings"]["default_menu"] == "top"
    (entry,) = send("/suggestions/mine", again, body=mine)[1]["suggestions"]
    assert entry["message"] == idea["message"]
    assert send("/users/access")[1]["personal_settings"]["default_menu"] is None
    assert send("/suggestions/mine", body={"expected_context": context(operations)})[1]["suggestions"] == []
