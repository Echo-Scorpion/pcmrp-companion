"""Signed, multi-actor review commands on a disposable Companion service database."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, context, operations  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from tests.test_delivery_risk import purchase_lines, sales_lines
from tests.test_source_generation import prepare, source_files


def test_two_shifts_follow_the_same_shortage_without_overwriting_a_personal_review(
    operations, signing_key, policies, monkeypatch  # noqa: F811
):
    _, sources, root, _ = policies
    for module in ("inventory", "plan_review_service"):
        monkeypatch.setattr(f"book_builder.service.{module}.planning_as_of_date", lambda: "2026-10-08")

    def refresh(demand, open_quantity):
        files = root / uuid4().hex
        source_files(files, stock=0, aggregate_on_order=open_quantity)
        sales_lines(files, ("A", "COMP", demand, "10/20/2026"))
        purchase_lines(files, (open_quantity, 0, "10/23/2026"))
        candidate = prepare(
            root / uuid4().hex, {p.name: p.read_bytes() for p in files.iterdir()}, capture=uuid4().hex
        )
        operations.inventory.publish_refresh(
            candidate, expected_generation=sources.current().generation.generation_id
        )

    def read(part=None, actor=OPERATOR):
        status, page = call(
            operations, signing_key, "/inventory/plan-review", {"part_number": part}, sid=actor.sid
        )
        assert status == 200 and page["context"] == context(operations, sid=actor.sid)
        assert page["generation_id"] == page["result"]["stamp"]["generation_id"]
        return page["result"]

    def write(command, *, actor=OPERATOR, key=None):
        return call(
            operations,
            signing_key,
            "/inventory/plan-action",
            {"expected_context": context(operations, sid=actor.sid), **command},
            command_id=key or str(uuid4()),
            sid=actor.sid,
        )

    refresh(12, 0)
    index = read()
    assert index["reviewed"] is None and index["index"][0]["gap"] == 12
    save = dict(action="review", expected_revision=None, stamp=index["stamp"])
    key = str(uuid4())
    status, receipt = write(save, key=key)
    assert status == 200 and write(save, key=key) == (200, receipt)
    assert write(save)[0] == 409
    assert read()["reviewed"]["revision"] == receipt["revision"]
    assert read(actor=ADMIN)["reviewed"] is None

    link = read("COMP")["focus"]["links"][0]
    assign = dict(
        action="assign",
        stamp=index["stamp"],
        part_number="COMP",
        link_key=link["key"],
        expected_revision=None,
        handoff=dict(
            role="Purchasing",
            reason="revised_date",
            next_check=(datetime.now(UTC) + timedelta(days=1)).isoformat(),
            note="Ask for tomorrow's date",
        ),
    )
    assert write(assign, key=key)[0] == 409
    status, handoff = write(assign)
    assert status == 200 and read(actor=ADMIN)["index"][0]["pending"] == 1
    assert write(assign, actor=ADMIN)[0] == 409

    refresh(9, 5)
    assert write(assign | {"expected_revision": handoff["revision"]})[0] == 409
    current = read("COMP")
    part = current["focus"]
    assert part["prior"]["gap"] == 12 and part["current"]["gap"] == 4
    assert part["change"]["orders"] == -3 and part["change"]["purchases"] == 5
    assert part["pending"][0]["state"] == "changed"
    assert read("COMP", ADMIN)["focus"]["pending"] == part["pending"]

    # Put every link past the ordinary display window. The active reference
    # still has to be matched in both the read and the guarded write.
    with monkeypatch.context() as limited:
        limited.setattr("book_builder.service.plan_review.MAX_LINKS", 0)
        selected = read("COMP", ADMIN)["focus"]
        assert selected["link_count"] == 2 and len(selected["links"]) == 1
        assert selected["links"][0]["key"] == link["key"]
        assert selected["pending"][0]["state"] == "changed"
        update = assign | {"stamp": current["stamp"], "expected_revision": handoff["revision"]}
        status, handoff = write(update, actor=ADMIN)
        assert status == 200 and read("COMP")["focus"]["pending"][0]["state"] == "open"

    refresh(4, 5)
    settled = read("COMP", ADMIN)
    assert settled["focus"]["pending"][0]["state"] == "stale"
    assert settled["focus"]["current"]["gap"] == 0
    assert settled["focus"]["current"]["after_need"] == 4
    close = dict(
        action="resolve",
        expected_revision=handoff["revision"],
        stamp=settled["stamp"],
        part_number="COMP",
        link_key=link["key"],
    )
    assert write(close, actor=ADMIN)[0] == 200
    assert not read("COMP")["focus"]["pending"]
    assert read()["reviewed"]["revision"] == receipt["revision"]
