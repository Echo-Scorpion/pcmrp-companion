"""Signed buyer-to-fake-queue calls using a disposable, synthetic service database."""

from concurrent.futures import ThreadPoolExecutor
from email import policy
from email.parser import BytesParser
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service import kanban_reorder
from book_builder.service.kanban_reorder_mail import SupplierReceipt, SupplierRelay
from book_builder.service.kanban_reorder_transport import _wire
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_kanban_work import BUY, change
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_orders import orders  # noqa: F401
from pilot_tests.test_purchase_split_promises import issued_ten, receive  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import buyer  # noqa: F401

_CARD = dict(card_id="BIN-A", version="1")
_QUERY = dict(**_CARD, event="1", request="1")
_RECIPIENTS = frozenset((BUY["email"], *BUY["cc"], *BUY["bcc"]))
_READ = "kanban-reorder"
_SEND = "kanban-reorder-send"


def _start(session, *, supplier=BUY, **extra):
    call, enable = session
    enable("kanban", supervisors=[OTHER])
    row = change(supplier=supplier, design={"item_code": "S-14", "qr_target": "supplier"}, **extra)
    assert call("save-cards", rows=[row])[0] == 200
    assert call("refill", OPERATOR.sid, **_CARD, expected_event="0", action="request")[0] == 200
    return call


def _bind(api, enqueue, addresses=_RECIPIENTS):
    owner = api.users.store
    owner.supplier_relay = SupplierRelay(owner.database.instance_id, addresses, lambda letter, _live: enqueue(letter))


def _confirm(call, query=_QUERY):
    status, response = call(_READ, **query)
    assert status == 200 and response["status"] == "ready", response
    return dict(**query, confirmed=True, expires=response["expires"], preview_sha256=response["preview_sha256"])


def test_default_off_rejects_other_instances_unsaved_addresses_copies_and_unqualified_buyers(lean, operations):  # noqa: F811
    call = _start(lean)
    owner = operations.users.store

    def unexpected(_):
        pytest.fail("No handoff authorized")

    assert call(_READ, **_QUERY)[1]["status"] == "disabled"
    owner.supplier_relay = SupplierRelay(uuid4(), _RECIPIENTS, lambda letter, _live: unexpected(letter))
    assert call(_READ, **_QUERY)[1]["status"] == "disabled"
    _bind(operations, unexpected, _RECIPIENTS - set(BUY["bcc"]))
    disabled = call(_READ, **_QUERY)[1]
    assert disabled["status"] == "disabled" and not disabled["preview"]
    _bind(operations, unexpected)
    body = _confirm(call)
    for invalid in ({"confirmed": False}, {"confirmed": 1}, {"to": "other@example.invalid"}, {"message": "Ship now"}):
        with pytest.raises(Rejected):
            call(_SEND, **(body | invalid))
    for sid in [OTHER, OPERATOR.sid]:
        with pytest.raises(Forbidden):
            call(_READ, sid, **_QUERY)
        with pytest.raises(Forbidden):
            call(_SEND, sid, **body)
    for altered in ({"preview_sha256": "0" * 64}, {"expires": 1}):
        assert call(_SEND, **(body | altered))[0] == 409
    owner.supplier_relay = None
    assert call(_SEND, **body)[0] == 409


