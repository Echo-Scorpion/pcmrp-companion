"""Preserve each approved supplier part number through the writer boundary."""

from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders, selection  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import buyer  # noqa: F401


def test_issue_and_amend_send_approved_supplier_part_numbers_including_a_blank(
    orders,  # noqa: F811
    selection,  # noqa: F811
    delivery,  # noqa: F811
):
    def approve(draft):
        submitted = orders("command", _at(draft, action="submit"))[1]["order"]
        return orders("command", _at(submitted, action="approve_issue"))[1]["order"]

    vendor = orders.catalog["007"]["options"][0]
    vendor["vendor_part_number"] = "00042-aB"
    issued = approve(orders("save", selection)[1]["order"])
    assert issued["status"] == "open"
    assert delivery.applied[0]["operation"] == "issue_po"
    assert [line["vendor_part_number"] for line in delivery.applied[0]["lines"]] == ["00042-aB", None]

    revision = orders("command", _at(issued, action="revise", reason="Updated supplier reference"))[1]["order"]
    vendor["vendor_part_number"] = "0042-AB"
    amended = approve(orders("save", selection | _at(revision))[1]["order"])
    assert amended["po_number"] == issued["po_number"]
    assert delivery.applied[1]["operation"] == "amend_po"
    assert [line["vendor_part_number"] for line in delivery.applied[1]["lines"]] == ["0042-AB", None]
    assert delivery.applied[0]["lines"][0]["vendor_part_number"] == "00042-aB"
