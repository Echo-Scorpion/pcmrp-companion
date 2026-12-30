"""Display the canonical ledger's allocations per need without reassigning any supply."""

from collections import defaultdict

from pcmrp.production_planning import quantity_total


def explain_timeline(evidence):
    """Annotate the detached detail only, after explain_delivery classifies each PO allocation."""
    stock = set()
    for source in evidence["supply"]:
        if source["kind"] == "inventory_area":
            source["area_slot"] = source["supply_id"].removeprefix(f"supply:area:{source['part_number']}:")
            stock.add(source["supply_id"])

    amounts = defaultdict(lambda: defaultdict(list))
    for line in evidence["allocations"]:
        bucket = "stock" if line["supply_id"] in stock else line["timing_bucket"]
        amounts[line["demand_id"]][bucket].append(line["quantity"])
    for line in evidence["shortages"]:
        amounts[line["demand_id"]]["short"].append(line["quantity"])
    for need in evidence["demands"]:
        need["coverage"] = {name: quantity_total(values) for name, values in amounts[need["demand_id"]].items()}