@pytest.mark.parametrize("choice", ["primary", "second"])
def test_review_selects_one_released_template_and_every_recipient_for_one_handoff(lean, operations, choice):  # noqa: F811
    from book_builder.service.lean_values import scan_grid
    from pilot_tests.test_kanban_mail_presets import SECOND

    terms = BUY | {
        "to_more": ["east@example.invalid"],
        "subject": "Main request",
        "message": "Confirm discount.",
        "second_email": SECOND,
    }
    call = _start(lean, supplier=terms)
    letters = []

    def queue(letter):
        letters.append(letter)
        return SupplierReceipt(letter.operation_id, True)

    all_addresses = _RECIPIENTS | {
        *terms["to_more"],
        SECOND["email"],
        *SECOND["to_more"],
        *SECOND["cc"],
        *SECOND["bcc"],
    }
    primary = _QUERY | {"email_choice": "primary"}
    secondary = _QUERY | {"email_choice": "second"}
    (public,) = call("cards", OPERATOR.sid, card_ids=["BIN-A"])[1]["items"]
    assert "example.invalid" not in str(public) and SECOND["message"] not in str(public)
    assert public["second_supplier_grid"] == list(scan_grid("KB/BIN-A/1/SUPPLIER2"))
    _bind(operations, queue, all_addresses - set(SECOND["to_more"]))
    assert call(_READ, **secondary)[1]["status"] == "disabled"
    _bind(operations, queue, all_addresses)
    assert call(_READ, **_QUERY)[1]["status"] == "disabled"
    first = call(_READ, **primary)[1]["preview"]
    assert first["subject"] == terms["subject"] and first["to_more"] == terms["to_more"]
    assert terms["message"] in first["message"] and SECOND["message"] not in first["message"]
    selected, other = (terms, SECOND) if choice == "primary" else (SECOND, terms)
    review, alternate = (primary, secondary) if choice == "primary" else (secondary, primary)
    body = _confirm(call, review)
    assert call(_SEND, **(body | alternate))[0] == 409
    assert not letters
    key = str(uuid4())
    receipt = call(_SEND, command=key, **body)
    assert receipt[0] == 200
    assert call(_SEND, command=key, **body) == receipt
    assert call(_SEND, **body)[0] == 409
    (letter,) = letters
    assert letter.to == selected["email"] and list(letter.to_more) == selected["to_more"]
    assert list(letter.cc) == selected["cc"] and list(letter.bcc) == selected["bcc"]
    assert letter.subject == selected["subject"] and selected["message"] in letter.message
    assert "approved purchase order" in letter.message and other["message"] not in letter.message
    wire = _wire(SimpleNamespace(sender="purchasing@example.invalid"), letter)
    mime = BytesParser(policy=policy.default).parsebytes(wire)
    assert str(mime["To"]) == ", ".join([selected["email"], *selected["to_more"]])
    assert str(mime["Cc"]) == ", ".join(selected["cc"])
    assert "Bcc" not in mime
    assert all(value.encode() not in wire for value in [*selected["bcc"], other["email"], *other["to_more"]])
    assert str(mime["Subject"]) == selected["subject"]
    assert selected["message"] in mime.get_content().replace("\r\n", "\n")
    assert call(_READ, **alternate)[1]["status"] == "accepted"


def test_read_only_until_consent_partial_quantity_private_copies_and_exact_replay(lean, operations, policies):  # noqa: F811
    call = _start(lean)
    letters = []

    def queue(letter):
        letters.append(letter)
        return SupplierReceipt(letter.operation_id, True)

    _bind(operations, queue)
    old = _confirm(call)
    assert call("refill", **_CARD, action="refill", expected_event="1", placed_quantity="8", stock_unit="EA")[0] == 200
    assert call(_SEND, **old)[0] == 409
    query = _QUERY | {"event": "2"}
    body = _confirm(call, query)
    preview = call(_READ, **query)[1]["preview"]
    assert not letters and "Requested quantity · 32 EA" in preview["message"]
    assert "Your item S-14" in preview["message"] and "approved purchase order" in preview["message"]
    assert not any(text in preview["message"] for text in ["@", "12.50", "vendor.invalid", "Stores"])
    key = str(uuid4())
    receipt = call(_SEND, command=key, **body)
    assert receipt[0] == 200 and receipt[1]["reference"] == key and receipt[1]["outcome"] == "recorded"
    assert call(_SEND, command=key, **body) == receipt
    assert call(_SEND, **body)[0] == 409
    (letter,) = letters
    assert letter.operation_id == UUID(key)
    assert (letter.to, list(letter.cc), list(letter.bcc)) == (BUY["email"], BUY["cc"], BUY["bcc"])
    assert (letter.subject, letter.message) == (preview["subject"], preview["message"])
    (row,) = call("cards", card_ids=["BIN-A"])[1]["items"]
    assert row["refill"]["event"] == "2" and row["refill"]["state"] == "requested"
    assert call("refill", **_CARD, action="refill", expected_event="2", placed_quantity="2", stock_unit="EA")[0] == 200
    operations.users.store.supplier_relay = None
    status = call(_READ, **(_QUERY | {"event": "3"}))[1]
    assert status["status"] == "accepted" and status["operation_id"] == key and status["event"] == "2"
    assert not status["preview"] and "example.invalid" not in str(status)
    history = call("cards", card_ids=["BIN-A"])[1]["history"]
    assert [r.get("reorder") for r in history] == [None, {"operation_id": key, "status": "accepted"}, None]
    assert key not in str(call("cards", OTHER, card_ids=["BIN-A"]))
    assert "example.invalid" not in str(
        policies[3].execute("SELECT * FROM companion_service.kanban_reorders").fetchall()
    )
    assert call(_SEND, command=key, **body) == receipt and len(letters) == 1


