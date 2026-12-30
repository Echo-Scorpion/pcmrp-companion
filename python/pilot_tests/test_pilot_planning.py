"""The synthetic service must consume the existing canonical planning owner."""

from uuid import uuid4

from book_builder.pilot.planning import PilotPlanning
from book_builder.pilot.policy import Actor, ChangeDefault, PolicyService


def test_policy_revisions_retain_canonical_lead_time_and_negative_inventory(policy_instance):
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    policy = PolicyService(policy_instance)
    planning = PilotPlanning(policy)
    before = planning.capture(actor)
    assert before["policy_revision"] == 1
    assert before["as_of_date"] == "2026-09-01"
    assert before["source_generation"].startswith("synthetic:")
    item = before["items"][0]
    assert item["part_number"] == "PILOT-FAB-1"
    assert item["ticket_type"] == "PILOT_FAB"
    assert (item["qty_required"], item["on_hand"], item["net_needed"]) == (3, -2, 5)
    assert (item["lead_days"], item["lead_source"]) == (15, "type_default")
    policy.change(actor, ChangeDefault(uuid4(), 1, 16))
    after = planning.capture(actor)
    assert after["policy_revision"] == 2 and after["items"][0]["lead_days"] == 16
    assert before["snapshot_id"] != after["snapshot_id"]
    assert before == planning.capture(actor, revision=1)
    assert after == planning.capture(actor, revision=2)
    # Exported dictionaries cannot mutate the next operation's capture.
    before["items"][0]["lead_days"] = 99
    assert planning.capture(actor, revision=1)["items"][0]["lead_days"] == 15