def test_concurrent_different_ids_and_provider_interruption_have_at_most_one_handoff(lean, operations):  # noqa: F811
    call = _start(lean)
    observed = []

    def interrupted(letter):
        observed.append(str(letter.operation_id))
        raise TimeoutError("Provider details must stay private")

    _bind(operations, interrupted)
    body = _confirm(call)
    ids = [str(uuid4()), str(uuid4())]
    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(pool.map(lambda op: call(_SEND, command=op, **body), ids))
    assert sorted(result[0] for result in replies) == [200, 409]
    status = call(_READ, **_QUERY)[1]
    assert status["status"] == "uncertain" and observed == [status["operation_id"]]
    assert call(_SEND, command=observed[0], **body)[0] == 200
    assert call(_SEND, **body)[0] == 409 and len(observed) == 1


def test_recheck_host_after_durable_claim_before_any_handoff(lean, operations, monkeypatch):  # noqa: F811
    call = _start(lean)
    _bind(operations, lambda _: pytest.fail("Disconnected supplier relay"))
    body = _confirm(call)
    original = kanban_reorder.deliver

    def disconnected(owner, *args):
        owner.supplier_relay = None
        original(owner, *args)

    monkeypatch.setattr(kanban_reorder, "deliver", disconnected)
    assert call(_SEND, **body)[0] == 200
    assert call(_READ, **_QUERY)[1]["status"] == "blocked"


def test_changed_open_purchase_line_invalidates_preview_and_never_places_or_issues_a_second_order(
    lean,  # noqa: F811
    operations,  # noqa: F811
    issued_ten,  # noqa: F811
    orders,  # noqa: F811
    delivery,  # noqa: F811
):
    issued, _ = issued_ten
    call = _start(lean, part_number="007")
    observed = []

    def queue(letter):
        observed.append(letter)
        return SupplierReceipt(letter.operation_id, False)

    _bind(operations, queue)
    body = _confirm(call)
    assert call(_READ, **_QUERY)[1]["preview"]["incoming"][0]["open_quantity"] == "10"
    assert orders("command", receive(issued, "3"))[0] == 200
    assert call(_SEND, **body)[0] == 409 and not observed
    assert call(_READ, **_QUERY)[1]["preview"]["incoming"][0]["open_quantity"] == "7"
    assert call(_SEND, **_confirm(call))[0] == 200
    assert call(_READ, **_QUERY)[1]["status"] == "refused"
    (letter,) = observed
    assert issued["po_number"] not in letter.message
    assert [row["operation"] for row in delivery.applied].count("issue_po") == 1


def test_lost_purchase_preparation_after_consent_blocks_handoff_status_history_and_replay(
    lean,  # noqa: F811
    operations,  # noqa: F811
    policies,  # noqa: F811
    monkeypatch,
):
    call = _start(lean)
    db = policies[3]
    db.execute("UPDATE companion_service.principals SET purchasing=true,prepare_purchases=true WHERE sid=%s", (OTHER,))
    _bind(operations, lambda _: pytest.fail("A revoked buyer must never reach the relay"))
    review = call(_READ, OTHER, **_QUERY)[1]
    assert review["status"] == "ready"
    body = dict(**_QUERY, confirmed=True, expires=review["expires"], preview_sha256=review["preview_sha256"])
    key = str(uuid4())
    original = kanban_reorder.deliver

    def revoked(*args):
        db.execute("UPDATE companion_service.principals SET prepare_purchases=false WHERE sid=%s", (OTHER,))
        original(*args)

    monkeypatch.setattr(kanban_reorder, "deliver", revoked)
    assert call(_SEND, OTHER, command=key, **body)[0] == 200
    with pytest.raises(Forbidden):
        call(_READ, OTHER, **_QUERY)
    with pytest.raises(Forbidden):
        call(_SEND, OTHER, command=key, **body)
    own_card = call("cards", OTHER, card_ids=["BIN-A"])[1]
    assert BUY["email"] in str(own_card) and key not in str(own_card)
    current = call(_READ, **_QUERY)[1]
    assert current["status"] == "blocked" and current["operation_id"] == key
